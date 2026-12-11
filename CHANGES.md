# Changes

## 2026-12-11 14:34 - Claude Code
- Files: package.json, scripts/dist-solo.mjs, AGENTS.md, release/Kraeon Team Setup 0.1.0.exe (renamed from Kraeon Setup 0.1.0.exe, not tracked)
- What: Team installer is now named `Kraeon Team Setup <ver>.exe` (`nsis.artifactName`); the Solo script overrides that same key so it keeps its own name. Both names checked with test builds. Published public GitHub release v0.1.0 with both installers.
- Why: user asked for the release and the Team naming.

## 2026-12-08 15:50 - Devin
- Files: src/main/capture/uiTarget.ts, src/shared/targetRect.ts, tests/clickHighlight.test.ts, release/*.exe (both rebuilt, not tracked)
- What: Caption buttons (minimize/maximize/close) in apps that draw their own title bar (Electron/VS Code-style, e.g. Devin) were outlined as one group: accessibility only exposes a placeholder box behind all three. The helper now asks the window itself (WM_NCHITTEST) which button is under the click and measures its extent, so each button gets its own outline and name. The no-information fallback box shrank from 120x44 to a 48px square so it no longer spans neighbouring icons.
- Why: user reported the minimize outline covering all three buttons in one app but not in File Explorer.

## 2026-12-08 11:40 - Devin
- Files: src/main/server/soloGuard.ts, tests/edition.test.ts, release/*.exe (both rebuilt, not tracked)
- What: Review fix for the Solo guard: it matched the raw URL, so a percent-encoded path (`/api/%61nalytics`) reached blocked handlers. It now matches the route the server resolved. Regression test added. Rebuilt both installers.
- Why: review of the Team/Solo edition work.

## 2026-12-08 11:20 - Devin
- Files: src/shared/edition.ts (new), src/main/{edition.d.ts,solo.ts (new),index.ts}, src/main/server/{index.ts,soloGuard.ts (new),routes/{auth,gdpr}.ts}, src/preload/{index.ts,index.d.ts}, src/renderer/src/{api/hooks.ts,App.tsx,pages/{Setup,Settings}.tsx,components/{Rail,ShareDialog}.tsx}, electron.vite.config.ts, package.json, scripts/dist-solo.mjs (new), tests/edition.test.ts (new), AGENTS.md, SECURITY.md
- What: Two editions from one codebase. Solo (`KRAEON_EDITION=solo`): no sign-in — main mints sessions via `kraeon:soloSession` IPC; `soloGuard.ts` 404s all multi-user routes (members/invites/org/analytics/access/SSO/SCIM/login/setup-claim); always loopback, team.*/sso.*/scim.* settings rejected; passwordless owner profile auto-created (`solo.unclaimed` flag). Team opening a Solo profile gets a loopback-only `/api/setup/claim` "Set a password" page. Solo UI: no Analytics nav/sign-out/manage-workspace, trimmed Settings sections, no Restrict-access in Share dialog, About shows edition. `npm run dist:win:solo` builds `Kraeon Solo Setup <ver>.exe` (same appId/install dir as Team — one replaces the other, keeps guides).
- Why: user asked for Team + Solo editions of the same app.

## 2026-12-08 09:45 - Devin
- Files: src/main/capture/uiTarget.ts, release/Kraeon Setup 0.1.0.exe (rebuilt, not tracked)
- What: Fixed click outline covering two desktop icons. A clicked icon is already selected when the helper asks for its rect, and a selected icon with a long name reports a taller rect (114x279 vs 114x129 px) that runs over the icon below. MSAA results are now cut back so they never reach into a neighbouring item and are no larger than the unselected items (`Tighten`); UIA results get the same neighbour rule (`TrimToSiblings`). Checked against all 53 live desktop icons: 0 outlines reach into another icon.
- Why: user reported a highlight spanning two icons and asked that it cannot happen anywhere.

