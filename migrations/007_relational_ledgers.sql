-- Run inside the migration transaction. A writer using the old schema must
-- either finish before the backfill or fail when its old column is gone.
LOCK TABLE private_ledgers, currency_settings IN ACCESS EXCLUSIVE MODE;

CREATE TABLE private_people (
  owner_id text REFERENCES private_ledgers(owner_id),
  id uuid,
  position integer NOT NULL,
  name text NOT NULL,
  source text NOT NULL CHECK (source IN ('custom','contact')),
  email text,
  phone text,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (owner_id,id),
  UNIQUE (owner_id,position)
);

CREATE TABLE private_spaces (
  owner_id text REFERENCES private_ledgers(owner_id),
  id uuid,
  position integer NOT NULL,
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('debt','temporary','permanent')),
  currency text NOT NULL REFERENCES currencies(code),
  weekday smallint CHECK (kind = 'permanent' AND weekday BETWEEN 0 AND 6 OR weekday IS NULL),
  archived boolean NOT NULL,
  trip boolean CHECK (trip IS NULL OR (trip AND kind='temporary')),
  ended boolean CHECK (ended IS NULL OR trip IS TRUE),
  PRIMARY KEY (owner_id,id),
  UNIQUE (owner_id,id,currency),
  UNIQUE (owner_id,position)
);

CREATE TABLE private_space_members (
  owner_id text,
  space_id uuid,
  person_id uuid,
  position integer NOT NULL,
  PRIMARY KEY (owner_id,space_id,person_id),
  UNIQUE (owner_id,space_id,position),
  FOREIGN KEY (owner_id,space_id) REFERENCES private_spaces ON DELETE CASCADE,
  FOREIGN KEY (owner_id,person_id) REFERENCES private_people ON DELETE CASCADE
);
CREATE INDEX private_members_person ON private_space_members(owner_id,person_id);

CREATE TABLE private_debts (
  owner_id text REFERENCES private_ledgers(owner_id),
  id uuid,
  position integer NOT NULL,
  name text NOT NULL,
  person_id uuid,
  former_person_id uuid,
  space_id uuid,
  direction text NOT NULL CHECK (direction IN ('lent','borrowed')),
  amount_minor integer NOT NULL CHECK (amount_minor BETWEEN 1 AND 1000000000),
  currency text NOT NULL REFERENCES currencies(code),
  incurred_on date NOT NULL,
  note text NOT NULL,
  PRIMARY KEY (owner_id,id),
  UNIQUE (owner_id,position),
  CHECK (person_id IS NULL OR former_person_id IS NULL),
  FOREIGN KEY (owner_id,person_id) REFERENCES private_people,
  FOREIGN KEY (owner_id,space_id,currency) REFERENCES private_spaces(owner_id,id,currency) ON DELETE CASCADE
);
CREATE INDEX private_debts_space ON private_debts(owner_id,space_id);
CREATE INDEX private_debts_person ON private_debts(owner_id,person_id);

CREATE TABLE private_debt_payments (
  owner_id text,
  debt_id uuid,
  id uuid,
  position integer NOT NULL,
  amount_minor integer NOT NULL CHECK (amount_minor BETWEEN -1000000000 AND 1000000000),
  created_at timestamptz NOT NULL,
  reverses_id uuid,
  source text CHECK (source IS NULL OR (source='archive' AND amount_minor > 0)),
  PRIMARY KEY (owner_id,debt_id,id),
  UNIQUE (owner_id,debt_id,position),
  UNIQUE (owner_id,debt_id,reverses_id),
  CHECK (amount_minor <> 0 AND (amount_minor < 0) = (reverses_id IS NOT NULL)),
  FOREIGN KEY (owner_id,debt_id) REFERENCES private_debts ON DELETE CASCADE,
  FOREIGN KEY (owner_id,debt_id,reverses_id) REFERENCES private_debt_payments
);

CREATE TABLE private_events (
  owner_id text,
  space_id uuid NOT NULL,
  id uuid,
  position integer NOT NULL,
  title text NOT NULL,
  event_date date NOT NULL,
  total_minor integer NOT NULL CHECK (total_minor BETWEEN 1 AND 1000000000),
  currency text NOT NULL,
  payer_id text NOT NULL,
  split_mode text NOT NULL CHECK (split_mode IN ('equal','manual')),
  partial_payments boolean NOT NULL,
  PRIMARY KEY (owner_id,id),
  UNIQUE (owner_id,space_id,position),
  FOREIGN KEY (owner_id,space_id,currency) REFERENCES private_spaces(owner_id,id,currency) ON DELETE CASCADE
);

