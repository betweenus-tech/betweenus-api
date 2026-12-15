-- Personal bookkeeping is private to the verified subject, even for contacts
-- whose email happens to match another account.
CREATE TABLE private_ledgers (
  owner_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL CHECK (revision > 0),
  ledger JSONB NOT NULL CHECK (jsonb_typeof(ledger) = 'object')
);
ALTER TABLE private_ledgers ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON private_ledgers FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON private_ledgers FROM authenticated; END IF;
END $$;

CREATE TABLE account_preferences (
 owner_id TEXT PRIMARY KEY,
 appearance TEXT NOT NULL CHECK (appearance IN ('system','light','dark'))
);
ALTER TABLE account_preferences ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON account_preferences FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON account_preferences FROM authenticated; END IF;
END $$;
