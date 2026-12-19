import os
import unittest
from decimal import Decimal

os.environ["DATABASE_URL"] = "sqlite:///:memory:"

from app import main as main_module
from app.database import Base
from app.models import (
    Order,
    PayoutProvider,
    PayoutTransaction,
    Product,
    SellerPaymentAccount,
    Student,
    Transaction,
    Wallet,
)
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool


class AdminPaymentsEndpointTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        cls.session_factory = sessionmaker(bind=cls.engine, autoflush=False, autocommit=False)
        Base.metadata.create_all(bind=cls.engine)

    @classmethod
    def tearDownClass(cls):
        cls.engine.dispose()

    def setUp(self):
        Base.metadata.drop_all(bind=self.engine)
        Base.metadata.create_all(bind=self.engine)
        self.db = self.session_factory()
        self.buyer = Student(
            name="Test Buyer",
            student_id="payment-buyer",
            email="payment-buyer@example.test",
            password="test-password",
            college="Test College",
            department="Testing",
        )
        self.seller = Student(
            name="Test Seller",
            student_id="payment-seller",
            email="payment-seller@example.test",
            password="test-password",
            college="Test College",
            department="Testing",
        )
        self.db.add_all([self.buyer, self.seller])
        self.db.flush()
        self.buyer_wallet = Wallet(student_id=self.buyer.student_id, balance=Decimal("500.00"))
        self.seller_wallet = Wallet(student_id=self.seller.student_id, balance=Decimal("500.00"))
        self.db.add_all([self.buyer_wallet, self.seller_wallet])
        self.db.flush()

    def tearDown(self):
        self.db.close()

    def create_order(self):
        product = Product(
            title="Test Product",
            category="Test Category",
            price="100.00",
            seller=self.seller.student_id,
        )
        self.db.add(product)
        self.db.flush()
        order = Order(
            student_id=self.buyer.student_id,
            product_id=product.id,
            title=product.title,
            price=product.price,
            seller_id=None,
            status="Pending",
        )
        self.db.add(order)
        self.db.flush()
        return order

    def get_payment(self, tx_id):
        return next(
            row
            for row in main_module.get_admin_payments_endpoint(db=self.db)
            if row["transaction_id"] == tx_id
        )

    def test_order_payment_resolves_seller_from_order_product(self):
        order = self.create_order()
        transaction = Transaction(
            student_id=self.buyer.student_id,
            wallet_id=self.buyer_wallet.id,
            tx_id="ORDER-PAYMENT-1",
            type="Product Purchase",
            amount=Decimal("100.00"),
            description=f"Product purchase for order #{order.id}",
            status="Successful",
        )
        self.db.add(transaction)
        self.db.flush()

        payment = self.get_payment(transaction.tx_id)

        self.assertEqual(payment["seller_id"], self.seller.student_id)
        self.assertEqual(payment["order_id"], order.id)
        self.assertEqual(payment["payment_method"], "Wallet")

    def test_chapa_product_payment_is_displayed_as_chapa(self):
        order = self.create_order()
        transaction = Transaction(
            student_id=self.buyer.student_id,
            wallet_id=None,
            tx_id="TX-CHAPA-PRODUCT-1",
            type="Product Purchase",
            amount=Decimal("100.00"),
            description=f"Chapa split payment for order #{order.id}",
            status="Pending",
        )
        self.db.add(transaction)
        self.db.flush()

        payment = self.get_payment(transaction.tx_id)

        self.assertEqual(payment["seller_id"], self.seller.student_id)
        self.assertEqual(payment["order_id"], order.id)
        self.assertEqual(payment["payment_method"], "Chapa")
        self.assertEqual(payment["chapa_reference"], transaction.tx_id)

    def test_payout_uses_wallet_owner_and_is_not_an_order(self):
        transaction = Transaction(
            student_id=self.seller.student_id,
            wallet_id=self.seller_wallet.id,
            tx_id="PAYOUT-TEST-123",
            type="Wallet Withdrawal",
            amount=Decimal("-150.00"),
            description="Pending Withdrawal",
            status="Pending",
        )
        self.db.add(transaction)
        self.db.flush()

        payment = self.get_payment(transaction.tx_id)

        self.assertEqual(payment["seller_id"], self.seller.student_id)
        self.assertEqual(payment["order_id"], "-")
        self.assertEqual(payment["payment_method"], "Wallet")

    def test_chapa_deposit_uses_system_as_seller(self):
        transaction = Transaction(
            student_id=self.buyer.student_id,
            wallet_id=self.buyer_wallet.id,
            tx_id="CHAPA-DEPOSIT-1",
            type="Wallet Deposit",
            amount=Decimal("200.00"),
            description="Chapa wallet deposit initiated for payment-buyer",
            status="Successful",
        )
        self.db.add(transaction)
        self.db.flush()

        payment = self.get_payment(transaction.tx_id)

        self.assertEqual(payment["seller_id"], "System (Chapa)")
        self.assertEqual(payment["order_id"], "-")
        self.assertEqual(payment["payment_method"], "Chapa")
        self.assertEqual(payment["chapa_reference"], transaction.tx_id)

    def test_non_chapa_wallet_deposit_is_not_labeled_as_chapa(self):
        transaction = Transaction(
            student_id=self.buyer.student_id,
            wallet_id=self.buyer_wallet.id,
            tx_id="WALLET-DEPOSIT-1",
            type="Wallet Deposit",
            amount=Decimal("200.00"),
            description="Wallet deposit",
            status="Successful",
        )
        self.db.add(transaction)
        self.db.flush()

        payment = self.get_payment(transaction.tx_id)

        self.assertEqual(payment["payment_method"], "Wallet")
        self.assertIsNone(payment["chapa_reference"])

    def test_seller_payout_returns_chapa_provider_reference(self):
        provider = PayoutProvider(
            name="Chapa Test Bank",
            type="bank",
            code="12345",
        )
        self.db.add(provider)
        self.db.flush()
        account = SellerPaymentAccount(
            student_id=self.seller.student_id,
            provider_id=provider.id,
            business_name=self.seller.name,
            bank_code=provider.code,
            account_name=self.seller.name,
        )
        self.db.add(account)
        self.db.flush()

        reference = "PAYOUT-CHAPA-REFERENCE-1"
        self.db.add_all([
            PayoutTransaction(
                student_id=self.seller.student_id,
                wallet_id=self.seller_wallet.id,
                payout_account_id=account.id,
                provider_id=provider.id,
                amount=Decimal("150.00"),
                status="completed",
                provider_reference="CHAPA-PROVIDER-1",
                internal_reference=reference,
            ),
            Transaction(
                student_id=self.seller.student_id,
                wallet_id=self.seller_wallet.id,
                tx_id=reference,
                type="Seller Payout",
                amount=Decimal("-150.00"),
                description="Seller payout",
                status="Successful",
            ),
        ])
        self.db.flush()

        payment = self.get_payment(reference)

        self.assertEqual(payment["payment_method"], "Chapa")
        self.assertEqual(payment["provider_reference"], "CHAPA-PROVIDER-1")

    def test_order_payout_resolves_buyer_seller_order_and_failure_details(self):
        order = self.create_order()
        order.seller_id = self.seller.student_id
        provider = PayoutProvider(name="Chapa Test Bank", type="bank", code="12345")
        self.db.add(provider)
        self.db.flush()
        account = SellerPaymentAccount(
            student_id=self.seller.student_id,
            provider_id=provider.id,
            business_name=self.seller.name,
            bank_code=provider.code,
            account_name=self.seller.name,
        )
        self.db.add(account)
        self.db.flush()

        reference = f"ORDER-PAYOUT-{order.id}"
        self.db.add_all([
            PayoutTransaction(
                student_id=self.seller.student_id,
                payout_account_id=account.id,
                provider_id=provider.id,
                amount=Decimal("90.00"),
                status="failed",
                failure_reason="Chapa test transfers are unsupported.",
                internal_reference=reference,
            ),
            Transaction(
                student_id=self.seller.student_id,
                tx_id=reference,
                type="Seller Payout",
                amount=Decimal("-90.00"),
                description=f"Seller payout for order #{order.id}",
                status="Failed",
            ),
        ])
        self.db.flush()

        payment = self.get_payment(reference)

        self.assertEqual(payment["buyer_id"], self.buyer.student_id)
        self.assertEqual(payment["seller_id"], self.seller.student_id)
        self.assertEqual(payment["order_id"], order.id)
        self.assertEqual(payment["failure_reason"], "Chapa test transfers are unsupported.")
        self.assertIsNotNone(payment["payout_id"])

    def test_order_refund_keeps_order_and_seller(self):
        order = self.create_order()
        transaction = Transaction(
            student_id=self.buyer.student_id,
            wallet_id=self.buyer_wallet.id,
            tx_id=f"REFUND-{order.id}",
            type="Refund",
            amount=Decimal("100.00"),
            description=f"Refund for cancelled order #{order.id}",
            status="Successful",
        )
        self.db.add(transaction)
        self.db.flush()

        payment = self.get_payment(transaction.tx_id)

        self.assertEqual(payment["seller_id"], self.seller.student_id)
        self.assertEqual(payment["order_id"], order.id)