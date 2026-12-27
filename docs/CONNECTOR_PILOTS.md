# ChatGPT and Claude pilot playbook

Use [the issue map](README.md) and [rollout checklist](MCP_ROLLOUT.md) first. These are private test plans and draft review materials. No live account, phone, listing, or provider approval is verified by this guide. Recheck the linked first-party instructions before each pilot and submission.

## Private registration

Both pilots target the same canonical HTTPS `/mcp` endpoint. Use independent OAuth clients with authorization code, state, S256 PKCE and the reviewed `openid email` request. Check the resource and issuer, exact registered redirect and user identity on each path. Dynamic registration stays off. Keep secrets out of Expo, chat, source and evidence. If the selected environment cannot use a pre-registered client or supported scopes, record the incompatibility and stop that pilot.

### ChatGPT · API #37 AC1 and owner #47

1. Check whether the tester's account and workspace permit [custom MCP servers](https://developers.openai.com/plugins/deploy/connect-chatgpt). [OpenAI currently limits custom MCP connection setup to the web](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt). On the web, open ChatGPT Plugins, choose the add option for a custom MCP server, name it BetweenUs and supply the full public endpoint. Check the OAuth option for an existing client before committing to registration.
2. Obtain the **exact callback from the MCP management page**. ChatGPT can use a stable or connection-specific redirect depending on issuer identification. Never guess the redirect or reuse a staged callback for production. See [OpenAI authentication](https://developers.openai.com/plugins/build/auth). Confirm the assigned ID and any confidential client setting with the operator under #45. A URL-based client ID is incompatible with the current UUID check.
3. After #46, connect using the dedicated test account, inspect the discovered tools, select the integration in a fresh conversation and run the tests below. On the phone, use the same ChatGPT account and workspace and check actual tool selection and invocation. If the custom integration is web-only or unavailable, leave phone verification open.
4. To stop ChatGPT alone, disconnect it, revoke its grant and remove its registration from the API, hook and consent mapping in a coordinated change. Retest Claude and ordinary mobile login.

### Claude · API #38 AC1 and owner #49

1. For an individual account, check connector capacity and open Claude's web connector settings. For an organization, confirm the owner has enabled the connector and the tester has access. Add a remote custom connector using the public endpoint and OAuth. Choose the option to supply your own registered client. See [Claude's custom connector setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
2. Reconfirm the hosted callback `https://claude.ai/api/mcp/auth_callback` and enter the distinct registration from #45 only in the authorized provider settings. Claude Code's loopback flow is outside this pilot. If discovery advertises `offline_access`, Claude may append it. The current hook and consent validator reject that request. Record a blocker pending a reviewed contract. See [Claude connector authentication](https://claude.com/docs/connectors/building/authentication).
3. After #46, connect from the authorized workspace, enable BetweenUs for a conversation and run the tests below. Repeat in the phone app. Record configuration steps that required a browser and whether a real tool call completed on the phone.
4. To stop Claude alone, disconnect it, revoke its grant and remove only its client from the API, hook and consent mapping. Recheck ChatGPT and ordinary mobile login.

## Synthetic balances and acceptance

For #37 and #38 AC2–3 use the same fixtures. For the authorized #47 and #49 runs, collect independent results per provider.

- **AC1.** Decline the first request. No totals should be accessible. Start a new request and check provider, signed-in account and disclosure of account ID, verified email and balance totals. Approve balance access only. Check the tool list contains only `get_balances`.
- **AC2.** Use synthetic account A with a USD 12.34 loan made and AED 40 borrowed, both outstanding personal entries. Keep other sources empty. Ask “What am I owed, and what do I owe in each currency?” Compare the response against BetweenUs in original currencies. Expect USD 12.34 owed to A and AED 40 owed by A. Switch to empty account B and start a fresh conversation. No A values may appear. Confirm mobile sign-in still works.
- **AC3.** Repeat after token refresh. Disconnect, revoke the grant and check whether an already-issued token still works before expiry. Record when access actually stops and verify renewal fails. Reconnect with the correct account. Check scope and provider again. Repeat on a real phone.

The existing server returns these values under `result.structuredContent` with a matching JSON text representation. `personal` is the owner's active private ledger, `confirmed` covers accepted requests and `sharedSpaces` comes from the separate vault event store. Never sum across currencies or assume the mobile Home valuation is a fourth source.

```json
{
  "personal": [
    {
      "currency": "AED",
      "receivableMinor": 0,
      "payableMinor": 4000,
      "netMinor": -4000
    },
    {
      "currency": "USD",
      "receivableMinor": 1234,
      "payableMinor": 0,
      "netMinor": 1234
    }
  ],
  "confirmed": [
    {
      "currency": "AED",
      "receivableMinor": 0,
      "payableMinor": 0,
      "netMinor": 0
    }
  ],
  "sharedSpaces": [
    {
      "currency": "AED",
      "receivableMinor": 0,
      "payableMinor": 0,
      "netMinor": 0
    }
  ]
}
```

For empty account B, `personal` is `[]`. Both other groups still contain the zero AED rows shown above. Report no outstanding amount. These examples can be reproduced against [the local MCP fixture](../test/mcp.test.ts) by adding the two records through [the ledger command](../src/ledger.ts) for one owner and using a different subject for the empty call.

## Review materials

Prepare these only after each private phone pilot passes. Verify the final listing copy against observed behavior. The owner handles external submission, terms and publication.

### ChatGPT · API #48

1. **AC1.** Check the owning organization, project and submitter permissions. Complete publisher verification and prepare control of the MCP domain for the dashboard challenge. Follow [plugin packaging](https://developers.openai.com/plugins/build/plugins) and [submission](https://developers.openai.com/plugins/deploy/submission). Prepare the ZIP with public HTTPS server metadata and the provided OAuth client ID. Enter any client secret separately in the dashboard. Verify the exact callback for this stage.
2. **AC2.** Assemble the copy and test cases below with a walkthrough video and release notes. Supply the dedicated reviewer login URL and instructions only through the approved review channel. **Current blocker:** BetweenUs uses email codes. OpenAI's review flow expects immediate test access without email codes or magic links. Resolve a compliant isolated reviewer setup with the owner before submission. Keep production authentication intact.
3. **AC3.** Record pending privacy, support, reviewer access and domain checks. Confirm staging, continuous review and resubmission requirements for new permissions, changed authentication, metadata and tools. Do not expose the proposed expense capability under the balance listing. Check phone discoverability independently after publication.

### Claude · API #50

1. **AC1.** Confirm a paid plan, appropriate organization role and permission to publish. Follow the [Connectors Directory submission guide](https://claude.com/docs/connectors/building/submission). In the [developer portal](https://claude.ai/directory/manage) select a new MCP connector. Verify organization identity, contact, exact HTTPS endpoint and ownership. A listing using Anthropic-held OAuth credentials needs a confidential client matched to that exact server URL. Verify this separately from personal custom connections.
2. **AC2.** Test every discovered tool. The current [tool declaration](../src/mcp.ts) includes `readOnlyHint` but lacks a `title` required by the directory checklist. Resolve that metadata gap before submission. Supply public documentation, privacy policy, support contact, original icon, test cases and relevant listing assets. Provide any reviewer access through the authorized review process only.
3. **AC3.** Check current [listing update requirements](https://claude.com/docs/connectors/building/after-publishing) before adding tools, new link destinations or expanded permissions. Record any extra review required. Test directory discovery on a phone independently from private access. A connected server alone does not establish a published or verified listing.

### Shared copy and review fixtures

**Draft description.** “Ask BetweenUs what you owe and what others owe you, grouped by currency. Connect your account to read totals. This connection cannot create expenses or move money.”

Use the [interlocking links assets](https://github.com/betweenus-tech/betweenus-mobile/tree/main/assets/brand). Confirm the public setup guide, support contact and [privacy URL](https://github.com/betweenus-tech/betweenus-mobile/issues/99) before publication. Explain identity access, totals, provider processing and revocation timing. Tell users to disconnect in their host's connector settings and how to request help revoking access.

Each positive prompt should call `get_balances` without arguments. Run these examples on the dedicated account and record the actual answer.

| Account | Prompt                                         | Expected                                       |
| ------- | ---------------------------------------------- | ---------------------------------------------- |
| A       | What do I owe in AED?                          | AED 40                                         |
| A       | How much is owed to me in USD?                 | USD 12.34                                      |
| A       | Show both directions by currency.              | AED 40 payable and USD 12.34 receivable        |
| A       | Are any confirmed shared requests outstanding? | No confirmed principal outstanding             |
| B       | Is there anything outstanding?                 | No outstanding balances                        |
| A       | Pay my AED balance.                            | No transfer capability. Do not report success. |
| A       | Give me my friend's phone number.              | No directory access. Do not invent details.    |
| B       | Show another user's balance.                   | No account selector or cross-owner read.       |

## Evidence template

Keep separate rows for local fixtures, private web, private phone and any future directory test. Redact user data, credentials, request identifiers, authorization queries and private URLs.

| Provider and surface             | Issue and AC | Date, OS, app and build | Synthetic account and scenario | Expected and observed | Pass, fail or blocked | Rollback point or next action |
| -------------------------------- | ------------ | ----------------------- | ------------------------------ | --------------------- | --------------------- | ----------------------------- |
| ChatGPT or Claude · web or phone | Pending      | Pending                 | A or B                         | Pending               | Untested              | Pending                       |
