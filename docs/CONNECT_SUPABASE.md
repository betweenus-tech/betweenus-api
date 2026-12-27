# Connect your Supabase project

This setup connects an existing owner-controlled project. It does not provision services, send emails or deploy anything. Keep database passwords, connection strings, SMTP passwords, secret keys and user access tokens out of chat and source control.

## 1. Copy public configuration

Open your project in the [Supabase dashboard](https://supabase.com/dashboard), then **Connect**. Copy the **Project URL** and **publishable key** (`sb_publishable_...`). Keys are also under **Settings → API Keys**. Dashboard labels can change; choose the publishable key, never `sb_secret_...` or legacy `service_role`.

Configure the Expo client's ignored local `.env`:

```dotenv
EXPO_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_YOUR_PUBLIC_KEY
EXPO_PUBLIC_API_URL=http://localhost:3001
```

Check the frontend README for its current start command. For a physical device, use the approved API HTTPS origin or an authorized HTTPS tunnel to the real-mode API. The mobile client only accepts cleartext HTTP on loopback. `localhost` on a phone means the phone. Remote clients need a reachable HTTPS API; this guide does not deploy one. Restart Expo after changing public variables.

The API's existing environment variable is named `SUPABASE_ANON_KEY` for compatibility. **Put the same publishable key in it**; no legacy anon key is required. The adapter sends it as the Supabase `apikey` header. Only the signed-in user's `session.access_token` goes in `Authorization: Bearer ...` when calling BetweenUs. A publishable key is not a user JWT. No secret/service-role API key or JWT signing secret is needed by this API.

## 2. Check Auth before requesting a code

- Under **Authentication**, enable the **Email** provider and email confirmations. Allow new user signups for the pilot if they are currently disabled. Keep accounts verified: BetweenUs rejects identities without `email_confirmed_at`.
- Under **Authentication → Email Templates → Magic Link**, include the code variable, for example `<p>Your BetweenUs sign-in code: {{ .Token }}</p>`. Supabase's passwordless email guide uses this template for email OTP. The client sends `signInWithOtp` and verifies the typed code using `verifyOtp({ email, token, type: 'email' })`. This flow does not require clicking a magic link or configuring a deep link. Check the actual signup email template too if your project uses a separate confirmation message for newly created users.
- Configure **Authentication → URL Configuration** with the intended web origin/site URL and exact allowed redirect URLs before adding browser-link or social login. Numeric code entry is the current client flow; Google/Apple remain future setup.
- Under **Authentication → Signing Keys**, ensure the **current signing key** is asymmetric **ES256** (recommended) or **RS256**. This API deliberately rejects legacy **HS256** user tokens. If your project still uses the legacy secret, follow Supabase's migration flow: create an asymmetric standby key, rotate it to current, then sign out and sign in again to obtain a newly signed session. Do not revoke older keys prematurely in a project with active users; follow the documented rotation/cache guidance.

Supabase's built-in SMTP is for limited testing: official documentation currently restricts recipients to project organization team members and states a limit of two messages per hour, subject to change. An arbitrary friend's address will fail until you configure **custom SMTP** under Authentication settings. Use an owner-controlled sender/provider and verified sender domain, and keep SMTP credentials in Supabase's private settings. Check current Auth rate limits and your email provider's delivery limits. Do not add real pilot users as organization administrators just to bypass email delivery restrictions.

## 3. Save the database connection privately and migrate

Use **Connect → connection string**. For this persistent Node API, choose **Direct connection** if your machine/host supports the project's network (typically IPv6), otherwise **Session pooler** for IPv4 compatibility. Prefer these over the transaction pooler for straightforward setup. Copy the trusted owner/server connection string privately, replace `[YOUR-PASSWORD]` locally with your database password, and URL-encode special password characters. The password is not the publishable key. Use the project's recommended TLS/certificate configuration; do not disable certificate verification.

In the API repository:

```sh
cp .env.example .env
```

Edit `.env` in your local editor (it is Git-ignored):

```dotenv
DEMO_MODE=false
NODE_ENV=development
HOST=127.0.0.1
PORT=3001
CORS_ORIGINS=http://localhost:8081,http://localhost:5173
SUPABASE_URL=https://YOUR_PROJECT.supabase.co
SUPABASE_ANON_KEY=sb_publishable_YOUR_PUBLIC_KEY
DATABASE_URL=YOUR_PRIVATE_POSTGRES_CONNECTION_STRING
```

Use your actual Expo web origin in `CORS_ORIGINS`. For a device/LAN connection set `HOST=0.0.0.0` only with real authentication enabled and appropriate local network controls. Production requires HTTPS ingress, server secrets and `NODE_ENV=production`; demo mode remains forbidden there.

Follow [Relational ledger cutover](#relational-ledger-cutover) before upgrading an existing database. Use the migration runner to record migration filenames and prevent accidental double application. The example uses a separate private, untracked `.env.migration` file with the database owner's connection for the migration command only.

```sh
npm ci
npm run build
node --env-file=.env.migration --import tsx src/migrate.ts
node --env-file=.env dist/server.js
```

The API does **not** load `.env` automatically. Node's `--env-file` option above loads it explicitly; existing shell variables take precedence, so clear any stale `DEMO_MODE=true` or other previously exported settings first. `npm run dev:demo` intentionally forces fake local identities and memory storage; use the real-mode command above when connecting Supabase.

The trusted database owner applies migrations and the API enforces row authorization. Migration SQL enables RLS and revokes browser-role access; do not grant direct client access to debts. Run migrations against the intended project, once per release, and preserve backups before future changes.

If migrations were applied manually, reconcile the existing schema with `schema_migrations` before running the migration command. The first migration alone cannot support the current API.

## 4. Verify with your own accounts

`GET /health` should report `mode: "production"` and `storage: "postgres"` whenever demo is disabled, including a local real-auth run. This is a mode label, not proof of deployment; health checks process liveness only. Then use the frontend OTP flow with an allowed test recipient, verify sign-in, create a request to a second verified account, switch accounts, accept/dispute, and verify accepted balances. Confirm the record survives an API restart. No OTP has been requested or email sent by this setup guide.

A 401 can mean an unverified email, expired session, wrong project URL/key, an HS256 session, or Supabase connectivity failure. Check project settings and sign in again after changing signing keys. Keep access tokens and full database connection errors out of shared screenshots/logs.

## Official references

Verified against the following Supabase documentation during setup preparation:

- [API keys and publishable keys](https://supabase.com/docs/guides/api/api-keys)
- [Email passwordless login and OTP templates](https://supabase.com/docs/guides/auth/auth-email-passwordless)
- [Custom SMTP and built-in delivery restrictions](https://supabase.com/docs/guides/auth/auth-smtp)
- [JWT signing keys and rotation](https://supabase.com/docs/guides/auth/signing-keys)
- [Connecting to PostgreSQL](https://supabase.com/docs/guides/database/connecting-to-postgres)

## Relational ledger cutover

[Migration 007](../migrations/007_relational_ledgers.sql) requires PostgreSQL 15 or later for security-invoker views. The mobile routes, v5 response, revision checks and MCP authorization remain unchanged. Existing shared records stay separate. No retired device records are imported.

1. Back up the database and verify the migration history through 006. Rehearse the upgrade on an isolated restore. Use the database owner for migrations. Keep the server on a separate restricted login. Check for an exported `DATABASE_URL` before using an environment file, since shell values take precedence.
2. Drain all API and MCP instances and pause writes. Run the migration command above. The transaction locks `private_ledgers` and `currency_settings`, backfills owner-scoped rows, and compares every reconstructed ledger and rate list to its original. A mismatch aborts the transaction. Only a successful comparison allows removal of the old document columns. Plan downtime for the full backfill and validation.
3. Check permissions. The existing API role still needs its grants and RLS policies on the pre-007 tables, including SELECT, INSERT and UPDATE on `private_ledgers` and `currency_settings`. If `betweenus_api` exists at migration time, 007 adds restricted role policies and grants for the new tables, schema usage and view reads. For a later or differently named login, have the database owner apply equivalent grants and role-specific policies from the final migration block. Do not give browser roles access to these tables or expose `betweenus_private` through the Data API.
4. Start only API instances built for 007. Check authenticated ledger and settings reads with a test account, then save and reload a test payment and rate. Verify a second account cannot read those records. Resume traffic after verification.

If the migration fails, verify rollback before resuming the previous API. After commit the old API will fail on the removed columns. Roll forward with compatible code. A full restore of the pre-upgrade backup is only appropriate before any new writes or after a separately verified reconciliation. Never downgrade the schema automatically.

The storage layout keeps `private_ledgers` for revisions, `currency_settings` for main currency and `account_preferences` for appearance. `private_people`, `private_spaces`, `private_space_members`, `private_debts` and `private_debt_payments` hold direct records. `private_events`, `private_event_participants` and `private_event_payments` preserve event costs, ordered splits, names at the time of the expense, repayments and reversals. Saved quotes use `private_exchange_rates`. Always scope joins by owner and record identifier. Participant names remain historical when a saved person is edited or removed.
