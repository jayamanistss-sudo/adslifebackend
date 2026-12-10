-- Shop listings + automatic offer discovery (free sources only).
--
-- * Unclaimed listings: a vendor row with no owner yet (user_id NULL,
--   is_claimed = false), created by an admin from public info so the shop
--   shows in the feed/map. The shop can claim it later (business_claims).
-- * Offer discovery: a daily job crawls a listing's own website, extracts
--   offers into offer_candidates, and an admin approves them into real
--   offers marked source = 'web' (shown as "Found online", no redemption).
--
-- Idempotent: safe to run more than once.

BEGIN;

ALTER TABLE vendors ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS is_claimed boolean NOT NULL DEFAULT true;
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS discovery_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS discovery_last_run_at timestamp NULL;
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS discovery_last_status varchar(300) NULL;

ALTER TABLE offers ADD COLUMN IF NOT EXISTS source varchar(20) NOT NULL DEFAULT 'vendor';
ALTER TABLE offers ADD COLUMN IF NOT EXISTS source_url text NULL;
ALTER TABLE offers ADD COLUMN IF NOT EXISTS source_checked_at timestamp NULL;
CREATE INDEX IF NOT EXISTS idx_offers_source ON offers (source);

CREATE TABLE IF NOT EXISTS offer_candidates (
  id               serial PRIMARY KEY,
  vendor_id        int NOT NULL,
  title            varchar(300) NOT NULL,
  description      text NULL,
  discount_percent numeric(5,2) NULL,
  original_price   numeric(12,2) NULL,
  offer_price      numeric(12,2) NULL,
  coupon_code      varchar(100) NULL,
  valid_until      timestamp NULL,
  source_url       text NOT NULL,
  excerpt          text NULL,
  extracted_by     varchar(20) NOT NULL DEFAULT 'gemini',
  content_hash     varchar(64) NOT NULL,
  status           varchar(20) NOT NULL DEFAULT 'pending',
  offer_id         int NULL,
  reviewed_by      int NULL,
  reviewed_at      timestamp NULL,
  created_at       timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_offer_candidates_vendor_hash ON offer_candidates (vendor_id, content_hash);
CREATE INDEX IF NOT EXISTS idx_offer_candidates_status ON offer_candidates (status, created_at DESC);

CREATE TABLE IF NOT EXISTS business_claims (
  id            serial PRIMARY KEY,
  vendor_id     int NOT NULL,
  user_id       int NOT NULL,
  contact_name  varchar(150) NOT NULL,
  phone         varchar(20) NOT NULL,
  role          varchar(60) NOT NULL,
  message       text NULL,
  status        varchar(20) NOT NULL DEFAULT 'pending',
  review_note   text NULL,
  reviewed_by   int NULL,
  reviewed_at   timestamp NULL,
  created_at    timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_claims_status ON business_claims (status, created_at DESC);
-- One open claim per user per listing.
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_claims_pending
  ON business_claims (vendor_id, user_id) WHERE status = 'pending';

COMMIT;