-- Participant IDs and names are historical snapshots. A contact may later
-- be deleted. 'self' may pay without participating in the split.
CREATE TABLE private_event_participants (
  owner_id text,
  event_id uuid,
  participant_id text,
  position integer NOT NULL,
  name text NOT NULL,
  share_minor integer NOT NULL CHECK (share_minor BETWEEN 0 AND 1000000000),
  percentage text CHECK (percentage::numeric BETWEEN 0 AND 100),
  PRIMARY KEY (owner_id,event_id,participant_id),
  UNIQUE (owner_id,event_id,position),
  FOREIGN KEY (owner_id,event_id) REFERENCES private_events ON DELETE CASCADE
);

CREATE TABLE private_event_payments (
  owner_id text,
  event_id uuid,
  participant_id text,
  id uuid,
  position integer NOT NULL,
  amount_minor integer NOT NULL CHECK (amount_minor BETWEEN -1000000000 AND 1000000000),
  created_at timestamptz NOT NULL,
  reverses_id uuid,
  source text CHECK (source IS NULL OR (source='archive' AND amount_minor > 0)),
  PRIMARY KEY (owner_id,event_id,participant_id,id),
  UNIQUE (owner_id,event_id,participant_id,position),
  UNIQUE (owner_id,event_id,participant_id,reverses_id),
  CHECK (amount_minor <> 0 AND (amount_minor < 0) = (reverses_id IS NOT NULL)),
  FOREIGN KEY (owner_id,event_id,participant_id) REFERENCES private_event_participants ON DELETE CASCADE,
  FOREIGN KEY (owner_id,event_id,participant_id,reverses_id) REFERENCES private_event_payments
);

CREATE TABLE private_exchange_rates (
  owner_id text REFERENCES currency_settings(owner_id),
  position integer CHECK (position BETWEEN 1 AND 500),
  base_currency text NOT NULL REFERENCES currencies(code),
  quote_currency text NOT NULL REFERENCES currencies(code),
  rate numeric NOT NULL CHECK (rate > 0 AND rate <= 1000000000 AND scale(rate) <= 12),
  source text NOT NULL CHECK (source IN ('manual','suggested')),
  -- The wire format allows sub-microsecond precision and optional fractions.
  as_of text NOT NULL,
  PRIMARY KEY (owner_id,position),
  CHECK (base_currency <> quote_currency)
);
CREATE UNIQUE INDEX private_rate_pair ON private_exchange_rates
  (owner_id,least(base_currency,quote_currency),greatest(base_currency,quote_currency));

-- New appends sort by increasing revision, prepends by negative revision.
-- Existing rows occupy the opposite range so any starting revision works.
INSERT INTO private_people
SELECT owner_id, (p->>'id')::uuid, n-jsonb_array_length(ledger->'people'),
       p->>'name', p->>'source', p->>'email', p->>'phone', (p->>'createdAt')::timestamptz
FROM private_ledgers, jsonb_array_elements(ledger->'people') WITH ORDINALITY people(p,n);

INSERT INTO private_spaces
SELECT owner_id, (v->>'id')::uuid, n, v->>'title', v->>'kind', v->>'currency',
       (v->>'weekday')::smallint, (v->>'archived')::boolean, (v->>'trip')::boolean, (v->>'ended')::boolean
FROM private_ledgers, jsonb_array_elements(ledger->'vaults') WITH ORDINALITY vaults(v,n);

INSERT INTO private_space_members
SELECT owner_id, (v->>'id')::uuid, member::uuid, n
FROM private_ledgers, jsonb_array_elements(ledger->'vaults') v,
     jsonb_array_elements_text(v->'memberIds') WITH ORDINALITY members(member,n);

INSERT INTO private_debts
SELECT owner_id, (d->>'id')::uuid, n, d->>'name', (d->>'personId')::uuid,
       (d->>'formerPersonId')::uuid, (d->>'vaultId')::uuid, d->>'direction',
       (d->>'amountMinor')::integer, d->>'currency', (d->>'date')::date, d->>'note'
FROM private_ledgers, jsonb_array_elements(ledger->'records') WITH ORDINALITY debts(d,n);

