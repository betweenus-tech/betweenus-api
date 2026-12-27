# Read-only MCP rollout

Use the [issue map](README.md#balance-access-and-distribution) for prerequisites and [current MCP contract](mcp.md) for the single-client implementation. This is a plan and acceptance checklist. No second-client settings, preflight executable, deployed hook, or verified provider connection are implied.

## Follow one request

1. A chat host discovers the resource and Supabase issuer using the challenge below. The person signs into BetweenUs on the web, checks the provider, account and read-only disclosure, then approves or denies. The callback goes to that provider. Supabase handles the authorization code exchange.
2. The client presents its delegated token to `/mcp`. [MCP verification](../src/mcp.ts) checks the signature against issuer keys, ES256 or RS256, issuer, exact single resource audience, expiration, UUID subject, email, registered client and `mcp_access=balances:read`. It rejects explicitly anonymous tokens. Account eligibility is checked at issuance by the [hook template](../deploy/mcp-access-token-hook.sql). This request path does not re-query Supabase user status on every call.
3. The server returns only the owner's currency buckets. A [mobile REST session](../src/auth.ts) uses the exact `authenticated` audience and rejects delegated client or MCP claims. Neither kind of token can stand in for the other. An email address alone confers no permission.

## API #33 and #34 · Configure each provider independently

| Boundary                    | Current code                                                                                                                                                                | Planned checks                                                                                                                                                                                                                                                                                              |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Startup](../src/server.ts) | In real mode, omit both `MCP_RESOURCE_URL` and `MCP_CLIENT_ID` to disable MCP. Otherwise require canonical `https://<API-host>/mcp` and one UUID. Demo never registers MCP. | #33 AC1. Preserve disabled and single-client setups. Accept ChatGPT alone, Claude alone, or both. Reject partial, duplicate, malformed or ambiguous identities at startup. The new config names are undecided.                                                                                              |
| Web consent                 | Current public inputs are `EXPO_PUBLIC_MCP_CLIENT_ID` and `EXPO_PUBLIC_MCP_REDIRECT_URI` alongside the [account inputs](CONNECT_SUPABASE.md).                               | Mobile #108 and #109. Match each ID to its own HTTPS callback on approval, denial and prior grant redirects. Validate request ID, subject and scopes. Reject swapped callbacks and incomplete pairs. Never embed a secret.                                                                                  |
| API requests                | One resource and one allowed UUID.                                                                                                                                          | #33 AC2–3. Test both clients, unknown or removed IDs, wrong audience or issuer, missing permission, bad subject, expired tokens and both cross-token attempts. Removing one provider must preserve the other. Preserve read-only access.                                                                    |
| Supabase Auth               | The existing SQL template contains a single placeholder client and resource.                                                                                                | #34 AC1–2. In isolated PostgreSQL substitute only enabled IDs and the same resource. On grant and refresh verify consistent client claims, subject, confirmed email, account status and scopes. Reject banned, deleted, unverified or unknown subjects and extra scopes. Leave ordinary sessions unchanged. |
| Hook installation           | The SQL template is separate from application migrations.                                                                                                                   | #34 AC3. Keep invocation restricted to the Auth service and deny browser roles. Review existing hook behavior, compose with it, and verify first-party sign-in still works. Any production installation needs separate owner approval and human review.                                                     |

For #34 compare the full issued and refreshed claim set to [the allowlist](mcp.md#consent-and-token-contents), including an empty phone field. Seed synthetic profile metadata to prove its absence. Validate that the issuer provides the expected client and scope on both exchanges. Also check ID token and UserInfo disclosure before connecting a provider. Stop if those surfaces expose unexpected data.

## API #35 · Reproduce the protocol locally

Use [the existing Fastify fixture](../test/mcp.test.ts) with in-memory records and synthetic signing keys. The following is the target test sequence. It requires more coverage than today's tests.

