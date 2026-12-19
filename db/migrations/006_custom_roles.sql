CREATE TABLE IF NOT EXISTS user_roles (
  role_key text PRIMARY KEY CHECK (role_key ~ '^[a-z][a-z0-9_]{1,63}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 48),
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS user_roles_name_lower_idx
  ON user_roles (lower(name));

INSERT INTO user_roles (role_key, name, is_system)
VALUES
  ('manager', 'Manager', true),
  ('retail_staff', 'Retail Staff', true),
  ('cashier', 'Cashier', true)
ON CONFLICT (role_key) DO NOTHING;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;

CREATE TABLE IF NOT EXISTS schema_migrations (
  migration_name text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
    WHERE migration_name = '006_custom_roles'
  ) THEN
    UPDATE users
    SET permissions = '["*"]'::jsonb
    WHERE role IN ('manager', 'retail_staff');

    INSERT INTO schema_migrations (migration_name)
    VALUES ('006_custom_roles');
  END IF;
END
$$;
