import os
import unittest
from unittest.mock import patch

os.environ.setdefault("DATABASE_URL", "sqlite:///:memory:")
os.environ.setdefault("SESSION_SECRET", "category-endpoint-test-secret")

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import database, main as main_module
from app.database import Base
from app.models import Category


class CategoryEndpointTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        cls.session_factory = sessionmaker(
            bind=cls.engine,
            autoflush=False,
            autocommit=False,
        )

    @classmethod
    def tearDownClass(cls):
        cls.engine.dispose()

    def setUp(self):
        Base.metadata.drop_all(bind=self.engine)
        category_active_nullable = Category.__table__.c.is_active.nullable
        Category.__table__.c.is_active.nullable = True
        try:
            Base.metadata.create_all(bind=self.engine)
        finally:
            Category.__table__.c.is_active.nullable = category_active_nullable
        self.db = self.session_factory()
        self.db.add_all([
            Category(name="Active", is_active=True),
            Category(name="Migrated", is_active=None),
            Category(name="Deactivated", is_active=False),
        ])
        self.db.commit()

    def tearDown(self):
        self.db.close()

    def test_categories_includes_active_and_unflagged_but_not_deactivated(self):
        result = main_module.get_categories(db=self.db)

        self.assertEqual(
            {category["name"] for category in result},
            {"Active", "Migrated"},
        )
        self.assertTrue(all(category["adsCount"] == "0 ads" for category in result))

    def test_startup_backfills_only_null_category_active_flags(self):
        with patch.object(database, "engine", self.engine):
            database._backfill_null_category_active_status()

        statuses = {
            category.name: category.is_active
            for category in self.db.query(Category).all()
        }
        self.assertEqual(statuses, {
            "Active": True,
            "Migrated": True,
            "Deactivated": False,
        })


if __name__ == "__main__":
    unittest.main()
