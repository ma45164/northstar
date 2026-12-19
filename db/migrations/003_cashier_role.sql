ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM users
    WHERE role NOT IN ('owner', 'admin', 'manager', 'retail_staff', 'cashier')
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_role_check
      CHECK (role IN ('owner', 'admin', 'manager', 'retail_staff', 'cashier'));
  END IF;
END
$$;
