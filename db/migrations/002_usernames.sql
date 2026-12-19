ALTER TABLE users ADD COLUMN IF NOT EXISTS username text;

UPDATE users
SET username = lower(email)
WHERE username IS NULL;

ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ALTER COLUMN username SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx
  ON users (lower(username));
