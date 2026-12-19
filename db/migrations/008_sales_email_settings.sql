CREATE TABLE IF NOT EXISTS sale_email_settings (
  id smallint PRIMARY KEY CHECK (id = 1),
  recipient_email text NOT NULL DEFAULT '',
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (char_length(recipient_email) <= 254)
);

INSERT INTO sale_email_settings (id, recipient_email, enabled)
VALUES (1, '', false)
ON CONFLICT (id) DO NOTHING;
