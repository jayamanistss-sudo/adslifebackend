CREATE TABLE IF NOT EXISTS offer_expiry_notifications (
  id SERIAL PRIMARY KEY,
  offer_id INT NOT NULL,
  user_id INT NOT NULL,
  sent_at TIMESTAMP NOT NULL DEFAULT now(),
  UNIQUE(offer_id, user_id)
);