## 2026-12-07 15:50 - Devin
- Files: src/main/capture/uiTarget.ts, release/Kraeon Setup 0.1.0.exe (rebuilt, not tracked)
- What: Reviewed Claude's click-highlight/zoom work against the user's real guides (renders correctly; the installed app was still the Dec 4 build). Fixed target detection in the UIA helper: the element search now checks every branch under the click instead of only the smallest child (taskbar clicks outlined the whole "Running applications" strip; now the single button), searches XAML island hosts whose rect is reported unscaled, prefers controls over panes, outlines the whole control when the hit is its label, falls back to MSAA for lists UIA cannot see into (desktop icons), and emits UTF-8 names.
- Why: user asked to review the changes and make clicks highlight the exact clicked area.

## 2026-12-07 12:35 - Claude Code
- Files: src/main/capture/{screenFeed.ts (new),index.ts,uiTarget.ts}, src/renderer/public/capture-feed.html (new), src/shared/{types,exportHtml}.ts, src/main/server/routes/capture.ts, src/renderer/src/lib/compose.ts, src/renderer/src/components/StepImage.tsx, tests/{clickHighlight,export}.test.ts
- What: Desktop screenshots now come from a live screen feed (hidden window, getUserMedia desktop stream per display, latest frame copied the moment the press is hooked) instead of desktopCapturer.getSources, which took ~950ms and captured the screen after the click (menus open, windows minimized). Feed frames include the real pointer (`cursorInImage`), so the drawn cursor is skipped for them; desktopCapturer stays as fallback. get-windows is now required relative to the bundle (cwd-based require failed in the installed app, so no window titles). UIA helper reports "ready"; clicks before that wait up to 6s instead of losing their name. Verified with real OS clicks on Notepad against the packaged build started from C:/Windows.
- Why: user reported late screenshots and steps titled only "Click".

## 2026-12-04 11:40 - Claude Code
- Files: src/main/capture/{index,uiTarget}.ts, src/main/server/routes/capture.ts, src/shared/{targetRect,highlight,exportHtml}.ts, src/renderer/src/components/{ClickHighlight,StepImage}.tsx, src/renderer/src/lib/{compose,exports}.ts, src/renderer/src/styles/app.css, tests/{clickHighlight,export}.test.ts
- What: Fixed desktop click capture on scaled displays: uiohook reports physical px (verified live), code treated them as DIP so clicks/outline/zoom landed 1.5x off; now converted via screenToDipPoint. UIA drills past XAML-island hosts (Win11 apps returned a full-width Pane), query starts at mousedown (900ms timeout), Window/Pane names ignored; targets capped at control size (<=12% area). HTML/PDF/share exports now show only the zoom crop (overlay was in crop space over the full image). Mouse pointer drawn at the click point on every surface. Screenshots grabbed at physical resolution. HUD clicks and Esc/arrow/modifier keys no longer create steps. Keyboard steps no longer store a 0-byte image (it blocked all exports: "source image cannot be decoded"). PDF no longer prints "/*FONT_FACE*/". Verified with a live run using real OS clicks on Notepad + PDF/HTML/screenshot exports.
- Why: user test showed exports unzoomed, highlight misplaced, no cursor.

## 2026-12-04 10:22 - Claude Code
- Files: release/Kraeon Setup 0.1.0.exe (rebuilt, not tracked)
- What: Committed all pending work (47fb600) and rebuilt the Windows installer (~160 MB, unsigned).
- Why: user asked to commit and rebuild the installer.

## 2026-12-04 09:55 - Claude Code
- Files: src/main/capture/{uiTarget,index}.ts, src/shared/stepText.ts, tests/{clickHighlight,stepText}.test.ts
- What: Desktop click steps are now titled from the clicked element (UIA Name + ControlType, e.g. `Click button "Save"`), falling back to `Click in "<window>"`. Helper adopts a named parent control for text/icon hits, never borrows Window/Pane names, skips password fields, emits JSON via ConvertTo-Json. Fixed `//` (not a PowerShell comment) in the helper script. Reviewed Devin's red outline + auto-zoom: already in place.
- Why: user asked for step titles that say what was clicked, and to verify the highlight/zoom work.

