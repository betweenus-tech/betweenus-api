# Propose in chat, approve in BetweenUs

**Planned only.** Today the [MCP server](mcp.md) exposes `get_balances` and no proposal tool. Use this design with the [issue map](README.md#expense-proposals). No tool name, new grant string, route, database table, expiry interval or deployment flag has been chosen here.

## One dinner from question to receipt

A person asks, “I paid AED 120 for dinner with Sam and Lee.” The chat host extracts structured details. The server asks for the missing space, date and split, and clarifies which Sam if needed. The person chooses the existing Weekend space, 20 December 2026 and an equal split including themself. The host shows the proposed shares and a review link. Only the signed-in owner can confirm the exact saved version in BetweenUs.

```mermaid
sequenceDiagram
    actor Owner
    participant Chat as ChatGPT or Claude
    participant Consent as BetweenUs consent and Supabase
    participant API as BetweenUs API
    participant DB as PostgreSQL
    participant Phone as BetweenUs phone review
    Owner->>Consent: Opt in to draft access for this client
    Consent-->>Chat: Delegated grant after code exchange
    Owner->>Chat: Describe a shared expense
    Chat->>API: Structured proposal with delegated token
    API->>DB: Resolve against owner's records
    alt Missing or ambiguous details
        API-->>Chat: Minimal clarification, no draft
    else Complete and authorized
        API->>DB: Save expiring draft only
        API-->>Chat: Preview and opaque HTTPS review link
        Chat-->>Owner: Awaiting approval
        Owner->>Phone: Open link and sign in
        Phone->>API: Read as first-party owner
        API-->>Phone: Show stored version and shares
        alt Cancel
            Owner->>Phone: Cancel
            Phone->>API: Invalidate draft
            API->>DB: Record cancellation
        else Approve
            Owner->>Phone: Approve this version
            Phone->>API: Confirm with first-party session
            API->>DB: Revalidate, commit expense and receipt atomically
            API-->>Phone: Return durable receipt after commit
        end
    end
```

The OAuth decision permits proposing a split. An expense needs a separate decision. A chat reply, link preview, GET request or possession of an identifier can never authorize a save.

## API #40 and #39 · Resolve, then calculate

**#40 AC1–3.** Scope all lookups to the authenticated owner's ledger, including `self`. Target an active Shared Expenses space. New spaces of this kind use `kind: "temporary"` with `trip: true`. Check the current roster and participant rules. The ledger resolves participants from saved People and self. A roster is not a permission grant. Document any stricter selection policy before implementing it.

- With “Sam paid for the car repair” ask for missing amount, currency, date, participants and split. With two matches, return only the minimum choices needed. If they cannot be distinguished safely, ask the owner to resolve the ambiguity in BetweenUs.
- Test duplicate names, casing, no matches, incomplete amounts, invalid IDs, unsupported currency, ambiguous dates, closed spaces and a second owner. Never guess a field or create a person. Treat names as data. Exclude unrelated people, phone numbers, emails, conversation text and history. The resolver itself performs no writes or external model calls.

**#39 AC1–3.** For resolved inputs compare a pure preview against the existing [event validator](../src/events.ts), [ledger command](../src/ledger.ts) and [percentage allocation](../src/percentages.ts) on a cloned fixture. Validate a real `YYYY-MM-DD` date, matching supported currency, 1–100 distinct participants and a positive total of at most 1,000,000,000 minor units. A payer other than self must be selected. Reject missing participants, repeated IDs, archived or ended spaces and debt spaces. Preserve the original snapshot and its revision.

| Fixture in participant order (self, Sam, Lee) | Allocations in minor units | Owner's balance change after approval                                            |
| --------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------- |
| Dinner AED 120, self paid, equal              | 4000, 4000, 4000           | AED 80 receivable. Sam and Lee each owe AED 40.                                  |
| Same dinner, Sam paid                         | 4000, 4000, 4000           | AED 40 payable to Sam. Lee's debt is excluded.                                   |
| Self paid 100 minor units, equal              | 34, 33, 33                 | 66 receivable. Earlier participants receive remainder units first.               |
| Self paid 12000, exact shares                 | 6000, 4000, 2000           | 6000 receivable. Cover each ID exactly once and reject mismatched sums.          |
| Self paid 101, percentages 50%, 25%, 25%      | 51, 25, 25                 | 50 receivable. Largest fractional remainder wins, ties follow participant order. |

Percentage input is supported for trip spaces through manual allocations checked against 10,000 basis points. Display the title, space, calendar date, payer, currency, total, ordered participants, allocations and who owes whom. Existing `addEvent` uses the event's `clientRequestId` as the cost ID. Never count a payer's own share as a receivable.

## API #41 and mobile #110 · Consent boundary

1. **AC1.** Agree on a verifiable permission bound to the client, owner and resource across issuance and refresh. Validate issuer support before choosing it. Neither `email`, `openid` nor `balances:read` grants draft access.
2. **AC2.** Require explicit additional consent. Disclose the provider, account, limited name resolution, saved draft and where approval happens. Preserve current balance-only behavior. Denial, account changes and refreshing a legacy grant must never add draft access.
3. **AC3.** Keep proposal access disabled by default. Test both registered clients, an unknown client, an expired or revoked grant, refreshed tokens and delegated attempts against REST. Define effective revocation timing and test outstanding drafts. If the issuer cannot express and maintain the agreed permission, keep access disabled and record the blocker.

## API #42 and #43 · Store and deliver a draft

| Criterion | Required behavior and failure check                                                                                                                                                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #42 AC1   | Use a versioned migration and owner-scoped, immutable snapshot with originating client, opaque ID, request identity, ledger revision, version and expiry. Define expiry, cleanup, retention and schema compatibility. Exclude transcripts and credentials. |
| #42 AC2   | Concurrent retries with the same key and same input resolve to the original proposal. Reject key reuse with changed fields. A replacement invalidates its predecessor. Resolve all fields before storage.                                                  |
| #42 AC3   | Only a first-party owner can read or cancel by ID. Test anonymous or wrong-owner access, expiry, cancellation, cleanup and rollback. No draft enters the ledger, its revision, Home totals or balance queries.                                             |
| #43 AC1   | Publish a bounded schema only to authorized clients. Recheck permission on direct calls. Annotate temporary persistence accurately. Verify the existing balance tool still works and balance-only calls cannot create drafts.                              |
| #43 AC2   | Return clarification or a canonical preview marked “Awaiting approval”. Use a trusted HTTPS link containing only an opaque identifier. Exclude tokens and financial or personal details.                                                                   |
| #43 AC3   | Reject approval flags, preserve JSON-RPC IDs, handle expired grants safely and prove retries create one draft. No posting, payment, messages or contact creation.                                                                                          |

## API #44 and mobile #111 · Commit or cancel

1. **AC1.** On the mobile web review page restore or obtain a first-party session and fetch the stored version. Recheck owner, identity, expiry, status and the current ledger revision. Reject delegated tokens, altered fields and superseded drafts. Stale roster, currency, archive or other ledger changes require a fresh review.
2. **AC2.** Accept explicit confirmation of the exact version. Serialize competing approvals and cancellation. The existing [ledger store](../src/ledger-store.ts) commits ledger rows and revision together. Extend that transaction boundary to include the proposal state and stable result ID. A separate follow-up write would leave a duplicate risk after a crash.
3. **AC3.** Return a receipt referencing the committed expense only after durable success. On a lost response, repeat confirmation of that same committed proposal as the same owner returns the original receipt. On failure, roll back all writes. Test double taps, concurrent approvals, approval vs cancellation, stale revision and injected database failure using disposable PostgreSQL fixtures.

For corrections, request a replacement in chat. Cancelled, expired, denied or replaced drafts cannot be posted. The review page must remain usable after sign-in return and on a phone without an installed app.

## Owner #51 · Staged acceptance

Run only with authorization and isolated records, first in ChatGPT and then Claude.

1. **AC1.** Verify migration and release versions, review origin, expiry policy and extra consent. Test that old balance connections remain read-only.
2. **AC2.** Start with two Sams, clarify one, then use the dinner example. Compare balances before and after draft creation and cancellation. Both must be unchanged. Open a replacement on the phone and approve once.
3. **AC3.** Inspect the space, receipt and next authorized balance read. Expect one new cost, three AED 40 shares and AED 80 more receivable in `personal`. Repeat confirmation. Test a stale preview, another owner and a revoked connection. Record redacted results per client using the [pilot evidence template](CONNECTOR_PILOTS.md#evidence-template). Recheck directory requirements before expanding access.

On authorization or accounting failure disable proposal access, preserve receipts and investigate in isolation. Keep read-only connections restricted. Do not undo posted costs or downgrade tables as a rollout shortcut.
