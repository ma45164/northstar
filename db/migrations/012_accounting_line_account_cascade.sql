ALTER TABLE accounting_journal_lines
  DROP CONSTRAINT IF EXISTS accounting_journal_lines_account_id_fkey;

ALTER TABLE accounting_journal_lines
  ADD CONSTRAINT accounting_journal_lines_account_id_fkey
  FOREIGN KEY (account_id)
  REFERENCES accounting_accounts(id)
  ON DELETE CASCADE;
