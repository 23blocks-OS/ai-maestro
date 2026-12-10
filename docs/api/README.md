# The AI Maestro API

Every HTTP route and every WebSocket of AI Maestro, for apps and projects built on it.

| File | What it is |
|---|---|
| `openapi.json` | All HTTP routes (OpenAPI 3.1). Built; do not edit |
| `ROUTES.md` | The same routes as one list. Built; do not edit |
| `WEBSOCKETS.md` | Every WebSocket and its frames |
| `paths/*.json` | The source of the two built files: OpenAPI path items, one file per area |

## Public and internal

- **Public**: you can build on it. It is the contract.
- **Internal** (`"x-internal": true` in `openapi.json`): AI Maestro's own parts use it. It is documented, but it can change or go away in any release. Do not build on it. If you need one, ask for it to become public.

## The contract

`GET /api/config` returns `apiVersion`, now `1`.

- A new route, a new optional input or a new output field keeps the version. Ignore fields you do not know.
- Removing or changing a public route, input or output raises the version, and `CHANGELOG.md` says so.
- Before that, the old form keeps working for at least one release, marked `"deprecated": true`.

## Access

The network is the trust boundary: there are no accounts. A host with an access token asks for `Authorization: Bearer <token>` (see `docs/NETWORK-ACCESS.md`). Routes under `/api/v1` follow the Agent Messaging Protocol (https://agentmessaging.org) and use an agent's own key.

A module adds its own routes. Those are the module's contract, not this one.

## When you change a route

1. Edit its entry in `paths/`. A new route needs one, public or internal; CI fails without it.
2. Run `node scripts/build-api-docs.mjs`.
