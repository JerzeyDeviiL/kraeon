# Security

Kraeon is a local-first app: your guides, screenshots, and account data live in a
SQLite database under your user-data folder and are served by a small Fastify
server inside the app. This document explains what the security model is, where
each control lives, and what is still limited.

## Threat model

**Solo mode (default).** The server binds `127.0.0.1:47821`. Only processes on
your own machine can reach it — other devices on your network cannot. The main
risks here are a malicious web page in your browser trying to talk to the local
server (DNS rebinding / CSRF), and content Kraeon itself renders (stored guide
HTML, imported files) attacking the app window.

**Team mode (opt-in).** The server binds `0.0.0.0` so colleagues on your LAN can
use Kraeon in a browser. Every LAN user who can reach the port can attempt to
log in; authorization is enforced per user, per workspace, and per guide. Team
mode traffic is plain HTTP on the LAN unless you configure self-signed HTTPS —
treat it like any internal tool on a trusted network, not the public internet.

**Trust boundaries:**

- *Renderer ↔ main process (Electron IPC).* The React UI talks to privileged
  native features (file dialogs, capture, printing) only through a narrow
  `contextBridge` preload. IPC handlers validate the sender frame's origin and
  never trust renderer-supplied filesystem paths or URLs.
- *Browser extension.* The Chrome extension pairs once with a 6-digit code and
  receives a `capture`-scoped token. That token can only call the capture
  endpoints the extension actually uses — it cannot read settings, manage
  tokens, or touch other users' data.
- *Public share links.* `/s/:token` and `/embed/:token` pages are served without
  login. They expose only guides explicitly set to `public`, and screenshots
  whose PII scan is still pending are withheld until the flattened variant
  exists.
- *LAN users (Team mode).* Authenticated like local users; permissions come
  from org role, workspace membership, and optional per-guide overrides.

## Controls and where they live

| Control | Location |
| --- | --- |
| Session + API-token authentication, deactivated-user rejection | `src/main/server/context.ts`, `src/main/db/repo/sessions.ts` |
| Token scope enforcement (session / capture / v1 allowlists) | `src/main/server/context.ts` (`requireAuth`, `CAPTURE_TOKEN_*`) |
| Permission helpers (org role, workspace role, per-guide access) | `src/main/server/perm.ts` |
| Route-by-route authorization | `src/main/server/routes/*.ts` |
| Host-header allowlist + Origin CSRF check | `src/main/server/index.ts` (`onRequest` hooks) |
| Login + pairing-code rate limits | `src/main/server/routes/auth.ts`, `routes/capture.ts` |
| Webhook SSRF guard (blocks loopback/link-local/metadata IPs) | `src/main/webhooks.ts` |
| SSO state expiry, SAML audience/replay checks | `src/main/server/routes/sso.ts` |
| SCIM timing-safe token compare | `src/main/server/routes/scim.ts` |
| Settings write allowlist + admin-only PUT, secret masking | `src/main/server/index.ts`, `src/main/settings.ts` |
| HTML sanitization on write and render | `src/shared/exportHtml.ts` (`sanitizeHtml`), `routes/steps.ts`, `apiV1.ts`, `Reader.tsx` |
| IPC sender validation + URL scheme allowlist | `src/main/ipcGuard.ts`, used by `main/index.ts`, `video.ts`, `capture/index.ts`, `publish.ts` |
| Navigation guard + sandboxed renderer | `src/main/index.ts` (`will-navigate`, `webPreferences`) |
| Security headers + SPA Content-Security-Policy | `src/main/server/index.ts` (`onSend` hook) |
| Image/video object-level authorization | `src/main/server/routes/images.ts`, `videos.ts` |

## Credentials and tokens

- **Session token** — created at login/setup/invite-accept; sent as
  `Authorization: Bearer` or an `httpOnly`, `SameSite=Lax` cookie
  (`secure` on HTTPS). Full access to everything the user can do.
- **Capture token** (`krc_…`) — issued to the browser extension after pairing.
  Scope `capture`: capture session/step/pause/resume/finish/discard/restart
  routes, `GET /api/me`, `GET /api/guides`, `GET /api/guides/:id/steps`,
  `GET /api/guides/:id/tour`, `GET /api/pins`, `POST /api/pins`.
- **API token** (`krn_…`) — created in Settings → API tokens. Scope `v1:read` or
  `v1:write`; valid only on `/api/v1/*`. Stored hashed (SHA-256); the raw token
  is shown once.
- **Pairing code** — 6 digits, single-use, 10-minute life; brute-force limited
  to 10 failed attempts/minute globally and per address.
- **SCIM bearer token** — org-admin generated; compared with `timingSafeEqual`.
- **Webhook secrets** — per-webhook HMAC secret; never returned by the API
  (list responses expose `has_secret` only).

## Reporting a vulnerability

Email **admin@assetctl.io** with a description, reproduction steps, and the
affected version. Please do not open a public issue for security reports.

## Solo (single-user) edition

The Solo build (`KRAEON_EDITION=solo`) removes the multi-user surface entirely:

- **No sign-in.** The renderer never sees a login page; the main process hands
  sessions to its own window over the `kraeon:soloSession` IPC (guarded by
  `ipcGuard.ts` like every other handler). There is deliberately no HTTP
  endpoint that issues a session — loopback web pages cannot mint one.
- **Loopback only.** Team-mode settings are ignored: the server always binds
  127.0.0.1, the Host allowlist never includes LAN addresses, and no HTTPS
  cert is generated.
- **Guarded routes.** `src/main/server/soloGuard.ts` answers 404 for
  analytics, workspace members/invites, org user/workspace/settings/audit,
  per-guide access overrides, login/setup/claim, all SSO endpoints,
  SCIM (`/scim/v2` + token management) and `team.*`/`sso.*`/`scim.*` settings
  writes.
- **Shared profile.** Solo and Team share the install identity and data
  folder. A Team build opening a Solo-created (passwordless) profile forces a
  loopback-only `/api/setup/claim` before sign-in; until then the empty
  password hash can never match `/api/auth/login`.

## Known limitations

- Team mode serves plain HTTP on the LAN; enable self-signed HTTPS in Settings
  for encryption in transit.
- SAML and Google SSO are implemented against the standard flows but have not
  been exercised against every real-world IdP configuration.
- The public share pages are static HTML; they rely on the same sanitizer and
  pending-PII rules as the rest of the app but are not a substitute for keeping
  sensitive screenshots out of published guides.
- Rate limits are in-memory per process: they reset on restart and are per
  instance, not distributed.
- The desktop capture extension runs with the permissions you grant it in
  Chrome; Kraeon cannot sandbox what the browser itself allows the extension to
  read on the pages you capture.
