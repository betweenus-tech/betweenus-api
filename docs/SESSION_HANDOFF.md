# BetweenUs API session handoff

> Historical snapshot from 10 December 2026. Start with the [current guide](README.md). The mobile app now requires verified sign-in, the API uses the relational ledger through migration 007 and the OAuth rollout targets Cloud Run. The demo below is API-only.

## Resume on your Mac

1. Open the existing `betweenus-api` checkout in Codex. Run `git status --short --branch` and `git log -1 --oneline` to identify the branch, revision and local changes. In a clean checkout on `main`, use `git pull --ff-only origin main` to get the published handoff. If you have edits or a different branch, preserve them and inspect incoming changes before integrating. Keep ignored environment files and private credentials local, including when working from another checkout.
2. Read [AGENTS.md](../AGENTS.md), the active GitHub issue and the [contributor guide](CONTRIBUTING.md). Root `AGENTS.md` is Codex's repository instructions file, analogous to Claude Code's `CLAUDE.md`. Reusable Codex playbooks live at `.agents/skills/<name>/SKILL.md`. Use the [review-pr skill](../.agents/skills/review-pr/SKILL.md) in local mode, or open that file directly when discovery is unavailable.
3. Sol implements against the issue acceptance criteria, and Astra independently reviews the exact local diff/revision. Work from the actual local checkout and verify the roles are available in this session. Report an unavailable Sol or reviewer explicitly. Preserve the owner's edits and running workspace. Use an isolated worktree if needed and explicitly start the server from the checkout being tested.
4. Keep development, local verification and review on the Mac by default. The handoff publication was authorized for this task. Future GitHub pushes, PRs, published reviews, merges and deployments each need current authorization.

## Run and verify

Use Node 24. The local demo uses ephemeral data on loopback, needs no database credentials and pairs with the mobile app's documented demo configuration.

```sh
npm ci
npm run dev:demo
```

Use `npm run build` and relevant tests for code changes. Follow the [contributor guide](CONTRIBUTING.md#verification-commands) for embedded and isolated network PostgreSQL checks. Use the [Supabase connection guide](CONNECT_SUPABASE.md) for private environment setup. Keep tests on disposable data and apply migrations only to the intended local/test database during local verification. For Expo and iOS setup, see the [mobile session handoff](https://github.com/betweenus-tech/betweenus-mobile/blob/main/docs/SESSION_HANDOFF.md).

## State at handoff

- Verified API `main` baseline `ef27d039a14d474b8027cf308d2dddf6d8e828d8` includes [owner currency settings and currency-specific vaults](https://github.com/betweenus-tech/betweenus-api/pull/21) for the mobile pilot. The Fastify/TypeScript monolith uses Supabase Auth and PostgreSQL for durable storage. Device-only records stay in the mobile app.
- Migration [005_currencies.sql](../migrations/005_currencies.sql) is required before releasing the API changes for the new currency client. Check the [currency contract and rollout instructions](../README.md#account-currency-settings-and-vaults) before any authorized release.
- Deployment to EC2 is [manual](DEPLOY_EC2.md). GitHub history verifies source changes. The running revision, applied production migrations, and live Supabase/TLS connectivity were not verified for this handoff.
