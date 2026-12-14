-- Telegram assistant for shop owners.
--
-- * telegram_links: one Telegram private chat per shop. The owner connects it
--   from the vendor dashboard via a one-time link; after that the bot knows
--   which shop it is talking to. `state` holds the chat's current step
--   (e.g. waiting for a code or for the offer text after a photo).
-- * telegram_link_tokens: one-time, 15-minute tokens behind the
--   t.me/<bot>?start=<token> link. Only the SHA-256 hash is stored.
-- * telegram_offer_drafts: an offer the AI wrote from the owner's photo/text,
--   waiting for the owner to tap Publish / Change / Cancel.
--
-- Idempotent: safe to run more than once.

BEGIN;

CREATE TABLE IF NOT EXISTS telegram_links (
  id                     serial PRIMARY KEY,
  vendor_id              int NOT NULL,
  user_id                int NOT NULL,
  chat_id                bigint NOT NULL,
  tg_user_id             bigint NOT NULL,
  tg_username            varchar(64) NULL,
  tg_name                varchar(150) NULL,
  alerts_enabled         boolean NOT NULL DEFAULT true,
  daily_summary_enabled  boolean NOT NULL DEFAULT true,
  state                  jsonb NULL,
  linked_at              timestamp NOT NULL DEFAULT now(),
  last_seen_at           timestamp NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_telegram_links_vendor ON telegram_links (vendor_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_telegram_links_chat ON telegram_links (chat_id);
CREATE INDEX IF NOT EXISTS idx_telegram_links_user ON telegram_links (user_id);

CREATE TABLE IF NOT EXISTS telegram_link_tokens (
  token_hash  varchar(64) PRIMARY KEY,
  vendor_id   int NOT NULL,
  user_id     int NOT NULL,
  expires_at  timestamp NOT NULL,
  used_at     timestamp NULL,
  created_at  timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_telegram_link_tokens_vendor ON telegram_link_tokens (vendor_id);

CREATE TABLE IF NOT EXISTS telegram_offer_drafts (
  id           serial PRIMARY KEY,
  vendor_id    int NOT NULL,
  chat_id      bigint NOT NULL,
  source_text  text NOT NULL,
  image_url    text NULL,
  data         jsonb NOT NULL,
  -- pending | publishing | published | cancelled | failed
  status       varchar(20) NOT NULL DEFAULT 'pending',
  offer_id     int NULL,
  created_at   timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_telegram_offer_drafts_vendor ON telegram_offer_drafts (vendor_id, created_at DESC);

COMMIT;
