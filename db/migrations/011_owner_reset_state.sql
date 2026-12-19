CREATE TABLE IF NOT EXISTS application_setup_state (
  id smallint PRIMARY KEY CHECK (id = 1),
  owner_setup_required boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO application_setup_state (id, owner_setup_required)
VALUES (1, false)
ON CONFLICT (id) DO NOTHING;