INSERT INTO private_debt_payments
SELECT owner_id, (d->>'id')::uuid, (p->>'id')::uuid, n-jsonb_array_length(d->'payments'),
       (p->>'amountMinor')::integer, (p->>'createdAt')::timestamptz, (p->>'reversesId')::uuid, p->>'source'
FROM private_ledgers, jsonb_array_elements(ledger->'records') d,
     jsonb_array_elements(d->'payments') WITH ORDINALITY payments(p,n);

INSERT INTO private_events
SELECT owner_id, (v->>'id')::uuid, (e->>'id')::uuid, n-jsonb_array_length(v->'events'),
       e->>'title', (e->>'date')::date, (e->>'totalMinor')::integer, e->>'currency',
       e->>'payerId', e->>'splitMode', (e->>'partialPayments')::boolean
FROM private_ledgers, jsonb_array_elements(ledger->'vaults') v,
     jsonb_array_elements(v->'events') WITH ORDINALITY events(e,n);

INSERT INTO private_event_participants
SELECT owner_id, (e->>'id')::uuid, p->>'id', n, p->>'name',
       (e->'shares'->>(p->>'id'))::integer, e->'percentages'->>(p->>'id')
FROM private_ledgers, jsonb_array_elements(ledger->'vaults') v, jsonb_array_elements(v->'events') e,
     jsonb_array_elements(e->'participants') WITH ORDINALITY participants(p,n);

INSERT INTO private_event_payments
SELECT owner_id, (e->>'id')::uuid, participant, (p->>'id')::uuid, n-jsonb_array_length(history),
       (p->>'amountMinor')::integer, (p->>'createdAt')::timestamptz, (p->>'reversesId')::uuid, p->>'source'
FROM private_ledgers, jsonb_array_elements(ledger->'vaults') v, jsonb_array_elements(v->'events') e,
     jsonb_each(e->'payments') entries(participant,history),
     jsonb_array_elements(history) WITH ORDINALITY payments(p,n);

INSERT INTO private_exchange_rates
SELECT owner_id, n, r->>'baseCurrency', r->>'quoteCurrency', (r->>'rate')::numeric, r->>'source', r->>'asOf'
FROM currency_settings, jsonb_array_elements(rates) WITH ORDINALITY quotes(r,n);

-- These views reconstruct the current mobile contract within one MVCC snapshot.
-- They store no documents and always respect the querying role's permissions.
CREATE SCHEMA betweenus_private;
REVOKE ALL ON SCHEMA betweenus_private FROM PUBLIC;

CREATE VIEW betweenus_private.expenses WITH (security_invoker=true) AS
SELECT e.owner_id, e.space_id, e.position,
  jsonb_strip_nulls(jsonb_build_object(
    'id',e.id,'title',e.title,'date',e.event_date,'currency',e.currency,'totalMinor',e.total_minor,
    'payerId',e.payer_id,'splitMode',e.split_mode,'partialPayments',e.partial_payments,
    'participants',split.people,'shares',split.shares,'percentages',split.percentages,
    'payments',coalesce(split.payments,'{}')
  )) AS expense
FROM private_events e
CROSS JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object(
           'id',p.participant_id,'name',p.name,'isSelf',p.participant_id='self'
         ) ORDER BY p.position) AS people,
         jsonb_object_agg(p.participant_id,p.share_minor) AS shares,
         jsonb_object_agg(p.participant_id,p.percentage) FILTER (WHERE p.percentage IS NOT NULL) AS percentages,
         jsonb_object_agg(p.participant_id,h.history) FILTER (WHERE h.history IS NOT NULL) AS payments
  FROM private_event_participants p
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object(
             'id',a.id,'amountMinor',a.amount_minor,'reversesId',a.reverses_id,'source',a.source,
             'createdAt',to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
           ) ORDER BY a.position) AS history
    FROM private_event_payments a
    WHERE (a.owner_id,a.event_id,a.participant_id)=(p.owner_id,p.event_id,p.participant_id)
  ) h ON true
  WHERE (p.owner_id,p.event_id)=(e.owner_id,e.id)
) split;

