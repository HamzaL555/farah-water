-- "Pay this order from the customer's deposit" and the ledger legs it needs.
--
-- 1. PaymentMethod.DEPOSIT marks money that left a customer's deposit to
--    settle a delivery. It is real revenue at that moment (the company no
--    longer owes that money back), so it lives in `payments` with every other
--    payment instead of being a silent edit of `paidAmount`.
-- 2. DepositTxType.DEPOSIT_USE is the matching negative entry in the
--    append-only deposit ledger, so the per-water deposit balance stays the
--    sum of its rows and can never go negative.
-- 3. Orders remember the admin's choice (`useDeposit`) and what was actually
--    applied (`depositApplied`). Both default to safe values so existing
--    orders are untouched.

ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'DEPOSIT';
ALTER TYPE "DepositTxType" ADD VALUE IF NOT EXISTS 'DEPOSIT_USE';

ALTER TABLE "orders"
  ADD COLUMN "useDeposit" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "depositApplied" DECIMAL(12, 2) NOT NULL DEFAULT 0;

ALTER TABLE "orders"
  ADD CONSTRAINT "orders_depositApplied_non_negative" CHECK ("depositApplied" >= 0);
