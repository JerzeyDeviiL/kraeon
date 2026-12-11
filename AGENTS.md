# Kraeon - agent notes

Kraeon: free, fully local, installable app for creating how-to guides (Scribe/Tango alternative). See PRODUCT.md (product truth) and DESIGN.md (visual system; follow it for all UI). AI features are OUT OF SCOPE until the user asks again. Windows first; keep code cross-platform (macOS/Linux builds later).

Also follow the shared rules in the user's global CLAUDE.md: append to CHANGES.md after changes; never commit/push unless asked.

## Architecture
- `/` - Electron app (electron-vite, React 18 + TypeScript, react-router). Package manager: npm.
  - `src/main/` - Electron main process.
    - `db/` - built-in `node:sqlite` (DatabaseSync; no native rebuild needed, works in Electron and in vitest under plain Node), DB at `app.getPath('userData')/kraeon.db`; migrations are ordered SQL strings applied via `PRAGMA user_version`.
    - `server/` - Fastify HTTP server, default `127.0.0.1:47821`. ALL app data access goes through this REST API (`/api/...`), so the same SPA can be served to LAN browsers in Team mode (bind `0.0.0.0`, opt-in in Settings). Also serves share pages `/s/:token`, embeds `/embed/:token`, extension capture endpoints `/api/capture/*`, public REST API with API tokens.
    - `capture/` - desktop capture (global mouse/keyboard hooks via `uiohook-napi`, screenshots via `desktopCapturer`/`screen`), screen video recording orchestration.
    - `files/` - blobs stored under `userData/data/{images,videos,exports}`; DB stores relative paths.
  - `src/preload/` - contextBridge exposing ONLY native features (capture control, file dialogs, printToPDF, clipboard write HTML, desktopCapturer sources, open external). Renderer must still work in a plain browser (Team mode) with native features hidden when `window.kraeon` is undefined.
  - `src/renderer/` - React SPA. API client in `src/renderer/src/api/`. Styles: plain CSS with tokens from DESIGN.md (`styles/tokens.css`); no Tailwind.
  - `src/shared/` - types shared by main, renderer, and extension (Guide, Step, CaptureEvent, ...).
- `/extension` - Chrome MV3 extension (TypeScript, bundled with esbuild via `npm run build:extension`, output `extension/dist`). Talks to the app at `http://127.0.0.1:47821` using a pairing token issued by the app.

## Data model (SQLite)
users, sessions, org (single row per install), workspaces, workspace_members(role: admin|editor|viewer), guides, steps, images, videos, view_events, api_tokens, webhooks, invites, pins, audit_log, settings(key/value).
- guides: id, workspace_id, title, description, status(draft|published), revision, visibility(private|workspace|public), share_token, created_by, created_at, updated_at.
- steps: id, guide_id, position, parent_step_id (null = main path; set = belongs to a branch of a decision step), branch_key, kind(step|heading|tip|alert|decision), title, body_html, image_id, annotations_json, zoom_json, click_json {x,y,w,h,vw,vh,dpr}, url, app_name, selector, element_text, revision, created_at, updated_at.
- images: id, path, width, height, original_image_id (redaction/crop keeps original). Annotations/blur are stored as JSON and rendered/flattened at view/export time (non-destructive).
- IDs: nanoid strings. Timestamps: ISO strings.

## Auth
Local accounts (scrypt via node:crypto), session tokens (Bearer header for API, httpOnly cookie for server-rendered pages). First run = create owner account + default workspace. Org roles: owner|admin|member.

