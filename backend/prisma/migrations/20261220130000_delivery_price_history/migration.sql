-- Delivery price changes: every change to a delivery's per-bottle price is
-- kept forever, with the old/new price, mandatory reason, actor and exact
-- time. Append-only: UPDATE and DELETE are blocked at the database level.
--
-- Additive only: no existing table or row is changed. Existing deliveries
-- simply start with no price-history rows until their next price change.

CREATE TABLE "delivery_price_history" (
    "id"             TEXT           NOT NULL,
    "deliveryId"     TEXT           NOT NULL,
    "oldPrice"       DECIMAL(12,2)  NOT NULL,
    "newPrice"       DECIMAL(12,2)  NOT NULL,
    "reason"         TEXT           NOT NULL,
    "changedById"    TEXT           NOT NULL,
    "changedAt"      TIMESTAMP(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotencyKey" TEXT           NOT NULL,

    CONSTRAINT "delivery_price_history_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "delivery_price_history_idempotencyKey_key"
  ON "delivery_price_history"("idempotencyKey");
CREATE INDEX "delivery_price_history_deliveryId_changedAt_idx"
  ON "delivery_price_history"("deliveryId", "changedAt");
CREATE INDEX "delivery_price_history_changedById_changedAt_idx"
  ON "delivery_price_history"("changedById", "changedAt");
CREATE INDEX "delivery_price_history_changedAt_idx"
  ON "delivery_price_history"("changedAt");

ALTER TABLE "delivery_price_history"
  ADD CONSTRAINT "delivery_price_history_deliveryId_fkey"
  FOREIGN KEY ("deliveryId") REFERENCES "deliveries"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "delivery_price_history"
  ADD CONSTRAINT "delivery_price_history_changedById_fkey"
  FOREIGN KEY ("changedById") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- A price history row is only meaningful for a real, non-negative change with
-- a mandatory reason.
ALTER TABLE "delivery_price_history"
  ADD CONSTRAINT "delivery_price_history_prices_valid"
  CHECK ("oldPrice" >= 0 AND "newPrice" >= 0 AND "oldPrice" <> "newPrice");

ALTER TABLE "delivery_price_history"
  ADD CONSTRAINT "delivery_price_history_reason_required"
  CHECK (char_length(btrim("reason")) >= 3);

CREATE TRIGGER delivery_price_history_no_delete
  BEFORE DELETE ON delivery_price_history
  FOR EACH ROW EXECUTE FUNCTION farah_prevent_financial_delete();

CREATE TRIGGER delivery_price_history_no_update
  BEFORE UPDATE ON delivery_price_history
  FOR EACH ROW EXECUTE FUNCTION farah_prevent_ledger_update();
