import os
import unittest

os.environ.setdefault("DATABASE_URL", "sqlite:///:memory:")

from sqlalchemy import Boolean, Column, ForeignKey, Integer, MetaData, String, Table, create_engine
from sqlalchemy.dialects import postgresql
from sqlalchemy.dialects.mysql import TINYINT
from sqlalchemy.schema import CreateTable

from app.models import Base
from scripts.migrate_mysql_to_postgres import (
    _foreign_key_lookups,
    _normalize_boolean_values,
    _normalize_foreign_key_values,
    normalize_postgres_url,
)


class PostgreSQLMigrationUtilityTests(unittest.TestCase):
    def test_normalizes_postgres_scheme_and_preserves_neon_sslmode(self):
        url = normalize_postgres_url(
            "postgres://user:password@neon.example/db?sslmode=require"
        )

        self.assertEqual(url.drivername, "postgresql+psycopg2")
        self.assertEqual(url.query["sslmode"], "require")

    def test_rejects_non_postgres_target_urls(self):
        with self.assertRaises(ValueError):
            normalize_postgres_url("mysql+pymysql://user:password@localhost/db")

    def test_converts_mysql_tinyint_boolean_values(self):
        source = Table(
            "flags",
            MetaData(),
            Column("enabled", TINYINT(display_width=1)),
        )
        target = Table(
            "flags",
            MetaData(),
            Column("enabled", Boolean()),
        )

        self.assertIs(
            _normalize_boolean_values({"enabled": 1}, source, target)["enabled"],
            True,
        )
        self.assertIs(
            _normalize_boolean_values({"enabled": 0}, source, target)["enabled"],
            False,
        )

    def test_normalizes_case_insensitive_foreign_keys_and_nulls_nullable_orphans(self):
        metadata = MetaData()
        students = Table(
            "students",
            metadata,
            Column("student_id", String, primary_key=True),
        )
        child = Table(
            "wallets",
            metadata,
            Column("id", Integer, primary_key=True),
            Column("student_id", String, ForeignKey("students.student_id"), nullable=False),
            Column(
                "reviewer_id",
                String,
                ForeignKey("students.student_id"),
                nullable=True,
            ),
        )
        engine = create_engine("sqlite:///:memory:")
        metadata.create_all(engine)

        with engine.begin() as connection:
            connection.execute(
                students.insert(),
                [{"student_id": "MAU1600418"}],
            )
            lookups = _foreign_key_lookups(connection, child)
            row = {
                "student_id": "mau1600418",
                "reviewer_id": "deleted-student",
            }

            missing = _normalize_foreign_key_values(row, child, lookups)

        self.assertEqual(missing, [])
        self.assertEqual(row["student_id"], "MAU1600418")
        self.assertIsNone(row["reviewer_id"])
        engine.dispose()

    def test_reports_missing_non_nullable_foreign_key(self):
        metadata = MetaData()
        students = Table(
            "students",
            metadata,
            Column("student_id", String, primary_key=True),
        )
        wallets = Table(
            "wallets",
            metadata,
            Column("id", Integer, primary_key=True),
            Column("student_id", String, ForeignKey("students.student_id"), nullable=False),
        )
        engine = create_engine("sqlite:///:memory:")
        metadata.create_all(engine)

        with engine.connect() as connection:
            lookups = _foreign_key_lookups(connection, wallets)
            row = {"id": 9, "student_id": "OAUTH-875D73CE2C"}
            missing = _normalize_foreign_key_values(row, wallets, lookups)

        self.assertEqual(
            missing,
            ["student_id='OAUTH-875D73CE2C' references missing students.student_id"],
        )
        engine.dispose()

    def test_boolean_defaults_compile_for_postgresql(self):
        ddl = "\n".join(
            str(CreateTable(table).compile(dialect=postgresql.dialect()))
            for table in Base.metadata.sorted_tables
        )

        self.assertNotIn("DEFAULT 0", ddl)
        self.assertNotIn("DEFAULT '0'", ddl)
        self.assertIn("DEFAULT FALSE", ddl)


if __name__ == "__main__":
    unittest.main()