1. **AC1.** Start with the resource URL alone. Without credentials expect 401, a Bearer `WWW-Authenticate` challenge and a pointer to `/.well-known/oauth-protected-resource/mcp`. Verify resource equality, issuer `<Supabase URL>/auth/v1`, header bearer method and scopes `openid` and `email`. An untrusted browser Origin receives 403. A valid server request without Origin must work.
2. **AC2.** Send each line below as a separate JSON POST to `/mcp` with the authorized fixture. Expect the negotiated version, 202 for the notification, a read-only tool list and a result with ID `balances`. Check that the tool metadata accurately indicates its OAuth requirements. The current server provides JSON responses without streaming or a session ID.
3. **AC3.** Test numeric and string IDs. An unsupported version header returns 400. An unknown version in the initialize body currently negotiates the server preference. A malformed envelope gives `-32600`, an unknown method `-32601` and unexpected tool arguments `-32602`. Fail one store read and verify a correlated `-32603` with no partial data. Retry, verify `Cache-Control: no-store`, and check two owners including an empty account. A balance grant cannot discover or invoke a write tool.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"fixture","version":"1"},"capabilities":{}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":"balances","method":"tools/call","params":{"name":"get_balances","arguments":{}}}
```

From the API checkout with Node 24 and dependencies installed, run the focused checks below. Use a disposable database for the [full integration suite](CONTRIBUTING.md#verification-commands). The local demo server has no MCP route.

```sh
node --import tsx --test --test-isolation=none test/mcp.test.ts test/auth.test.ts
npm run build
```

## API #36 · Preflight specification

**AC1.** Choose the reviewed release and provide the expected API, consent and issuer origins separately. Use the [provider-specific callback sources](CONNECTOR_PILOTS.md) and [Supabase OAuth guide](https://supabase.com/docs/guides/auth/oauth-server/mcp-authentication). Plan exact `CORS_ORIGINS` entries for permitted browser origins. Account for existing web clients. Keep the issuer, API resource, public client IDs, callback mapping and publishable key separate from database credentials, OAuth secrets and session material. Only public inputs belong in Expo. Never print the environment.

**AC2.** The read-only checker still needs implementation. Test each row against success and failure fixtures. Require explicit approved HTTPS targets outside isolated loopback fixtures. Supply no cookies or authorization headers. Reject unexpected destinations and redirects. Compare discovered URLs to pinned targets before any further request. Bound timeouts and response sizes. Return failure for unexpected results with redacted stage and reason.

| Stage    | Expected observation                                                                                                                                                                                               | Stop or investigate                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| API      | `GET /health` returns `ok` status, production mode and postgres storage                                                                                                                                            | Demo mode or route failure. A pass proves liveness only.                                                                             |
| Consent  | Direct `/oauth/consent` and hard refresh with synthetic invalid ID load correct assets and a safe error. Check CSP `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, disabled caching and query redaction. | Missing route, logged queries, cached sensitive page or unexpected client redirect. Check host, proxy and analytics logs separately. |
| Resource | Check the unauthenticated challenge and metadata from #35                                                                                                                                                          | Missing routes may indicate disabled MCP or a proxy rewrite. Report the stage as disabled or unresolved until verified.              |
| Issuer   | Verify discovery for the pinned Supabase issuer, trusted authorization and token endpoints, matching issuer, allowed scopes and S256 PKCE                                                                          | Stop on mismatches or unsupported grant flow. Never follow advertised URLs blindly.                                                  |

**AC3.** Use a separate, authorized synthetic account test for private operations. Deny first, then allow. Inspect initial and refreshed claims locally, attempt token crossover, revoke and measure remaining access, repeat mobile OTP login, and verify independent clients. Keep only redacted pass/fail evidence.

## Owner sequence and rollback

No live step below belongs in CI. Record the previous revision, routing, Auth configuration and secret references privately before touching any service.

1. **API #45 AC1–3.** Confirm each private pilot supports the exact callback and reviewed flow. Inspect existing registrations, then reuse or create distinct clients with S256, exact HTTPS callbacks and minimal scopes. Keep dynamic registration disabled. Put any confidential credential only in the authorized client configuration or secret store. Verify each pair and reject swapped pairs. Hand off only the public mapping. Do not change the consent URL or hook yet. Track unsupported providers separately.
2. **Mobile #112 AC1–3.** After host ownership, cost and fallback checks, publish the reviewed web export. Check direct visits, asset paths, invalid IDs, headers, logging and a real phone. Set the approved Supabase site URL and authorization UI path `/oauth/consent`. Keep the former settings and asset release available.
3. **API #46 AC1–2.** Confirm the prior Auth hook is backed up and the reviewed replacement is compatible with ordinary OTP. Install the reviewed read-only hook with matching IDs and resource. Roll out the matching Cloud Run revision while preserving service identity, scaling bounds, runtime secrets, HTTPS routing and existing browser origins. Do not mix in draft access.
4. **API #46 AC3.** Repeat preflight, the synthetic checks above and mobile login. Record the public resource, revision and rollback point. Run [the private pilots](CONNECTOR_PILOTS.md) separately after passing.

**On failure**, stop the rollout. Revert the affected client configuration in both API and hook, revoke its grant, and recheck the other provider. For a systemic failure disable the MCP registrations and resource together or restore the previous schema-compatible API revision. Restore the previous reviewed Auth hook and consent settings, then the known-good web release as necessary. Keep first-party Auth available. Recheck OTP, REST access and the expected disabled or restricted MCP behavior. Existing access tokens may work until expiry where a client remains allowed. Never roll back application tables as an OAuth recovery step.
