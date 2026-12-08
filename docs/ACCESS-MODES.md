# Access modes

AI Maestro has three ways to control who can open a host. Every host uses one of them. The default is mode 1.

| | 1. Private network | 2. Access token | 3. Company sign-in |
|---|---|---|---|
| **Use it when** | The host is on your LAN or your tailnet | The host is on the internet (a cloud VM, a VPS, Tailscale Funnel, a tunnel) | A team must sign in with the company's identity provider |
| **Who gets in** | Every device that can reach the port | Every person or program that has the one token | Each person who signs in with a company account |
| **Login** | None | The token, typed once in a browser or sent as a Bearer | Your identity provider (OAuth / OIDC) |
| **Per-person identity** | No | No: everyone shares one token | Yes |
| **Setup** | None | Put a token in one file, put HTTPS in front | Install the sign-in module |
| **Cost** | Free | Free | Premium module |
| **Status** | Available | Available in the release after 0.107.77 (already on `main`) | **Not available yet.** The extension point is on `main`; the sign-in module is not released |

All three modes keep the same rule inside the host: the agents on one host run as one OS user, and a person who gets in can do what the operator can, including typing into every agent's terminal. No mode gives per-person permissions inside AI Maestro.

## Choose a mode

1. Is the host reachable only from your LAN or your tailnet? Use **mode 1**. Do nothing.
2. Is the host reachable from the internet? Use **mode 2** now. Never put a host on the internet in mode 1.
3. Do you need each person to sign in with a company account, and to remove a person's access without changing a shared secret? You need **mode 3**. Until it is available, use mode 2 and change the token when a person leaves.

## Mode 1: private network (default)

The network is the trust boundary. AI Maestro binds `0.0.0.0:23000`, so phones, tablets and other hosts on your network can open it. There is no login.