## Commands
- Fresh clone: after `npm install`, run `node node_modules/electron/install.js` once (Electron 45+ no longer downloads its binary in postinstall).
- `npm run dev` - run app in dev (scripts/dev.mjs strips ELECTRON_RUN_AS_NODE before spawning electron-vite; if that env var is set globally, unset it before launching any Electron binary directly too — the exe runs as plain Node and prints `bad option:`)
- `npm run build` - typecheck + build
- `npm run typecheck`, `npm run lint`, `npm test` (vitest, tests/ use fastify.inject against createServer)
- `npm run build:extension` - Chrome MV3 extension bundled with esbuild -> `extension/dist`
- `npm run dist:win` - electron-builder NSIS installer -> `release/Kraeon Team Setup <ver>.exe` (Team edition; unsigned; SmartScreen will warn).
- `npm run dist:win:solo` - same build with `KRAEON_EDITION=solo` -> `release/Kraeon Solo Setup <ver>.exe`. `KRAEON_EDITION=solo npm run dev` also works.

## Editions
Two installers ship from the same code: **Team** (default; sign-in, workspaces, SSO/SCIM, analytics, LAN Team mode) and **Solo** (single user, no sign-in — the main process mints sessions over the `kraeon:soloSession` IPC; `src/main/server/soloGuard.ts` 404s all multi-user/provisioning routes; `team.*`/`sso.*`/`scim.*` settings are rejected). The edition is baked into the main bundle via the `__KRAEON_EDITION__` define in electron.vite.config.ts and read only in `src/main/index.ts` (`ServerOptions.edition` everywhere else; renderer learns it from `GET /api/setup`). Both editions share appId `app.kraeon.desktop`, productName, shortcut name and install dir, so installing one replaces the other and keeps the same userData profile/guides. A Solo profile opened in Team shows a "Set a password" claim page (`/api/setup/claim`, loopback-only until a password exists). NOTE: `out/` and `release/win-unpacked` always hold whichever edition was built last — rebuild before packaging or testing the other edition. Config in package.json `build`: appId app.kraeon.desktop, per-user NSIS with dir choice, uninstaller asks about user data (build/installer.nsh, default keep), asarUnpack uiohook-napi/get-windows, extraResources = extension/dist + tesseract assets (also bundled in out/renderer/tess).
- `node scripts/render-icons.mjs` - re-render build/icon.svg -> PNGs + multi-size icon.ico (BMP/DIB entries; PNG ICOs break resedit) + extension/icons.

## Packaging / test hooks
- `--kraeon-user-data=<dir>` or env `KRAEON_USER_DATA` overrides the Electron userData dir (use for installed smoke tests; never touch the real profile).
- Silent install: `"Kraeon Team Setup 0.1.0.exe" /S /D=<dir>` (run via PowerShell; Git Bash mangles /D paths). Silent uninstall: `Uninstall Kraeon.exe /S` in the install dir.
- Packaged extension is at `resources/extension`; Capture page offers "Open extension folder" (Electron) and `/api/extension.zip` download.
- License is AGPL-3.0-or-later, copyright Wolfloop Technology (LICENSE, TRADEMARKS.md, THIRD_PARTY_NOTICES.txt at repo root; `npm run notices` regenerates notices).
(Keep this list accurate as scripts are added.)

## Code clarity and security rules
- Every API route declares its auth requirement via the shared helpers in `src/main/server/perm.ts` (`requireSession`-style guards, `guideAccess`, `canEdit`, `canWriteWorkspace`, `isOrgAdmin`, role validators). Never hand-roll a weaker check.
- Token scopes are enforced centrally in `src/main/server/context.ts` (`requireAuth` + the capture-token allowlist). New internal routes are session-only by default; adding a route the extension needs means extending `CAPTURE_TOKEN_*` deliberately.
- Never trust renderer-supplied paths or URLs in IPC: register handlers through `src/main/ipcGuard.ts` (`ipcHandle`/`ipcOn`) and validate schemes/paths in main.
- Sanitize stored HTML on write (`sanitizeHtml` from `src/shared/exportHtml.ts`) and again at render; never inject unsanitized `body_html`.
- Validate enum values (roles, kinds, statuses) at the boundary; store only known values.
- Never return secrets to clients (tokens, hashes, client secrets); mask or omit them and expose `*_set` flags instead.
- Keep functions small with names that say what they check; comments explain *why* a security check exists, not what it does.
- See `SECURITY.md` for the threat model, token scopes, and known limitations.