CREATE VIEW betweenus_private.ledgers WITH (security_invoker=true) AS
SELECT l.owner_id,l.revision,jsonb_build_object(
  'version',5,
  'people',coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id',p.id,'name',p.name,'source',p.source,'email',p.email,'phone',p.phone,
      'createdAt',to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ) ORDER BY p.position)
    FROM private_people p WHERE p.owner_id=l.owner_id
  ),'[]'),
  'records',coalesce((
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id',d.id,'name',d.name,'personId',d.person_id,'formerPersonId',d.former_person_id,
      'vaultId',d.space_id,'direction',d.direction,'currency',d.currency,
      'amountMinor',d.amount_minor,'date',d.incurred_on,'note',d.note,
      'payments',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id',a.id,'amountMinor',a.amount_minor,'reversesId',a.reverses_id,'source',a.source,
          'createdAt',to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ) ORDER BY a.position)
        FROM private_debt_payments a WHERE (a.owner_id,a.debt_id)=(d.owner_id,d.id)
      ),'[]')
    )) ORDER BY d.position)
    FROM private_debts d WHERE d.owner_id=l.owner_id
  ),'[]'),
  'vaults',coalesce((
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id',v.id,'title',v.title,'kind',v.kind,'currency',v.currency,'weekday',v.weekday,
      'archived',v.archived,'trip',v.trip,'ended',v.ended,
      'memberIds',coalesce((
        SELECT jsonb_agg(m.person_id ORDER BY m.position)
        FROM private_space_members m WHERE (m.owner_id,m.space_id)=(v.owner_id,v.id)
      ),'[]'),
      'events',coalesce((
        SELECT jsonb_agg(e.expense ORDER BY e.position)
        FROM betweenus_private.expenses e WHERE (e.owner_id,e.space_id)=(v.owner_id,v.id)
      ),'[]')
    )) ORDER BY v.position)
    FROM private_spaces v WHERE v.owner_id=l.owner_id
  ),'[]')
) AS ledger FROM private_ledgers l;

CREATE VIEW betweenus_private.settings WITH (security_invoker=true) AS
SELECT c.owner_id,c.main_currency,coalesce((
  SELECT jsonb_agg(jsonb_build_object(
    'baseCurrency',r.base_currency,'quoteCurrency',r.quote_currency,
    'rate',r.rate::text,'source',r.source,'asOf',r.as_of
  ) ORDER BY r.position)
  FROM private_exchange_rates r WHERE r.owner_id=c.owner_id
),'[]') AS rates FROM currency_settings c;

-- An unknown version, unmapped field, reordered participant, lost precision
-- or any other discrepancy aborts the entire migration before cutover.
DO $$ BEGIN
  IF EXISTS (SELECT FROM private_ledgers l LEFT JOIN betweenus_private.ledgers s USING(owner_id)
             WHERE l.ledger IS DISTINCT FROM s.ledger)
     OR EXISTS (SELECT FROM currency_settings c LEFT JOIN betweenus_private.settings s USING(owner_id)
                WHERE c.rates IS DISTINCT FROM s.rates) THEN
    RAISE EXCEPTION 'Personal record migration failed round-trip verification';
  END IF;
END $$;
ALTER TABLE private_ledgers DROP COLUMN ledger;
ALTER TABLE currency_settings DROP COLUMN rates;

DO $$
DECLARE
  item text;
  browser text;
BEGIN
  FOREACH item IN ARRAY ARRAY[
    'private_people','private_spaces','private_space_members','private_debts',
    'private_debt_payments','private_events','private_event_participants',
    'private_event_payments','private_exchange_rates'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',item);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC',item);
    FOREACH browser IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT FROM pg_roles WHERE rolname=browser) THEN
        EXECUTE format('REVOKE ALL ON %I FROM %I',item,browser);
      END IF;
    END LOOP;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='betweenus_api') THEN
      EXECUTE format(
        'CREATE POLICY api_access ON %I TO betweenus_api
         USING (current_user = ''betweenus_api'') WITH CHECK (current_user = ''betweenus_api'')',item);
      EXECUTE format('GRANT SELECT, INSERT ON %I TO betweenus_api',item);
    END IF;
  END LOOP;
  REVOKE ALL ON ALL TABLES IN SCHEMA betweenus_private FROM PUBLIC;
  FOREACH browser IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname=browser) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA betweenus_private FROM %I',browser);
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA betweenus_private FROM %I',browser);
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='betweenus_api') THEN
    GRANT USAGE ON SCHEMA betweenus_private TO betweenus_api;
    GRANT SELECT ON ALL TABLES IN SCHEMA betweenus_private TO betweenus_api;
    GRANT UPDATE ON private_people,private_spaces,private_debts TO betweenus_api;
    GRANT DELETE ON private_people,private_spaces,private_space_members,private_exchange_rates TO betweenus_api;
  END IF;
END $$;