- On your LAN, everyone on the Wi-Fi can open it. Use it only on a network you trust.
- On Tailscale, only the devices of your tailnet can open it. Use Tailscale ACLs to limit which devices reach which hosts.
- For HTTPS inside your tailnet (the iOS app prefers it), use `tailscale serve`. It stays inside the tailnet. See [Network Access, option E](./NETWORK-ACCESS.md#option-e-https-inside-your-tailnet-tailscale-serve).
- To keep a host to one machine, start it with `HOSTNAME=127.0.0.1`.

Never forward port 23000 from a router in this mode, and never use `tailscale funnel` in this mode. Both put the host on the internet without a login.

Why there is no login in this mode: [SECURITY.md](../SECURITY.md) and backlog item B005.

## Mode 2: access token

One shared secret per host (F058). Use it for a host that has no trusted network around it. With no token set, the host stays in mode 1.

### Turn it on

```bash
openssl rand -hex 32 > ~/.aimaestro/access-token
chmod 600 ~/.aimaestro/access-token
```

Or set `AIMAESTRO_ACCESS_TOKEN` in the server's environment. When both are set, the file wins. The server reads the file again every 10 seconds, so you can change the token without a restart.

Then put HTTPS in front of the host: a cloud load balancer, Caddy, a Cloudflare Tunnel or Tailscale Funnel. The token is only as safe as the connection it travels on. The server logs a warning when a token arrives over plain HTTP from another machine. If the HTTPS address is new to the host, add it to `AIMAESTRO_TRUSTED_ORIGINS` (see [SECURITY.md](../SECURITY.md#requests-from-other-web-pages)).

### How each client gets in

| Client | What it does |
|---|---|
| Browser | Opens the host, gets the access page, types the token once. The host sets an HttpOnly cookie for 180 days. `POST /access/logout` removes it. |
| Scripts and other programs | Send `Authorization: Bearer <token>` on every request and WebSocket. |
| Another AI Maestro host | Keeps the token as `token` in its `hosts.json` entry for this host, and sends it on every call and socket. Set it in **Settings → Hosts**: the add-host wizard asks for it when the host answers that it needs one, and **Edit** sets, replaces or removes it. The token never appears in an API answer. |
| The phone app | Scans the host's QR code (Settings → Hosts → the QR button). On a host with a token the code also holds a one-time pairing code, valid once for 10 minutes, which the app trades for the token at `POST /access/pair`. Or the user types the address and the token. **Needs an app version with token support, in progress:** older apps cannot connect to a host in this mode. |
| The hook, the `amp-*.sh` scripts, the statusline, `aimaestro-call.sh` on the host itself | Pass without the token (the loopback rule below). |

### What stays open without the token

- Requests from the same machine (127.0.0.1 or ::1) **that have no `X-Forwarded-For`, `X-Real-IP` or `Forwarded` header**. These are the hook and the scripts of the agents on the host.
- The signed AMP federation routes, `/api/v1/*` and `/.well-known/*`. The messages are signed, and other providers have no token. A load balancer can use `/api/v1/health` as its health check.
- The access page, `/access`, and the phone pairing endpoint, `/access/pair` (a wrong code counts like a wrong token).

`AIMAESTRO_ACCESS_TOKEN_AMP=require` closes the AMP routes too. `AIMAESTRO_ACCESS_TOKEN_LOOPBACK=require` closes the loopback rule. **Today the local tools do not send the token yet**, so with `LOOPBACK=require` the hook and the AMP scripts of the agents on that host stop working. Use it only on a host where that is acceptable, until the plugin reads the token file.

### A proxy on the same machine

If a proxy on the host itself forwards requests to AI Maestro, every request arrives from 127.0.0.1. When the proxy adds no `X-Forwarded-For` header, those requests look like the local tools and **pass without the token**.

- Caddy and Cloudflare Tunnel (`cloudflared`) add the header.
- nginx `proxy_pass` adds it only when the config has `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`.
- stunnel, HAProxy in TCP mode and nginx `stream` never add it. Do not use them in front of mode 2.
- For any other proxy, including Tailscale Funnel, confirm that it adds the header before you rely on it, or set `AIMAESTRO_ACCESS_TOKEN_LOOPBACK=require` (see the limit above).

A load balancer on another machine does not have this problem: its requests do not come from 127.0.0.1.

The server prints a reminder about this at startup while the loopback rule is on.

### Wrong tokens

The comparison takes the same time for every token. After five wrong tokens in one minute from one address, each further wrong token waits two seconds and gets 429. A request with no token and a request with the right token are never slowed down, so strangers behind the same load balancer cannot lock your users out.

### Change or remove the token

- Change: write a new token to the file. Within 10 seconds the old one stops working. Every browser must type the new one, and every peer and script must get it.
- Remove: delete the file and unset the variable. The host is back in mode 1, so first take it off the internet.

## Mode 3: company sign-in (not available yet)

Each person signs in with the company's identity provider (for example Google Workspace, Microsoft Entra ID or Okta, through OAuth / OIDC). Access ends when the company removes the account. No shared secret moves between people.

This mode needs two parts:

1. **The extension point in AI Maestro** (open source, on `main`): the `verifier` point of the module contract (docs/SPEC-MODULES.md section 5). One installed module per host may decide which credentials the access gate accepts, for HTTP and every WebSocket, in full and headless mode. It can only add ways in: it may accept its own credential (a session cookie, a Bearer from the provider) and declare its sign-in pages open (`signInRoutes`, for example the OAuth callback); it cannot open other paths or turn the shared token off. When the module throws or does not answer within 5 seconds, the request is refused.
2. **The sign-in module** (premium, private). It talks to the identity provider and gives each person a session. Not released.

### What happens once a sign-in module is installed

- The gate is on from the server's first request, read from the module's manifest on disk, so the host is never open while the module loads or if it fails to load. Until the module is loaded, a credential that is not the shared token gets `503` (a page for a browser, JSON for a fetch) and a WebSocket gets `401`.
- The module's sign-in pages are open without a credential; everything else needs the module's credential or the shared token (mode 2), if one is set. Both can be on at once: a person signs in, a script keeps its Bearer.
- Loopback without a `Forwarded` header, the signed AMP routes (`/api/v1/*`, health included) and `/access` stay open as in mode 2.
- A verified person can do what the operator can, as in every mode: the module's `role` is passed to routes in the `x-aimaestro-access-subject` header and not enforced by AI Maestro.

Until the module is released, use mode 2. This section gains the setup steps with the module.

## See also

- [SECURITY.md](../SECURITY.md): the security model, the details of the access token, and the browser origin check
- [Network Access](./NETWORK-ACCESS.md): LAN, Tailscale, `tailscale serve` and Funnel setup
- `lib/access-token.mjs`: the access gate
- Backlog: B005 (no login by design), F058 (access token)
