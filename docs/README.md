# BetweenUs API and mobile guide

Start here to trace a feature from the phone to the database, choose an issue, or prepare an integration test. This guide describes API `b6a1bd9` and mobile `e45ef27`. The issue map is a planning snapshot from 27 December 2026. Check the linked issues for current status and acceptance criteria. None of the planned steps below establish live availability.

In a local sibling checkout, open `../betweenus-mobile/docs/README.md` from the API repository root. Cross-repository GitHub links to new guides will resolve after publication.

## What exists

- **Account access.** The [mobile app](https://github.com/betweenus-tech/betweenus-mobile/blob/main/README.md) obtains or restores a Supabase email-code session. Native secure storage keeps the sign-in session. The API verifies the bearer token and current confirmed identity via [REST auth](../src/auth.ts). Local API demo tokens have no access to this flow.
- **Personal records.** [Fastify routes](../src/app.ts) load the owner's ledger and accept revision-checked commands. The [ledger store](../src/ledger-store.ts) applies a command to a snapshot, then commits the revision and [relational rows](../src/ledger-sql.ts) together. A stale revision gives HTTP 409. Reload and reconcile before resubmitting. Currency rates and appearance use separate owner settings. Read [setup and migration 007](CONNECT_SUPABASE.md) before upgrading.
- **Separate records.** Shared debt requests require a verified borrower response. Only accepted principal counts. The separate [directory and vaults](PEOPLE_VAULTS.md) and [vault events](ACCOUNT_EVENTS.md) use their own routes. Saving a contact or naming someone in a split grants no access. See [REST contracts and limits](../README.md#api-contract).
- **Delegation.** A separately authorized client can request per-currency totals from the optional [single-client MCP endpoint](mcp.md). There is no chat write path. Multi-client delegation, public listings, expense proposals and account deletion are planned.
- **Operations.** See [local checks](CONTRIBUTING.md), [publishing workflow](SESSION_BRIDGE.md) and [mobile guide](https://github.com/betweenus-tech/betweenus-mobile/blob/main/docs/README.md). [EC2](DEPLOY_EC2.md) is an alternative target. The current OAuth rollout targets the existing Cloud Run API.

## Issue map

A denotes API and M denotes mobile. The last column lists direct prerequisites. **Owner** means a separate, explicitly authorized operation. Keep these six steps out of automatic development. A link to a guide supplies context and does not close its issues.

### Account release requirements

| Issue                                                               | Outcome                                                                        | Input needed                                                                                           |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| [M98](https://github.com/betweenus-tech/betweenus-mobile/issues/98) | Verified account deletion including server cleanup, grant and session handling | Owner decision on shared history, unresolved obligations, retention and timing before destructive work |
| [M99](https://github.com/betweenus-tech/betweenus-mobile/issues/99) | Public privacy link before sign-in and in Settings                             | Owner-approved HTTPS URL and disclosures aligned with M98                                              |

### Balance access and distribution

Read [authorization and rollout](MCP_ROLLOUT.md) alongside the [provider pilots](CONNECTOR_PILOTS.md). Prepare both guides before registration. Run each provider's phone test before preparing its public listing.

| Issue                                                                 | Outcome                                                 | Prerequisites             |
| --------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------- |
| [A33](https://github.com/betweenus-tech/betweenus-api/issues/33)      | Accept independent client registrations                 | None                      |
| [A35](https://github.com/betweenus-tech/betweenus-api/issues/35)      | Test discovery and tool negotiation                     | None                      |
| [M108](https://github.com/betweenus-tech/betweenus-mobile/issues/108) | Bind the consent request to the exact provider callback | None                      |
| [M109](https://github.com/betweenus-tech/betweenus-mobile/issues/109) | Package the consent route for HTTPS                     | None                      |
| [A34](https://github.com/betweenus-tech/betweenus-api/issues/34)      | Restrict token issuance and refresh for each client     | A33                       |
| [A36](https://github.com/betweenus-tech/betweenus-api/issues/36)      | Build a read-only preflight and rollout procedure       | A33, A34, A35, M108, M109 |
| [A37](https://github.com/betweenus-tech/betweenus-api/issues/37)      | Prepare ChatGPT pilot                                   | A36                       |
| [A38](https://github.com/betweenus-tech/betweenus-api/issues/38)      | Prepare Claude pilot                                    | A36                       |
| [A45](https://github.com/betweenus-tech/betweenus-api/issues/45)      | **Owner** · Register or reuse separate clients          | A37, A38                  |
| [M112](https://github.com/betweenus-tech/betweenus-mobile/issues/112) | **Owner** · Publish and verify consent                  | A45, M109, M108           |
| [A46](https://github.com/betweenus-tech/betweenus-api/issues/46)      | **Owner** · Activate read-only OAuth                    | M112, A36                 |
| [A47](https://github.com/betweenus-tech/betweenus-api/issues/47)      | **Owner** · Test ChatGPT on a phone                     | A46, A37                  |
| [A49](https://github.com/betweenus-tech/betweenus-api/issues/49)      | **Owner** · Test Claude on a phone                      | A46, A38                  |
| [A48](https://github.com/betweenus-tech/betweenus-api/issues/48)      | Prepare ChatGPT review materials                        | A47                       |
| [A50](https://github.com/betweenus-tech/betweenus-api/issues/50)      | Prepare Claude review materials                         | A49                       |

### Expense proposals

[Proposal design and verification](EXPENSE_PROPOSALS.md) covers a second workstream. The preview and name resolver can proceed alongside balance work. Draft permission requires a separate decision and consent flow.

| Issue                                                                 | Outcome                                                   | Prerequisites       |
| --------------------------------------------------------------------- | --------------------------------------------------------- | ------------------- |
| [A39](https://github.com/betweenus-tech/betweenus-api/issues/39)      | Preview an exact split                                    | None                |
| [A40](https://github.com/betweenus-tech/betweenus-api/issues/40)      | Resolve names and request missing information             | None                |
| [A41](https://github.com/betweenus-tech/betweenus-api/issues/41)      | Verify an explicit draft permission                       | A33, A34            |
| [M110](https://github.com/betweenus-tech/betweenus-mobile/issues/110) | Explain and confirm the extra permission                  | A41, M108           |
| [A42](https://github.com/betweenus-tech/betweenus-api/issues/42)      | Persist expiring proposals outside the ledger             | A39, A40            |
| [A43](https://github.com/betweenus-tech/betweenus-api/issues/43)      | Expose a permission-checked proposal tool                 | A42, A41, M110, A35 |
| [A44](https://github.com/betweenus-tech/betweenus-api/issues/44)      | Confirm exactly once with the owner's first-party session | A42                 |
| [M111](https://github.com/betweenus-tech/betweenus-mobile/issues/111) | Review, approve or cancel on the phone                    | A44, A43, M109      |
| [A51](https://github.com/betweenus-tech/betweenus-api/issues/51)      | **Owner** · Verify both providers end to end              | M111, A47, A49      |

When a contract changes, update the issue first, then the matching guide and its worked examples. Keep observed results separate from planned checks. Record the revision, criterion, test environment, outcome and any unverified step. Never post tokens, authorization IDs, real balances or personal details.