## 2026-12-03 16:30 - Devin
- Files: src/shared/{types,zoom,targetRect(new),highlight(new),exportHtml}.ts, src/main/capture/{uiTarget(new),index}.ts, src/main/server/routes/{capture,images}.ts, src/renderer/src/components/{ClickHighlight(new),StepImage}.tsx, src/renderer/src/lib/compose.ts, src/renderer/src/pages/Editor.tsx, src/renderer/src/styles/app.css, tests/{zoom,clickHighlight(new)}.test.ts
- What: Click-highlight + target-framed zoom for captures. Desktop clicks now get a UIA element rect (persistent hidden PowerShell helper, 300ms parallel query, physical<->DIP conversion, plausibility filter, 120x44 fallback box; rectSource uia/element/fallback) and a target-framed auto-zoom crop (~3x desktop, target+8% margin always inside, huge targets never cut). Red #E5322D outline + white halo + corner step badge rendered from click_json on every surface (editor/reader DOM, share/embed/HTML/PDF SVG, GIF/MP4 compose) via one shared highlightRect projection; "Highlight click" checkbox toggles click_json.highlight. Full screenshot stays stored; Auto-zoom off shows it with the outline. Also fixed a latent bug the E2E exposed: image-size default import wasn't callable in the CJS bundle so uploaded images stored 0x0 dims and share/export overlays never rendered — switched to the named export; dims now stored (regression test added).
- Why: user asked to highlight clicked elements with a red outline and zoom into them while keeping the full screenshot for zoom-out.

## 2026-12-03 14:45 - Devin
- Files: src/main/server/index.ts, src/main/index.ts, src/renderer/src/lib/{exports,download}.ts, tests/security.test.ts, .artifacts/e2e-record-blur.mjs (new)
- What: Verified record->PII-blur end-to-end in real Electron under all security changes, then rebuilt installer. Fixes found by the check: B2 Origin guard now exempts chrome-extension:// origins (pairing carries no token yet — was 403ing extension pairing); removed dead renderer-supplied export path args. E2E: real extension paired + captured a page with email/card/IP -> PiiScanner blurred it under CSP (Tesseract worker+wasm OK), flattened variant served to public share, exports wrote via KRAEON_E2E_OUTDIR. Installer rebuilt: release/Kraeon Setup 0.1.0.exe (~160 MB), installed smoke passed (SPA + CSP header).
- Why: user asked to verify record+blur then rebuild installer.

