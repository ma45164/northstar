CREATE TABLE IF NOT EXISTS accounting_accounts (
  id text PRIMARY KEY,
  store_id text NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  account_type text NOT NULL CHECK (
    account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')
  ),
  normal_balance text NOT NULL CHECK (normal_balance IN ('debit', 'credit')),
  system_key text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, code),
  UNIQUE (store_id, system_key)
);

CREATE TABLE IF NOT EXISTS accounting_journal_entries (
  id text PRIMARY KEY,
  store_id text NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  entry_number text NOT NULL,
  entry_date date NOT NULL,
  description text NOT NULL,
  source_type text NOT NULL,
  source_id text NOT NULL,
  entry_kind text NOT NULL CHECK (entry_kind IN ('source', 'manual', 'reversal')),
  reversal_of text REFERENCES accounting_journal_entries(id),
  needs_review boolean NOT NULL DEFAULT false,
  review_note text NOT NULL DEFAULT '',
  posted_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, entry_number),
  CHECK ((entry_kind = 'reversal') = (reversal_of IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS accounting_journal_entries_store_date_idx
  ON accounting_journal_entries (store_id, entry_date, entry_number);
CREATE INDEX IF NOT EXISTS accounting_journal_entries_source_idx
  ON accounting_journal_entries (store_id, source_type, source_id);

CREATE TABLE IF NOT EXISTS accounting_journal_lines (
  entry_id text NOT NULL REFERENCES accounting_journal_entries(id) ON DELETE CASCADE,
  line_number smallint NOT NULL CHECK (line_number > 0),
  account_id text NOT NULL REFERENCES accounting_accounts(id),
  description text NOT NULL DEFAULT '',
  debit numeric(18, 2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(18, 2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  PRIMARY KEY (entry_id, line_number),
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
);

CREATE INDEX IF NOT EXISTS accounting_journal_lines_account_idx
  ON accounting_journal_lines (account_id, entry_id);

CREATE TABLE IF NOT EXISTS accounting_source_state (
  store_id text NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  source_type text NOT NULL,
  source_id text NOT NULL,
  content_hash char(64) NOT NULL,
  current_entry_id text REFERENCES accounting_journal_entries(id),
  needs_review boolean NOT NULL DEFAULT false,
  review_note text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, source_type, source_id)
);

CREATE TABLE IF NOT EXISTS accounting_period_locks (
  store_id text NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  period_start date NOT NULL,
  period_end date NOT NULL,
  closed_by text REFERENCES users(id) ON DELETE SET NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, period_start, period_end),
  CHECK (period_end >= period_start)
);

CREATE TABLE IF NOT EXISTS accounting_store_setup (
  store_id text PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
  history_backfilled boolean NOT NULL DEFAULT false,
  history_backfilled_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION prevent_accounting_journal_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Posted accounting journal records are immutable; create a reversing entry instead.';
END;
$$;

DROP TRIGGER IF EXISTS accounting_journal_entries_immutable ON accounting_journal_entries;
CREATE TRIGGER accounting_journal_entries_immutable
  BEFORE UPDATE OR DELETE ON accounting_journal_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_accounting_journal_mutation();

DROP TRIGGER IF EXISTS accounting_journal_lines_immutable ON accounting_journal_lines;
CREATE TRIGGER accounting_journal_lines_immutable
  BEFORE UPDATE OR DELETE ON accounting_journal_lines
  FOR EACH ROW EXECUTE FUNCTION prevent_accounting_journal_mutation();

CREATE OR REPLACE FUNCTION ensure_accounting_entry_balanced()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_entry_id text;
  debit_total numeric(18, 2);
  credit_total numeric(18, 2);
BEGIN
  target_entry_id := CASE
    WHEN TG_TABLE_NAME = 'accounting_journal_entries' THEN to_jsonb(NEW)->>'id'
    ELSE to_jsonb(NEW)->>'entry_id'
  END;
  SELECT COALESCE(sum(debit), 0), COALESCE(sum(credit), 0)
    INTO debit_total, credit_total
    FROM accounting_journal_lines
    WHERE entry_id = target_entry_id;
  IF debit_total <= 0 OR debit_total <> credit_total THEN
    RAISE EXCEPTION 'Accounting journal entry % must have equal, non-zero debit and credit totals.', target_entry_id;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS accounting_entry_balanced_from_header ON accounting_journal_entries;
CREATE CONSTRAINT TRIGGER accounting_entry_balanced_from_header
  AFTER INSERT ON accounting_journal_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ensure_accounting_entry_balanced();

DROP TRIGGER IF EXISTS accounting_entry_balanced_from_lines ON accounting_journal_lines;
CREATE CONSTRAINT TRIGGER accounting_entry_balanced_from_lines
  AFTER INSERT ON accounting_journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ensure_accounting_entry_balanced();
