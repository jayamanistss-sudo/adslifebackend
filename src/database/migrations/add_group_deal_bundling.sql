ALTER TABLE vendors ADD COLUMN IF NOT EXISTS allow_bundle_partner boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS group_deal_offers (
  id SERIAL PRIMARY KEY,
  deal_id INT NOT NULL REFERENCES group_deals(id) ON DELETE CASCADE,
  offer_id INT NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
  added_by_vendor_id INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  UNIQUE(deal_id, offer_id)
);
