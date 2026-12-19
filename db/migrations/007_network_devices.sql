ALTER TABLE sessions ADD COLUMN IF NOT EXISTS device_id text;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS device_name text;

CREATE INDEX IF NOT EXISTS sessions_device_id_idx ON sessions (device_id);

CREATE TABLE IF NOT EXISTS network_devices (
  device_id text PRIMARY KEY CHECK (
    device_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  ),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  ip_address text NOT NULL DEFAULT 'Unknown',
  user_agent text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS network_devices_last_seen_at_idx
  ON network_devices (last_seen_at DESC);
