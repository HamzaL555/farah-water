-- A company branch needs its own address and optional pin so the panel and the
-- delivery screen can open that exact branch in Google Maps. Nullable: existing
-- offices keep working and the link falls back to a name search.
ALTER TABLE "offices" ADD COLUMN "address" TEXT;
ALTER TABLE "offices" ADD COLUMN "latitude" DECIMAL(9,6);
ALTER TABLE "offices" ADD COLUMN "longitude" DECIMAL(9,6);
