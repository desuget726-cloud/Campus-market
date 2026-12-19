#!/usr/bin/env python
"""Copy a MySQL database into a clean PostgreSQL database without modifying MySQL.

Run from Backend in PowerShell after creating a Neon database and taking a
verified MySQL backup:

    $env:SOURCE_MYSQL_URL = 'mysql+pymysql://USER:PASSWORD@HOST:3306/DATABASE'
    $env:TARGET_POSTGRES_URL = 'postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=require'
    python .\\scripts\\migrate_mysql_to_postgres.py
    # To explicitly clear existing target tables before copying:
    python .\\scripts\\migrate_mysql_to_postgres.py --reset-target

Stop application writes for the duration of the copy. The script only issues
reads against MySQL and refuses a populated PostgreSQL target unless
``--reset-target`` is explicitly passed. Target truncation and the full copy
run in one transaction, so a failed run rolls back its target changes.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path
from typing import Any

from sqlalchemy import (
    Boolean,
    Column,
    Date,
    DateTime,
    Float,
    Integer,
    LargeBinary,
    MetaData,
    Numeric,
    SmallInteger,
    String,
    Table,
    Text,
    Time,
    create_engine,
    func,
    inspect,
    select,
    text,
)
from sqlalchemy.engine import URL, make_url
from sqlalchemy.sql.sqltypes import BigInteger


CHUNK_SIZE = 1000


def normalize_postgres_url(database_url: str) -> URL:
    url = make_url(database_url)
    if url.get_backend_name() not in {"postgres", "postgresql"}:
        raise ValueError("TARGET_POSTGRES_URL must use a PostgreSQL URL.")
    return url.set(drivername="postgresql+psycopg2")


def _postgres_type(mysql_type: Any) -> Any:
    if isinstance(mysql_type, Boolean):
        return Boolean()

    type_name = type(mysql_type).__name__.upper()
    display_width = getattr(mysql_type, "display_width", None)
    if type_name == "TINYINT" and display_width == 1:
        return Boolean()
    if isinstance(mysql_type, BigInteger):
        return BigInteger()
    if isinstance(mysql_type, SmallInteger):
        return SmallInteger()
    if isinstance(mysql_type, Integer):
        return Integer()
    if isinstance(mysql_type, Float):
        return Float(precision=mysql_type.precision, asdecimal=mysql_type.asdecimal)
    if isinstance(mysql_type, Text):
        return Text()
    if isinstance(mysql_type, Numeric):
        return Numeric(
            precision=mysql_type.precision,
            scale=mysql_type.scale,
            asdecimal=mysql_type.asdecimal,
        )
    if isinstance(mysql_type, String):
        return String(length=mysql_type.length)
    if isinstance(mysql_type, DateTime):
        return DateTime(timezone=mysql_type.timezone)
    if isinstance(mysql_type, Date):
        return Date()
    if isinstance(mysql_type, Time):
        return Time(timezone=mysql_type.timezone)
    if isinstance(mysql_type, LargeBinary):
        return LargeBinary(length=mysql_type.length)
    if type_name == "JSON":
        from sqlalchemy import JSON

        return JSON()
    raise TypeError(f"Unsupported MySQL column type for PostgreSQL: {mysql_type!r}")


def _target_table_for_source(
    source_table: Table,
    target_metadata: MetaData,
    target_connection: Any,
    target_engine: Any,
) -> Table:
    target_table = target_metadata.tables.get(source_table.name)
    if target_table is None:
        columns = [
            Column(
                source_column.name,
                _postgres_type(source_column.type),
                primary_key=source_column.primary_key,
                nullable=source_column.nullable,
                autoincrement=source_column.autoincrement,
            )
            for source_column in source_table.columns
        ]
        target_table = Table(source_table.name, target_metadata, *columns)
        target_table.create(bind=target_connection, checkfirst=True)

    target_columns = set(target_table.c.keys())
    for source_column in source_table.columns:
        if source_column.name in target_columns:
            continue
        column = Column(
            source_column.name,
            _postgres_type(source_column.type),
            nullable=True,
        )
        preparer = target_engine.dialect.identifier_preparer
        quoted_table = preparer.quote(target_table.name)
        quoted_column = preparer.quote(column.name)
        compiled_type = column.type.compile(dialect=target_engine.dialect)
        target_connection.exec_driver_sql(
            f"ALTER TABLE {quoted_table} ADD COLUMN {quoted_column} {compiled_type}"
        )
        target_table.append_column(column)
    return target_table


def _normalize_boolean_values(
    row: dict[str, Any],
    source_table: Table,
    target_table: Table,
) -> dict[str, Any]:
    source_columns = source_table.c
    for column_name, value in tuple(row.items()):
        target_column = target_table.c.get(column_name)
        source_column = source_columns.get(column_name)
        if target_column is None or source_column is None or value is None:
            continue
        source_is_mysql_boolean = (
            type(source_column.type).__name__.upper() == "TINYINT"
            and getattr(source_column.type, "display_width", None) == 1
        )
        if not isinstance(target_column.type, Boolean) and not source_is_mysql_boolean:
            continue
        if isinstance(value, bool):
            continue
        if value in (0, 1, "0", "1"):
            row[column_name] = value in (1, "1")
            continue
        raise ValueError(
            f"Cannot safely convert {source_table.name}.{column_name}={value!r} "
            "to PostgreSQL BOOLEAN."
        )
    return row


def _fill_missing_model_defaults(
    row: dict[str, Any],
    source_table: Table,
    target_table: Table,
    model_table: Table | None,
) -> dict[str, Any]:
    if model_table is None:
        return row
    for target_column in target_table.columns:
        if target_column.name in source_table.c:
            continue
        if target_column.nullable or target_column.server_default:
            continue
        if target_column.primary_key and target_column.autoincrement:
            continue
        model_column = model_table.c.get(target_column.name)
        default = model_column.default if model_column is not None else None
        if default is None:
            raise ValueError(
                f"Source table {source_table.name} lacks required target column "
                f"{target_column.name!r}, and the model has no default for it."
            )
        value = default.arg
        if callable(value):
            value = value()
        elif getattr(value, "is_clause_element", False):
            raise ValueError(
                f"Cannot apply SQL expression default for "
                f"{source_table.name}.{target_column.name} during migration."
            )
        row[target_column.name] = value
    return row


def _comparison_key(value: Any) -> Any:
    return value.casefold() if isinstance(value, str) else value


def _foreign_key_lookups(
    connection: Any,
    target_table: Table,
    source_table: Table | None = None,
) -> dict[str, tuple[dict[Any, Any], Any]]:
    lookups = {}
    foreign_keys = list(target_table.foreign_keys)
    if source_table is not None:
        known_foreign_keys = {
            (
                foreign_key.parent.name,
                foreign_key.column.table.name,
                foreign_key.column.name,
            )
            for foreign_key in foreign_keys
        }
        for foreign_key in source_table.foreign_keys:
            identity = (
                foreign_key.parent.name,
                foreign_key.column.table.name,
                foreign_key.column.name,
            )
            if identity not in known_foreign_keys:
                foreign_keys.append(foreign_key)
                known_foreign_keys.add(identity)

    for foreign_key in foreign_keys:
        local_column = foreign_key.parent
        parent_table = target_table.metadata.tables.get(
            foreign_key.column.table.name
        )
        if parent_table is None or foreign_key.column.name not in parent_table.c:
            raise ValueError(
                f"Cannot validate {target_table.name}.{local_column.name}: "
                f"target parent key {foreign_key.column.table.name}."
                f"{foreign_key.column.name} is missing."
            )
        parent_column = parent_table.c[foreign_key.column.name]
        parent_values = connection.execute(select(parent_column)).scalars()
        lookup = {
            _comparison_key(value): value
            for value in parent_values
            if value is not None
        }
        lookups[local_column.name] = (lookup, parent_column)
    return lookups


def _normalize_foreign_key_values(
    row: dict[str, Any],
    target_table: Table,
    lookups: dict[str, tuple[dict[Any, Any], Any]],
) -> list[str]:
    missing_required = []
    for column_name, (lookup, parent_column) in lookups.items():
        value = row.get(column_name)
        if value is None:
            continue
        normalized_value = _comparison_key(value)
        if normalized_value in lookup:
            row[column_name] = lookup[normalized_value]
            continue

        reason = (
            f"{column_name}={value!r} references missing "
            f"{parent_column.table.name}.{parent_column.name}"
        )
        if target_table.c[column_name].nullable:
            row[column_name] = None
            print(
                f"WARNING: {target_table.name} row has orphaned foreign key; "
                f"{reason}; set to NULL",
                file=sys.stderr,
            )
        else:
            missing_required.append(reason)
    return missing_required


def _truncate_target_tables(connection: Any, target_engine: Any) -> None:
    table_names = inspect(connection).get_table_names()
    if not table_names:
        return
    preparer = target_engine.dialect.identifier_preparer
    quoted_tables = ", ".join(
        preparer.quote(table_name) for table_name in sorted(table_names)
    )
    connection.exec_driver_sql(
        f"TRUNCATE TABLE {quoted_tables} RESTART IDENTITY CASCADE"
    )


def _assert_target_empty(target_connection: Any) -> None:
    target_metadata = MetaData()
    target_metadata.reflect(bind=target_connection)
    populated_tables = []
    for table in target_metadata.sorted_tables:
        if target_connection.scalar(select(func.count()).select_from(table)):
            populated_tables.append(table.name)
    if populated_tables:
        raise RuntimeError(
            "Target is not empty; refusing to merge or overwrite data. "
            "Pass --reset-target to explicitly truncate existing target tables. "
            "Populated tables: "
            + ", ".join(sorted(populated_tables))
        )


def _create_schema_and_migrate(
    source_url: str,
    target_url: str,
    *,
    reset_target: bool = False,
) -> None:
    backend_dir = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(backend_dir))
    os.environ["DATABASE_URL"] = target_url

    from app.database import Base, engine as app_engine
    import app.models  # noqa: F401 - registers every model with Base.metadata

    source_engine = create_engine(
        make_url(source_url).set(drivername="mysql+pymysql"),
        pool_pre_ping=True,
        pool_recycle=300,
    )
    source_engine = source_engine.execution_options(isolation_level="REPEATABLE READ")

    try:
        with source_engine.connect() as source_connection:
            with source_connection.begin():
                source_inspector = inspect(source_connection)
                source_table_names = source_inspector.get_table_names()
                source_metadata = MetaData()
                source_metadata.reflect(
                    bind=source_connection,
                    only=source_table_names,
                )

                with app_engine.connect() as target_connection:
                    with target_connection.begin():
                        if reset_target:
                            _truncate_target_tables(target_connection, app_engine)
                        else:
                            _assert_target_empty(target_connection)
                        Base.metadata.create_all(bind=target_connection)

                        target_metadata = MetaData()
                        target_metadata.reflect(bind=target_connection)
                        ordered_names = [
                            table.name for table in Base.metadata.sorted_tables
                        ]
                        ordered_names.extend(
                            table.name
                            for table in source_metadata.sorted_tables
                            if table.name not in ordered_names
                        )
                        for table_name in ordered_names:
                            source_table = source_metadata.tables.get(table_name)
                            if source_table is not None:
                                _target_table_for_source(
                                    source_table,
                                    target_metadata,
                                    target_connection,
                                    app_engine,
                                )

                        source_counts = {}
                        skipped_counts = {table_name: 0 for table_name in ordered_names}
                        comparisons = []
                        for table_name in ordered_names:
                            target_table = target_metadata.tables[table_name]
                            source_table = source_metadata.tables.get(table_name)
                            if source_table is None:
                                source_counts[table_name] = 0
                                continue
                            source_counts[table_name] = source_connection.scalar(
                                select(text("COUNT(*)")).select_from(source_table)
                            )
                            fk_lookups = _foreign_key_lookups(
                                target_connection, target_table, source_table
                            )
                            result = source_connection.execution_options(
                                stream_results=True
                            ).execute(select(source_table))
                            while True:
                                source_rows = result.mappings().fetchmany(CHUNK_SIZE)
                                if not source_rows:
                                    break
                                rows = []
                                for source_row in source_rows:
                                    row = _fill_missing_model_defaults(
                                        _normalize_boolean_values(
                                            dict(source_row), source_table, target_table
                                        ),
                                        source_table,
                                        target_table,
                                        Base.metadata.tables.get(table_name),
                                    )
                                    missing_required = _normalize_foreign_key_values(
                                        row, target_table, fk_lookups
                                    )
                                    if missing_required:
                                        primary_key = {
                                            column.name: row.get(column.name)
                                            for column in target_table.primary_key.columns
                                        }
                                        reason = "; ".join(missing_required)
                                        print(
                                            f"WARNING: skipping orphaned row from "
                                            f"{table_name} PK={primary_key!r}: {reason}",
                                            file=sys.stderr,
                                        )
                                        skipped_counts[table_name] += 1
                                        continue
                                    rows.append(row)
                                if rows:
                                    target_connection.execute(
                                        target_table.insert(), rows
                                    )
                            result.close()

                        for table_name in ordered_names:
                            target_table = target_metadata.tables[table_name]
                            primary_key = list(target_table.primary_key.columns)
                            if len(primary_key) != 1 or not isinstance(
                                primary_key[0].type, Integer
                            ):
                                continue
                            column = primary_key[0]
                            sequence_name = target_connection.scalar(
                                text(
                                    "SELECT pg_get_serial_sequence(:table_name, :column_name)"
                                ),
                                {
                                    "table_name": table_name,
                                    "column_name": column.name,
                                },
                            )
                            if not sequence_name:
                                continue
                            maximum = target_connection.scalar(select(func.max(column)))
                            sequence_value = (
                                maximum if maximum is not None and maximum >= 1 else 1
                            )
                            target_connection.execute(
                                text(
                                    "SELECT setval(CAST(:sequence_name AS regclass), "
                                    ":sequence_value, :is_called)"
                                ),
                                {
                                    "sequence_name": sequence_name,
                                    "sequence_value": sequence_value,
                                    "is_called": maximum is not None and maximum >= 1,
                                },
                            )

                        for table_name in ordered_names:
                            target_table = target_metadata.tables[table_name]
                            postgres_count = target_connection.scalar(
                                select(text("COUNT(*)")).select_from(target_table)
                            )
                            mysql_count = source_counts[table_name]
                            expected_count = mysql_count - skipped_counts[table_name]
                            comparisons.append(
                                (
                                    table_name,
                                    mysql_count,
                                    postgres_count,
                                    skipped_counts[table_name],
                                )
                            )
                            if expected_count != postgres_count:
                                raise RuntimeError(
                                    f"Row-count mismatch for {table_name}: "
                                    f"MySQL={mysql_count}, skipped orphans="
                                    f"{skipped_counts[table_name]}, "
                                    f"PostgreSQL={postgres_count}"
                                )

        print("\nTable row-count comparison (MySQL vs PostgreSQL)")
        total_skipped = 0
        for table_name, mysql_count, postgres_count, skipped_count in comparisons:
            total_skipped += skipped_count
            print(
                f"{table_name}: {mysql_count} source, {postgres_count} migrated, "
                f"{skipped_count} orphan rows skipped"
            )
        print(f"Total orphan rows skipped: {total_skipped}")
        print("\nMigration completed and verified. The MySQL source was only read.")
    finally:
        source_engine.dispose()
        app_engine.dispose()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--reset-target",
        action="store_true",
        help="explicitly truncate existing PostgreSQL tables before copying",
    )
    args = parser.parse_args()

    source_url = os.getenv("SOURCE_MYSQL_URL", "").strip()
    target_url = os.getenv("TARGET_POSTGRES_URL", "").strip()
    if not source_url or not target_url:
        print(
            "Safe migration procedure:\n"
            "  1. Take and verify a backup of the MySQL database.\n"
            "  2. Stop writes to the application while migrating.\n"
            "  3. Set SOURCE_MYSQL_URL and TARGET_POSTGRES_URL in the current shell.\n"
            "  4. Run: python .\\scripts\\migrate_mysql_to_postgres.py\n"
            "The script reads MySQL only and refuses a populated PostgreSQL target "
            "unless --reset-target is explicitly passed.",
            file=sys.stderr,
        )
        return 2
    try:
        source = make_url(source_url)
        if source.get_backend_name() != "mysql":
            raise ValueError("SOURCE_MYSQL_URL must use a MySQL URL.")
        normalized_target = normalize_postgres_url(target_url)
        _create_schema_and_migrate(
            source_url,
            normalized_target.render_as_string(hide_password=False),
            reset_target=args.reset_target,
        )
    except Exception as error:
        print(f"Migration failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
