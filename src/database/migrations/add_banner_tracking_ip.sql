-- Anonymous banner view/click dedup previously relied only on an in-memory
-- Map (banner-ads.controller.ts), which loses its state on every deploy/
-- restart and gave no persisted signal to dedupe against — unlike the
-- authenticated path, which already dedupes safely via an advisory lock +
-- INSERT ... WHERE NOT EXISTS against the real table. Storing the IP lets
-- the anonymous path use that exact same safe pattern instead.
ALTER TABLE banner_impressions ADD COLUMN IF NOT EXISTS ip varchar(64);
ALTER TABLE banner_clicks ADD COLUMN IF NOT EXISTS ip varchar(64);
