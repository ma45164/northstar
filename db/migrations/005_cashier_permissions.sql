ALTER TABLE users
  ADD COLUMN IF NOT EXISTS permissions jsonb;

UPDATE users
SET permissions = jsonb_build_array(
  'dashboard.access',
  'pos.access',
  'pos.create_sales'
) || CASE
  WHEN can_manage_credit THEN jsonb_build_array('pos.credit_payment')
  ELSE '[]'::jsonb
END
WHERE role = 'cashier' AND permissions IS NULL;

UPDATE users
SET permissions = '[]'::jsonb
WHERE permissions IS NULL;

ALTER TABLE users
  ALTER COLUMN permissions SET DEFAULT '[]'::jsonb,
  ALTER COLUMN permissions SET NOT NULL;
