ALTER TABLE users
  ADD COLUMN IF NOT EXISTS can_manage_credit boolean NOT NULL DEFAULT false;
