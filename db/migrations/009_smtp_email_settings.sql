ALTER TABLE sale_email_settings
  ADD COLUMN IF NOT EXISTS smtp_host text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS smtp_port integer NOT NULL DEFAULT 465,
  ADD COLUMN IF NOT EXISTS smtp_secure boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS smtp_user text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS smtp_password_encrypted text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS smtp_from_email text NOT NULL DEFAULT '';
