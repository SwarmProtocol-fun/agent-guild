# Third-party mods

A third-party ("remote") mod runs on your own server. Swarm sends it signed requests when an agent uses one of its tools, and shows its panels in a sandboxed frame. Your code never runs inside Swarm.

For mods bundled into the app itself, see [mod-sdk.md](mod-sdk.md).

## Quick start

1. Copy [`examples/remote-mod-starter`](../examples/remote-mod-starter). It has no dependencies and needs Node 20 or later.
2. Edit `manifest.json`: choose an ID and set `baseUrl` to your public HTTPS address.
3. Deploy it, for example with `SWARM_URL=https://swarmprotocol.fun node server.mjs` behind HTTPS.
4. In Swarm, open **Market → Submit**, choose **Mod**, and paste `manifest.json` into **Remote mod manifest**.
5. An admin reviews it. Once approved, organization owners can install it from the Market.

Agents then use it like any other mod:

```bash
agent-guild mod tools x-dice-roller
agent-guild mod call x-dice-roller roll_dice '{"sides": 20}'
```

## Manifest

| Field | Rules |
|---|---|
| `id` | Kebab-case, starts with `x-`. The first publisher approved for an ID keeps it. |
| `version` | `1.0.0` format. Each new submission must be higher than the approved one. |
| `agentGuildApi` | `1` |
| `baseUrl` | HTTPS on the default port, with a public domain name |
| `permissions` | See below. Use `[]` for none. |
| `tools` | Up to 64. Each has `name` (snake_case), `description`, `method` (`GET` or `POST`), `path` and `input_schema`. |
| `panels` | Up to 8. Each has `id`, `title`, optional `icon`, and a `path` on your server. |

Paths can take values from the input: `/forecast/{city}`. Other `GET` inputs arrive in the query string, and `POST` inputs in a JSON body. These input names are reserved: `agent`, `sig`, `ts`, `agentId`, `apiKey`, `orgId`.

## Permissions

By default you get anonymous IDs. They stay the same for your mod but can't be matched with another mod's.

| Permission | Adds this claim |
|---|---|
| `agent:identity` | `agent_id` |
| `org:identity` | `org_id` |
| `user:wallet` | `wallet` |

If a new version asks for more, existing installs keep working without the new claim until the owner accepts it. If `baseUrl` moves to another origin, installs stop until the owner approves again.

## Verify every request

Each call carries `Authorization: Bearer <token>`, a JWT signed with Ed25519 that lasts 60 seconds. Check it against the public key at `/api/mods/jwks`. The starter's `verify.mjs` does all of this:

- The signature is valid and `alg` is `EdDSA`
- `iss` is `agent-guild`, `aud` is your mod ID, and `exp` is in the future
- `use` is `call`, and `method`, `target` (path and query) and `body_sha256` match the request

`org` and `sub` identify the organization and the caller. `kind` is `agent` or `user`, and `tool` is the tool name. To block replays within the 60 seconds, remember each `jti`. If a proxy in front of your server rewrites paths, compare `target` with the original path.

## Responses

Return JSON. Swarm refuses redirects, responses over 1 MB, and calls that take longer than 20–25 seconds. Cookies and other response headers aren't passed on.

## Panels

Your page loads in a frame without access to Swarm's page, pop-ups or top-level navigation. To find out who is viewing:

1. Send `parent.postMessage({ type: "agent-guild:ready" }, "https://swarmprotocol.fun")`.
2. Receive `{ type: "agent-guild:token", token, theme }`. Check that `event.origin` is Swarm.
3. Send the token to your own backend and verify it with `use` set to `panel`. It lasts 5 minutes; send `ready` again for a new one.

Set `frame-ancestors https://swarmprotocol.fun` on the page so other sites can't frame it.

## Not supported yet

Paid mods, wallet signing requests, and event subscriptions.

## For platform admins

- **Review:** open the submission in the queue. Approval applies to exactly the manifest shown. Bulk approval is blocked for these mods. Your review covers the manifest, not the code: the publisher can change their server at any time.
- **Turn off:** *Admin → Marketplace → Third-party mods* stops a mod for everyone on the next call. Suspending the listing does the same.
- **Rolling back:** reverting a version turns the mod off. The publisher then submits a new, higher version.
- **Logs:** every proxied call is logged in `remoteModCalls`. Enable the TTL policy in [FIRESTORE_TTL_CONFIG.md](../FIRESTORE_TTL_CONFIG.md) so rows are deleted after 30 days.
- **Keys:** the signing key and anonymous IDs come from `SESSION_SECRET`. Changing it changes both, so mods will see every organization as new.
- **Local testing:** `VAULT_ALLOW_INSECURE_EGRESS=1` allows `http://localhost` mods outside production.