## 2026-12-02 16:05 - Devin
- Files: src/main/server/{context,perm,index}.ts + routes/*, src/main/{ipcGuard.ts(new),sso.ts,webhooks.ts,video.ts,index.ts,publish.ts,capture/index.ts}, src/main/db/repo/{sessions,capture}.ts, src/preload/index.ts, src/renderer (Reader,Settings,SecurityPanel,SettingsSharing), src/shared/exportHtml.ts, extension/src/{popup,guideme}.ts, tests/security.test.ts(new), SECURITY.md(new), AGENTS.md, tests/phase5.test.ts
- What: Full security-hardening pass (findings A1-A13 auth/authz, B1-B8 network, C1-C13 XSS/Electron, D docs): token-scope allowlists, deactivated-user lockout, settings write allowlist + secret masking, per-guide access enforced on all mutations, role validation + owner protection, workspaceCreateRole, pins/images IDOR fixes, Host allowlist + Origin CSRF guard, login/pairing rate limits, webhook SSRF guard, OIDC state expiry, SAML audience/replay/XML fixes, SCIM timingSafeEqual, security headers + SPA CSP, body_html sanitize on write+render (script bodies dropped), IPC sender validation + scheme allowlist + sandbox/will-navigate guards, integrations token masking, clipboard:read removed, capture-upload ext allowlist, pending-PII hidden on public pages, extension popup escaping. Added SECURITY.md + AGENTS.md security rules + 18 regression tests. Review cleanups: PUT /api/settings now validates all keys before writing any (atomic), secret redaction shared via publicSettings(); removed dead context.ts wrappers; integrations:push reuses decryptToken.
- Why: user-requested security audit and hardening; keep code readable for any maintainer.

## 2026-12-02 15:48 - Devin
- Files: package.json, package-lock.json, release/Kraeon Setup 0.1.0.exe
- What: Moved @fontsource-variable/hanken-grotesk and @fontsource/zen-kaku-gothic-new to devDependencies (Vite bundles the latin woff2 into the renderer; runtime copies of all subsets bloated the installer 160->186 MB). Rebuilt installer with the Stationery UI (~160 MB, unsigned).
- Why: ship the user-chosen Stationery look.

## 2026-12-02 15:45 - Devin
- Files: src/renderer/src/components/{StepCallout,Rail}.tsx, src/renderer/src/styles/app.css, src/renderer/src/pages/{Guides,Workspaces}.tsx, DESIGN.md, .artifacts/e2e-stationery.mjs + .artifacts/stationery/* (recaptured)
- What: Review-fix round on the Stationery pass. (1) Branch step stamps no longer duplicate the letter ("A1A"->"A1","B1B"->"B1") — StepCallout skips appending sub when the composite number already contains it; same fix covers Reader/ClickMarker. (2) Step rail horizontal scrollbar removed — 2px right padding gives the protruding index tab room inside the padding box + overflow-x:hidden. (3)+(4) `.panel` now has uniform 18px padding and the `.panel > h3` inset hack is gone — settings kv rows and Capture card headings align with body text; edge-to-edge table panels (Guides list, Workspaces members) opt out via `.panel.flush`. (5) Sign out moved into the rail user row as an icon button (aria-label "Sign out") beside the theme toggle; Local line stays last. (6) DESIGN.md rewritten for Stationery (both-theme token table, type, signature moves, states, "Not yet migrated" note for exports/share/HUD/extension). AGENTS.md needed no change.
- Why: lead review of the Stationery screenshots.
- Verified: typecheck/lint(0 errors)/77 tests/build pass; e2e-stationery recaptured all 22 PNGs, 25/25 checks incl. new branch-stamp ("A1","B1") and rail-overflow (0px) regressions; impeccable detect 0 findings. Installer not rebuilt; nothing committed.

## 2026-12-02 15:29 - Devin
- Files: src/renderer/src/styles/{tokens,app}.css, src/renderer/src/{main.tsx,lib/theme.ts,components/{Rail,NewGuideDialog,StepCallout,ClickMarker,ExportMenu,SettingsSharing,VideoSection}.tsx,pages/{Guides,Editor,Settings,Capture,Analytics}.tsx}, src/main/index.ts, package.json/package-lock.json (fonts), .artifacts/e2e-stationery.mjs + .artifacts/stationery/* (23 PNGs + results.json)
- What: Implemented the chosen "Stationery" visual direction (design-options/a-stationery.html) across the whole renderer, dark theme as default. New semantic tokens for both themes (exact mockup hexes), old Drafting Set token names kept as aliases; self-hosted Hanken Grotesk (UI) + Zen Kaku Gothic New 500/700/900 (headings/wordmark) + JetBrains Mono (data); color-scheme/selection/caret/scrollbars/focus-visible per theme. Theme persisted in localStorage `kraeon.theme`, applied pre-paint in main.tsx; sun/moon toggle in rail footer + Appearance section in Settings. Rail rebuilt: New guide + Record buttons on top, nav order Capture>Guides>Analytics>Settings with per-item index tabs, workspace switcher/user row/theme toggle/"Local · nothing leaves this computer" footer. Shared NewGuideDialog used by rail + Guides page. StepCallout is now a 24px ink stamp (accent-filled when selected, branch letter combined e.g. "6A"); ClickMarker = stamp + leader + ring at click point; editor steps get protruding index tabs (cycled tab palette), branch lanes use tab palette, editor canvas has the 16px dot grid; status = round published stamp / outlined draft pill; rev-mark, title-block, kind-bar, rt-toolbar, dialogs, auth pages all restyled. BrowserWindow backgroundColor -> #141518 (dark, no light flash). Analytics chart + hard-coded UI hexes moved to tokens (annotation/export canvas colors untouched per scope).
- Why: user picked mockup A and asked for Stationery + dark default + Capture above Guides.
- Verified: typecheck/lint(0 errors)/77 tests/build all pass; real-Electron E2E (.artifacts/e2e-stationery.mjs, temp userData, port auto-detected 47822 since user's instance holds 47821) — 23/23 checks: fresh profile dark, toggle+persist across reload, nav order, New guide dialog, Record->/capture, sign out, body contrast 15.5:1, stamp callouts/index tab/dot grid/branch lanes/click marker ring+stamp, fonts loaded. Screenshots 2160x1350 (1440x900 CSS @1.5x) in .artifacts/stationery/. impeccable detect: 0 findings. Installer NOT rebuilt (per instruction). Nothing committed.

## 2026-12-02 15:05 - Devin
- Files: design-options/{index,a-stationery,b-assembly,c-spectral,d-standard}.html, design-options/{capture,verify}.mjs, design-options/shots/*.png (20)
- What: Four standalone visual-direction mockups of the Kraeon app shell (identical IA: nav, library with 8 guides, editor with steps/decision/screenshot/marker; light+dark themes, ?theme=&screen= params, theme toggle). A Stationery (index tabs, ink stamps, dot grid), B Assembly (oversized numerals, safety yellow), C Spectral (JS-drawn step rail w/ branch split, crosshair marker), D Standard (Linear-style neutral SaaS). Gallery index.html + Playwright capture script; screenshots at 1440x900 + 1280x800 check.
- Review-fix round (same files + shots recaptured): library row borders/hover now span full table width incl. actions column (acts td no longer display:flex); click marker reworked so the numbered badge/stamp/tag never covers the "New report" label — marker is now the button box; A stamp above-left + leader to small ring at button's left edge (unclipped), B thick rounded ring + badge above-right, C crosshair stops 6px around button + tag above-right, D soft accent ring + badge above-right; C rail selected tick clipped to rail zone (was through title text) + gutter tightened; steps columns widened (A 320/B 360/C 340/D 330), grips out of flow, B numerals 32px, all titles <=2 lines at 1440+1280; nav footer note forced to one line.
- Why: user asked for 4 fresh visual directions without touching the real app, then reviewed screenshots. Verified via design-options/verify.mjs: fonts loaded, no overflow, all chrome text >=4.5:1, marker box==button box, badge clears text, C tick clears title, badge unclipped, <=2-line titles, 1-line footer — 0 problems. No app files touched; nothing committed.

## 2026-12-01 19:50 - Devin
- Files: src/renderer/src/pages/Capture.tsx, src/main/hudHtml.ts
- What: Capture page header aligned with the centered card column; HUD pause icon uses the full-size lucide pause glyph. Rebuilt installer.
- Why: review of the recording UI changes.

## 2026-12-01 19:43 - Devin
- Files: src/main/hudHtml.ts (new), src/main/video.ts, src/main/capture/index.ts, src/main/index.ts, src/preload/index.{ts,d.ts}, src/renderer/src/components/VideoSection.tsx, src/renderer/src/pages/Capture.tsx, .artifacts/recording-ui/*.png, .artifacts/e2e-*.mjs
- What: Recording HUDs redesigned as scrollbar-free pills (shared hudHtml module; video + capture HUDs; lucide icon buttons, pause/resume/restart/discard/finish, drag region, Ctrl+Alt+P kept). Countdown moved out of the page into per-display native overlays via new video.countdown IPC (main window minimizes, frameless transparent always-on-top overlays w/ Esc-to-cancel globalShortcut, window restored on finish/discard; in-page countdown kept as fallback). Capture page card column centered. Fixed pre-existing video:control IPC listener leak (pause immediately resumed). backgroundThrottling:false on main window.
- Why: user-requested UI changes; verified in real Electron E2E (recording starts with no overlay in frame, HUD pause works, window restore). Esc-cancel implemented but unverifiable here (globalShortcut doesn't fire in this environment). Installer rebuilt: release/Kraeon Setup 0.1.0.exe (~160MB).

## 2026-12-01 18:20 - Devin
- Files: src/main/index.ts, src/renderer/src/pages/Settings.tsx
- What: About page showed Electron's version in dev; now reads package.json version (packaged builds use app.getVersion()). Removed duplicated "Source code:" wording. Rebuilt installer.
- Why: review of the licensing change.

## 2026-12-01 18:10 - Devin
- Files: LICENSE, TRADEMARKS.md, THIRD_PARTY_NOTICES.txt, scripts/gen-notices.mjs, package.json, build/installer.nsh, src/main/server/index.ts, src/main/index.ts, src/preload/index.{ts,d.ts}, src/renderer/src/pages/{Settings,Capture}.tsx, tests/legal.test.ts, AGENTS.md, .artifacts/legal/about.png, .artifacts/e2e-phase7.mjs, .artifacts/shots-phase7.mjs
- What: AGPL-3.0-or-later licensing (LICENSE verbatim from gnu.org, Wolfloop Technology copyright, TRADEMARKS.md), third-party notices generator (npm ls --omit=dev --all + electron/fontsource = 268 pkgs), NSIS license page + legal files in resources/legal, unauthenticated /legal/{license,notices,trademarks} routes (+tests), Settings "About" sub-nav section (version/copyright/AGPL sentence/doc links/source line), Capture page extension folder + zip download, electron-builder packaging (icon, NSIS per-user, asarUnpack natives, extraResources), --kraeon-user-data/KRAEON_USER_DATA override, dev script strips ELECTRON_RUN_AS_NODE.
- Why: phase 7 polish + Windows installer + legal compliance; silent install/uninstall smoke test passed on temp userData; installer at release/Kraeon Setup 0.1.0.exe (~160MB, unsigned - SmartScreen warns).




## 2026-12-01 17:40 - Devin
- Files: build/ (icon + installer.nsh), scripts/{dev,render-icons}.mjs, package.json (electron-builder config), renderer polish (Settings sub-nav, video player, analytics chart), src/shared/exportHtml.ts, AGENTS.md
- What: Phase 7 - UI polish pass, share/export HTML matched to the Reader, daily analytics chart, app icon, Windows NSIS installer (release/Kraeon Setup 0.1.0.exe), test-data override flag; final gate: typecheck, lint (0 errors), 75/75 tests.
- Why: final phase of the Kraeon build.

## 2026-12-01 13:30 - Devin

- Files: src/main/{sso,audit}.ts, src/main/server/routes/{sso,scim,gdpr,public,auth,index}.ts, src/renderer/src/components/{SecurityPanel,ShareDialog}.tsx, src/renderer/src/pages/{AuditLog,Privacy,Login,Settings}.tsx, src/renderer/src/App.tsx, extension/src/{guideme,background,popup}.ts, extension/{manifest.json,popup.html}, scripts/build-extension.mjs, tests/phase6.test.ts, .artifacts/e2e-phase6.mjs

- What: Phase 6 - Google OIDC SSO (PKCE, jose JWKS id_token validation, nonce/aud/exp/verified-email/allowed-domains, JIT provisioning + link-by-email), SAML 2.0 SP (node-saml, signed assertions required, metadata endpoint, ACS, group->workspace map), Require-SSO enforcement w/ owner break-glass, SCIM 2.0 (/scim/v2 Users+Groups+ServiceProviderConfig+Schemas+ResourceTypes, filter/pagination/Okta+Entra PATCH, bearer token hashed), audit log (actor/action/entity/data_json) + admin page w/ filters + CSV + retention, GDPR (my-data export, re-auth self-delete w/ audit anonymization, admin delete, typed-confirm delete-all, Privacy & Compliance page), pins (glob URL patterns, share-dialog + settings UI), extension Guide Me (selector->text->screenshot fallbacks, cobalt ring + shadow-DOM card, auto-advance, cross-page resume, decision path choice, share-page postMessage handshake, run-for-me w/ confirm+Stop+sensitive-field pauses), pin badge + launcher.

- Why: Phase 6 handoff; 75/75 tests incl. real signed SAML via lib's own signXml + jose-keyed Google tokens; Playwright extension E2E verified on live multi-page site.





## 2026-11-30 15:55 - Devin

- Files: src/main/server/perm.ts, src/main/server/routes/{public,admin,webhooks,apiV1}.ts, src/main/server/openapi.ts, src/main/webhooks.ts, src/main/integrations.ts, src/main/publish.ts, src/main/server/{index.ts,routes/guides.ts,routes/auth.ts}, src/main/db/migrations.ts, src/main/index.ts, src/preload/index.ts(+d.ts), src/shared/exportHtml.ts, src/renderer/src/components/{ShareDialog,SettingsSharing}.tsx, src/renderer/src/pages/{Analytics,InviteAccept,OrgAdmin,Settings,Editor,Reader}.tsx, src/renderer/src/App.tsx, src/renderer/src/styles/app.css, tests/phase5.test.ts, .artifacts/e2e-phase5.mjs

- What: Phase 5 — public share links (/s/:token server-rendered, nonce-CSP branch chooser, flattened-only images), /embed/:token framable pages, publish-to-folder static site, view analytics (beacon + SVG chart page), /api/v1 REST API + krn_ tokens + rate limit + OpenAPI, webhooks (HMAC-SHA256, persisted retry queue, delivery log, test send), Notion/Confluence push (safeStorage tokens, mocked-tested), Team LAN mode (0.0.0.0 bind), invite links (7-day single-use), member/org admin, per-guide access overrides w/ centralized perm.ts, login rate limiting.

- Why: phase 5 sharing/team features; verified 68/68 tests + real-Electron E2E incl. LAN-fetched share page.

## 2026-11-30 15:05 - Devin

- Files: src/shared/exportHtml.ts, src/shared/sceneDetect.ts, src/shared/types.ts, src/main/db/migrations.ts (v6), src/main/server/routes/videos.ts, src/main/server/routes/capture.ts, src/main/server/index.ts, src/main/video.ts, src/main/index.ts, src/preload/index.ts, src/preload/index.d.ts, src/renderer/src/lib/{exports,gif,gifWorker,slideshow,compose,recorder,download,gifenc.d.ts}.ts, src/renderer/src/components/{ExportMenu,VideoSection}.tsx, src/renderer/src/pages/{VideoPlayer,Capture,Editor,Reader,Settings}.tsx, src/renderer/src/components/AnnotationEditor.tsx, src/renderer/src/api/client.ts, tests/export.test.ts

- What: Phase 4 — video recording (getDisplayMedia+desktopCapturer sources, mic/system audio, countdown, MediaRecorder chunks streamed to disk, content-protected HUD + Ctrl+Alt+P, videos table, library, player with non-destructive trim/rename/delete), steps-from-video (frame grab, scene-change detection with candidate strip, external import), capture-session side-video with per-step video_ms, all export formats (PDF via printToPDF, standalone HTML, Markdown/Screenshots zips via fflate, GIF via gifenc worker, slideshow MP4 via WebCodecs+mp4-muxer, Magic Copy), shared pure exportHtml renderer, pending-PII export gate, export menu in editor+reader, export settings. Carry-overs: annotation Fit fills container, text size scales with image (2.5% h, min 16px).

- Why: Phase 4 handoff.



## 2026-11-30 14:40 - Devin (Phase 3 rework: real redaction, PII queue, annotator overlay)

- Files: src/shared/redact.ts (new pixel ops), src/shared/{pii,types}.ts, src/main/db/migrations.ts (m5: steps.pii_status), src/main/db/repo/steps.ts, src/main/server/routes/{capture,images,steps}.ts, src/renderer/src/{lib/annotate,lib/piiQueue,lib/ocr,components/PiiScanner,components/AnnotationEditor,components/ClickMarker,components/StepImage,pages/Editor,App,styles/app.css}, tests/{redact.test.ts,helpers/png.ts}

- What: fixed flattened variant never uploading (api() defaulted to GET with a body) and rebuilt privacy baking on shared RGBA ops — pixelate blocks >= max(12px, rh/2) + ink wash, redact opaque; added steps.pii_status (pending/clean/blurred) + pii-pending endpoints, app-level PiiScanner queue (15s poll, mounted on all authed routes) and publish gate that scans first; annotation editor is now a full-focus overlay with labelled tools, swatches, stroke + zoom controls; branch rail rejoin/end drawn as SVG; annotation overlay positioning fixed (explicit left/top/100%); callout offset toward emptier space; fixed upload() POST too.

- Why: lead review found reader still showed PII (flattened upload silently failed) and UX gaps; OCR-over-flattened test proves blur is unrecoverable.



## 2026-11-30 14:15 - Devin (Phase 3 + Phase 2 marker fixes)

- Files: src/shared/{zoom,annotations,pii}.ts, src/shared/types.ts, src/main/db/migrations.ts (m4: step_branches + steps.crop_json), src/main/db/repo/{branches,steps}.ts, src/main/server/routes/{branches,images,steps,capture}.ts, src/renderer/src/{components/StepImage,components/ClickMarker,components/AnnotationEditor,components/StepCallout,lib/annotate,lib/ocr,api/client,pages/Editor,pages/Reader,pages/Settings,styles/app.css}, extension/src/{content,background}.ts, tests/{branches,flattened,ocr,pii,zoom}.test.ts, tests/fixtures/pii.png, src/renderer/public/tess/ (bundled OCR assets), package.json

- What: Phase 2 fixes A-E (fraction-based click projection dpr-independent; zoomed crop renders; HUD/record skipped on Kraeon origin; stale capture session validated on startup) + Phase 3: react-konva annotation editor (arrow/rect/ellipse/highlight/text/pen/callout/blur/redact/crop, undo/redo, normalized coords); flattened image variant with blur/redact baked (viewers get flattened, 403 on original); offline tesseract.js PII detection (email/phone/card/SSN/IPv4/IBAN/secrets) with "Detect sensitive data" proposals + "Auto-blur sensitive data on capture" setting (default on); branching workflows (decision-owned branches A-Z, container-scoped positions, rail diagram with colored lanes + A1/A2 callouts, reader path choice + show-all toggle, capture-into-branch).

- Why: Phase 3 of Kraeon build per lead handoff. Extension E2E re-run at deviceScaleFactor 1.25 verifies marker within ~1px of expected position.



## 2026-11-30 13:55 - Devin (Phase 2 capture)

- Files: src/shared/{stepText,zoom}.ts + types, src/main/server/routes/capture.ts, src/main/db/repo/capture.ts + migration 3, extension/ (MV3, esbuild), src/main/capture/, src/preload, renderer Capture/Settings/StepImage/ClickMarker, tests/{stepText,zoom,capture}.test.ts, scripts/{serve.ts,build-extension.mjs}, electron.vite.config.ts, package.json

- What: browser + desktop capture — pairing codes → capture tokens, capture_sessions lifecycle, rule-based step titles, auto-zoom (non-destructive), MV3 extension (popup/content/HUD/queue), uiohook desktop capture with window titles, screenshots, always-on-top HUD, Ctrl+Alt+P, capture into existing/new guides. Phase 1 fixes folded in: per-guide-revision step bump (migration 2, revised_in_guide_rev) + images constrained to card width.

- Why: Phase 2 of Kraeon build per lead handoff. Extension uses storage.local + a Port for content→SW messaging (storage.session unreadable in content scripts; one-shot sendMessage dropped on SW startup); captureVisibleTab spaced ≥550ms (Chrome rate limit) and passed the event tab's windowId.



## 2026-11-30 13:15 - Devin (Phase 1 verification fixes)

- Files: src/main/db/sqlite.ts (new), src/main/db/index.ts, repo cast fixes in db/repo/*.ts, vitest.config.ts, package.json (playwright dev dep)

- What: loaded node:sqlite via createRequire shim so vite/vitest/rollup don't resolve it statically; added `as unknown` casts for node:sqlite row types; verified typecheck/lint/6 tests/build all pass; Electron 35.7.5 boots (bundled Node 22.16.0), DB + server OK; headless screenshots under .artifacts/phase1/.

- Why: Phase 1 verification pass per lead handoff. Note: ELECTRON_RUN_AS_NODE=1 was set in the environment and had to be unset for Electron to launch.



## 2026-11-30 12:00 - Devin (Phase 1 foundation)

- Files: entire scaffold — package.json, electron.vite.config.ts, tsconfigs, eslint/prettier, vitest, src/{main,preload,renderer,shared}, tests/, .gitignore

- What: Electron (electron-vite + React 18 + TS) app; node:sqlite DB with full schema + PRAGMA user_version migrations; Fastify server on 127.0.0.1:47821 (SPA + REST); scrypt auth + sessions + org/workspace roles; workspaces, guides CRUD, steps (dnd-kit reorder, TipTap body, image upload); Drafting Set UI tokens/components per DESIGN.md.

- Why: Phase 1 of Kraeon build per lead handoff.

