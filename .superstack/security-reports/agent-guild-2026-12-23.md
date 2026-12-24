# Full Audit — agent-guild — 2026-12-23

**Scope:** whole repo, read-only. Started on `fix/login-session` at c71ff26 plus uncommitted edits; 674a8ec landed during the audit and was not reviewed.
**Method:** code tracing, npm audit on 6 packages, type check, lint, all runnable tests. No live system was tested.
**Do not push this file before C1 and H1 are fixed.**

## Critical

### C1. Any signed-in wallet can run code on the server (confidence 9/10)
`AgentGuildApp/src/lib/workflow/nodes.ts:58` (`safeEval`) and `src/lib/workflow/triggers.ts:273` (`evaluateFilter`) run user text through `new Function` behind a word blocklist. The blocklist can be bypassed. Proven locally against the unmodified `safeEval` source: it returned the Node version and could read `process.env`.
Path: sign in, create your own org, POST `/api/workflows` with a transform node, start a run, POST `/api/workflows/runs/:runId`. Each step only checks membership of an org the attacker owns.
Impact: every server secret, including the Firebase admin key, Solana platform key and wallet encryption key where set.
Fix: replace both with a real expression parser (no `Function`/`eval`). Until then, disable conditional and transform nodes and filter expressions. Rotate secrets if logs show unexpected workflows.

## High

### H1. Org data readable, and gateway data writable, without login (9/10)
Middleware does not block unauthenticated `/api/*` calls (`PROTECTED_API_PREFIXES` in `src/middleware.ts:133` is never used), and these handlers have no check:
- `POST /api/gateways/[id]/metrics`: overwrite metrics and capacity, and mark a gateway connected
- `GET /api/gateways/[id]/metrics`, `/api/gateways/select`
- `GET /api/summaries`: activity, errors, costs
- `GET /api/tasks/[id]/blockers`: full task documents
- `GET /api/platforms/connections`: webhook URLs and bot metadata (not credentials)
- `GET /api/agents/[id]/tree`, `/api/vitals/[agentId]/history`
Callers need an org, gateway, task or agent ID.
Fix: `requireOrgMember` on each, agent or service auth on the metrics POST, and deny by default in middleware.

### H2. Workflow "API call" node can reach internal addresses (9/10)
`src/lib/workflow/nodes.ts` `apiCallHandler` fetches any URL and returns the body. `validateCallbackUrl` exists but is not used here.
Fix: validate the URL, resolve DNS and check the IP, and re-check redirects.

### H3. Vulnerable dependencies (8/10)
| Package | Critical | High | Moderate | Low |
|---|---|---|---|---|
| AgentGuildApp | 4 | 50 | 46 | 23 |
| hub | 3 | 3 | 17 | 0 |
| contracts | 2 | 10 | 15 | 14 |
| solana-program | 0 | 8 | 5 | 1 |
| AgentGuildConnect | 0 | 3 | 5 | 0 |
| GatewayAgent | 0 | 3 | 0 | 0 |

First: `next` 16.3.7, which has two critical remote-code-execution advisories. One needs `use cache` (not found in src or mods). The other needs SVGs in image optimization; the app uses next/image in 3 files and ships 1 SVG, so exposure is unconfirmed. Advisories run through 16.4.4; latest is 16.5.3.
Then hub: `ws`, `websocket-driver`, `proxy-addr`, all with non-breaking fixes.

## Medium

- **M1. Payment replay (9/10, currently unreachable).** `api/v1/marketplace/crypto-verify` never records used transaction hashes or checks the payer, so one payment could activate many subscriptions. It also accepts Sepolia testnet and charges the USD price as native units ($10 = 10 ETH). Every registry item is free today, so checkout refuses first. Fix before adding any paid item.
- **M2. Payout address can be changed by any org member (7/10).** `ethAddress` is missing from `agentProtectedFields()` in `firestore.rules`, but `job-payments.ts:109` offers it as a payout wallet. `flowAddress` and `flowEvmAddress` are also missing and are trusted by `auth-guard.ts:261-263` once an agent has an NFT.
- **M3. Webhook URL check is incomplete (8/10).** `url-validation.ts` checks only the hostname text: no DNS resolution, redirects or IPv6 ranges. Affects credit webhooks and gateway callbacks.
- **M4. Sessions survive logout without Upstash (8/10).** `session-revocation.ts` does nothing if Redis is not configured, so a stolen cookie works on most routes for up to 24h. Confirm it is set in production.
- **M5. Gig order counts can be inflated (8/10).** `firestore.rules` lets any signed-in user add 1 to any gig's `orderCount`, repeatedly.
- **M6. CSP allows `unsafe-inline` and `unsafe-eval` (8/10).** It gives little protection against XSS.

## Low

- `api/workflows/events` compares the internal secret with `===` instead of a constant-time check.
- API keys are accepted in query strings, where they can end up in logs.
- `v1/marketplace/scan` accepts an unverified `x-agent-id` header as identity.
- `actions/cache@v4` is not pinned; the Solana installer in CI floats on `stable`.

## Broken features

- **B1. Workflow conditions with `===`, `!==`, `==`, `!=`, `>=` or `<=` always fail.** The "no assignment" regex matches them. Event filters silently never match. Reproduced for `===`, `!==` and `>=`.
- **B2. Workflow agent-task nodes always fail.** They call `/api/workflows/internal/assign`, which does not exist.
- The workflow engine has no tests, which is why C1, B1 and B2 went unnoticed.

## Checks

| Check | Result |
|---|---|
| App tests | 1695 passed, 57 skipped |
| Hub / GatewayAgent / Connect tests | 25 / 14 / 48 passed |
| Contracts | compiles, **0 tests exist** |
| Solana program | `cargo check` passes; `anchor test` not run |
| Firestore rules tests | not run (`firebase` CLI not installed) |
| Type check | 14 errors, 7 of them outside test files |
| Lint | 29 errors, 273 warnings |
| Committed secrets | no live keys found by pattern scan |

### CI gaps
- Lint runs with `|| true`, so it cannot fail.
- Type checking never runs: the build ignores type errors, yet the release gate prints "typecheck" as passed.
- The gate does not depend on the contracts jobs. Connect, GatewayAgent and Firestore rules tests are not in CI.

## Since 2026-10-01
Spot-checked as still fixed: C2 (Solana `initialize` now requires the upgrade authority), M1 (mod rate limits), M2 (webhook secret auto-generated is recorded as fixed; the route still accepts a policy with no secret). Mod routes now receive verified agent identity (C1). The other October fixes were not re-verified.

## Not covered
Production build, live deployment settings, `anchor test`, Firestore rules tests, `cargo audit`, line-by-line review of the large trading mods (hyperliquid 5,027 lines, polymarket 2,060), installed Claude skills.

## Fix order
1. C1, together with B1 (same code)
2. H1, H2
3. Upgrade `next`, then hub dependencies
4. M2, M4, M5
5. CI gaps, workflow tests, B2
6. M1 before selling anything
