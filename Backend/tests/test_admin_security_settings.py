import json
import os
import unittest
from unittest.mock import patch

os.environ["DATABASE_URL"] = "sqlite:///:memory:"

import pyotp
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import main as main_module
from app.database import Base, get_db
from app.models import Admin, AdminSession, SystemSetting


class AdminSecuritySettingsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        cls.session_factory = sessionmaker(bind=cls.engine, autoflush=False, autocommit=False)

    @classmethod
    def tearDownClass(cls):
        cls.engine.dispose()

    def setUp(self):
        Base.metadata.drop_all(bind=self.engine)
        Base.metadata.create_all(bind=self.engine)
        self.db = self.session_factory()
        self.admin = Admin(
            username="security-settings-admin",
            email="security-settings@example.test",
            full_name="Security Settings Admin",
            password_hash="not-a-real-password-hash",
            role="Admin",
        )
        self.db.add(self.admin)
        self.db.flush()
        self.admin_session = AdminSession(
            admin_id=self.admin.id,
            session_token="security-settings-session",
            is_active=True,
        )
        self.db.add(self.admin_session)
        self.db.commit()

        self.app = FastAPI()
        self.app.include_router(main_module.app.router)
        self.app.dependency_overrides[get_db] = lambda: self.db
        self.client = TestClient(self.app)
        self.auth_patch = patch.object(
            main_module,
            "_admin_for_session",
            return_value=(self.admin, self.admin_session),
        )
        self.auth_patch.start()

    def tearDown(self):
        self.auth_patch.stop()
        self.client.close()
        self.db.close()

    def save_security(self, admin_2fa):
        return self.client.put(
            "/api/admin/settings",
            headers={"Authorization": "Bearer test-admin-session"},
            json={
                "security": {
                    "requireStudentVerification": True,
                    "admin2FA": admin_2fa,
                    "maxLoginAttempts": 5,
                    "sessionTimeout": 30,
                    "minPasswordLength": 8,
                    "auditLogging": True,
                },
            },
        )

    def patch_security(self, values):
        return self.client.patch(
            "/api/admin/settings",
            headers={"Authorization": "Bearer security-settings-session"},
            json={"security": values},
        )

    def test_put_payment_settings_preserves_omitted_refund_and_security_values(self):
        stored_payment = json.loads(json.dumps(main_module.PAYMENT_SETTINGS_SCHEMA))
        stored_payment.update({
            "enableOnlinePayment": True,
            "refundsEnabled": False,
            "refundPolicy": "Automatic",
            "maximumRefund": "50%",
        })
        stored_payment["security"].update({
            "automaticVerification": True,
            "duplicateTransactionProtection": False,
            "adminApprovalForRefunds": False,
            "auditLogging": True,
        })
        stored_payment["commission"]["commission_rate"] = "2.5"
        self.db.add(SystemSetting(key="payment", value=json.dumps(stored_payment)))
        self.db.commit()

        response = self.client.put(
            "/api/admin/settings",
            headers={"Authorization": "Bearer security-settings-session"},
            json={
                "payment": {
                    "enableOnlinePayment": False,
                    "security": {"automaticVerification": False},
                },
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        payment = response.json()["settings"]["payment"]
        self.assertFalse(payment["enableOnlinePayment"])
        self.assertFalse(payment["refundsEnabled"])
        self.assertEqual(payment["refundPolicy"], "Automatic")
        self.assertEqual(payment["maximumRefund"], "50%")
        self.assertFalse(payment["security"]["automaticVerification"])
        self.assertFalse(payment["security"]["duplicateTransactionProtection"])
        self.assertFalse(payment["security"]["adminApprovalForRefunds"])
        self.assertEqual(payment["commission"]["commission_rate"], "2.5")

        persisted = self.db.query(SystemSetting).filter_by(key="payment").one()
        self.assertEqual(json.loads(persisted.value)["maximumRefund"], "50%")

    def test_patch_security_settings_persists_and_reloads_values(self):
        patched = self.patch_security({
            "requireStudentVerification": False,
            "maxLoginAttempts": 3,
            "sessionTimeout": 15,
            "minPasswordLength": 10,
            "auditLogging": False,
        })

        self.assertEqual(patched.status_code, 200, patched.text)
        self.assertEqual(patched.json()["settings"]["security"]["maxLoginAttempts"], 3)
        self.assertEqual(patched.json()["settings"]["security"]["sessionTimeout"], 15)
        stored = self.db.query(SystemSetting).filter_by(key="security").one()
        self.assertEqual(json.loads(stored.value)["minPasswordLength"], 10)

        reloaded = self.client.get("/api/admin/settings")

        self.assertEqual(reloaded.status_code, 200, reloaded.text)
        self.assertFalse(reloaded.json()["security"]["requireStudentVerification"])
        self.assertFalse(reloaded.json()["security"]["auditLogging"])
        self.assertEqual(reloaded.json()["security"]["maxLoginAttempts"], 3)
        self.assertEqual(reloaded.json()["security"]["sessionTimeout"], 15)
        self.assertEqual(reloaded.json()["security"]["minPasswordLength"], 10)

    def test_patch_rejects_password_minimum_below_eight(self):
        response = self.patch_security({"minPasswordLength": 7})

        self.assertEqual(response.status_code, 422, response.text)

    def test_security_two_factor_setting_saves_to_database_and_reloads_from_database(self):
        self.admin.two_factor_enabled = True
        self.admin.two_factor_secret = main_module._encrypt_totp_secret(pyotp.random_base32())
        self.db.commit()

        saved = self.save_security(False)

        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertFalse(saved.json()["settings"]["security"]["admin2FA"])
        stored = self.db.query(SystemSetting).filter_by(key="security").one()
        self.assertFalse(json.loads(stored.value)["admin2FA"])

        reloaded = self.client.get("/api/admin/settings")

        self.assertEqual(reloaded.status_code, 200, reloaded.text)
        self.assertFalse(reloaded.json()["security"]["admin2FA"])

    def test_enabling_two_factor_policy_requires_current_admin_authenticator(self):
        stored = SystemSetting(
            key="security",
            value=json.dumps({
                "requireStudentVerification": True,
                "admin2FA": False,
                "maxLoginAttempts": 5,
                "sessionTimeout": 30,
                "minPasswordLength": 8,
                "auditLogging": True,
            }),
        )
        self.db.add(stored)
        self.db.commit()

        rejected = self.save_security(True)

        self.assertEqual(rejected.status_code, 400)
        self.assertEqual(
            rejected.json()["detail"],
            "Set up your own authenticator before enabling this",
        )

        self.admin.two_factor_enabled = True
        self.admin.two_factor_secret = main_module._encrypt_totp_secret(pyotp.random_base32())
        self.db.commit()
        accepted = self.save_security(True)

        self.assertEqual(accepted.status_code, 200, accepted.text)
        self.assertTrue(accepted.json()["settings"]["security"]["admin2FA"])
        reloaded = self.client.get("/api/admin/settings")
        self.assertTrue(reloaded.json()["security"]["admin2FA"])


if __name__ == "__main__":
    unittest.main()
