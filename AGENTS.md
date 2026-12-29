# AGENTS.md

VOITH TURBO — Precision Metrology OS: static, vanilla-JS PWA (pt-BR) for industrial metrology/calibration management. Deployed to GitHub Pages from `main`. No `package.json`, bundler, test suite, or local build step.

## Architecture: edit the right file
- `index.html` is the real application: self-contained inline CSS (`#voith-tailwind-css`, `#voith-cockpit-css`) and inline JS sections marked `/* === utils.js === */`, `db.js`, `cloud.js`, `views.js`, `app.js`. Load order matters; core exposes `window.VoithDB`, `window.VoithCloud`, and global UI functions.
- After inline core, `index.html` loads `modules/*.js` with `defer` in this order: `voith-upgrade-suite.js` (defines `window.VoithCore` + `window.VoithUpgrade`), `voith-visual-pro.js`, `voith-inventory-pro.js`, `voith-requests.js`, `voith-realtime.js`, `voith-full-backup.js`. They are classic IIFEs that patch UI via DOM injection/MutationObserver and call globals. Boot waits for `VoithUpgrade` before calling `VoithUpgrade.init(...)`.
- `js/`, `css/`, `assets/`, and the old `modules/voith-mod-{admin,importer,ops}.js` were removed as unreferenced/stale duplicates; do not recreate or sync them.
- `solicitar.html` is a standalone public request form writing directly to Supabase table `voith_instrument_requests`; `atualizar.html` is the standalone OTA download page reading `version.json` + GitHub Releases. Neither loads core modules.
- `#voith-tailwind-css` is a hand-maintained offline Tailwind utility subset, not a Tailwind build. New utility classes silently do nothing unless the rule exists there (use existing classes or inline CSS). UI text/comments/changelogs are Brazilian Portuguese; keep that language. Icons are inline SVG symbols (`#i-*`), no icon CDN.

## Backend / data gotchas
- Hardcoded Supabase config lives in frozen `window.VOITH_CONFIG` at the top of `index.html` (same public publishable key duplicated in `solicitar.html` and workflows). There is no dev/staging backend; manual UI actions mutate production data.
- Reads: `POST /rest/v1/rpc/voith_load_state` (prefetched at top of `index.html`). Mutations: `POST /rest/v1/rpc/voith_rpc` with body `{ payload: {...} }` via `VoithCloud.callRpc` / `saveDelta` / `saveFull` (actions include `login`, `validate_token`, `save_delta`, `save_full`, `save_custody_receipt`, `publish_release`, `list_users`, ...). `voith-requests.js` also uses RPC `voith_manage_request` and direct PostgREST calls to `voith_instrument_requests` / `voith_panel_settings`.
- Supabase schema/migrations are not in this repo. Local state/outbox/session use `localStorage` (`voith_*` keys); `voith-realtime.js` uses a raw WebSocket to Supabase Realtime with polling fallbacks.

## Deploy & automation (push to `main` = release)
- `deploy-pages.yml` copies repo to `_site`, minifies every `modules/*.js` and inline `<style>`/`<script>` in `index.html` with ephemeral esbuild, and rewrites module `?v=<sha>` + `sw.js` `CACHE_VERSION` in the artifact only. Do not hand-minify or manually edit cache params in committed files.
- `auto-ota.yml` runs on every push to `main` (except `.github/**`, `README.md`, and `chore(ota):` commits): sends the diff to Gemini, publishes a pt-BR user-facing changelog via `voith_rpc` `publish_release`, accumulates same-day changelog/version in `.github/ota-state.json` (otherwise bumps patch), then rewrites `APP_VERSION` in `index.html`, `<input id="otaPubVersion" ... value="...">`, and `ota-state.json`, commits as Voith OTA Bot, and deploys. Keep those patterns regex-compatible; don't hand-bump `APP_VERSION`. Avoid pushing WIP to `main`.
- `sync-and-cache-bust.yml` rewrites `?v=` hashes in `index.html`, commits with `[skip ci]`, and syncs `index.html` + `modules/` into the companion repo `carvpab/voith-metrologia-app/www` (requires `APP_SYNC_TOKEN`).
- `version.json` (`webVersion`/`nativeVersion`) drives Android/Windows OTA via `atualizar.html` and GitHub Releases; it is independent from `APP_VERSION` (16.x) in `index.html`.
- `sw.js` is the offline-first service worker (network-first; the 2.2s timeout only falls back to cache when cache already exists, otherwise waits for the network; never intercepts Supabase/GitHub/QR/QuickChart). Add new offline-critical files to `APP_SHELL`. It registers only over http(s); preview via a local static server (not `file://`) and hard-reload/clear site data to bypass cached responses. Committed `CACHE_VERSION` is replaced at deploy time.
- Expect bot commits on `main` after pushes (`chore(ota): ...`, `chore: quebra cache automatica ...`); pull/rebase before starting.

## Validation
- No npm scripts or local test/lint config. CI gate is `.github/workflows/validate-js.yml` (Node 20): `node --check` on `sw.js` + all `modules/*.js`, plus `vm.Script` parse of inline `<script>` blocks in `index.html` and `solicitar.html`. It does NOT check `atualizar.html`.
- Mirror locally (PowerShell):
  ```powershell
  Get-ChildItem sw.js, modules/*.js | ForEach-Object { node --check $_.FullName }
  node -e "const fs=require('fs'),vm=require('vm');for(const f of ['index.html','solicitar.html']){const h=fs.readFileSync(f,'utf8');const re=/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;let m,i=0;while((m=re.exec(h))){if(m[1].trim())new vm.Script(m[1],{filename:f+'#'+(++i)})}console.log('OK',f)}"
  ```
- For `atualizar.html` edits, check their scripts manually since CI skips them. For manual testing, serve repo root over local HTTP and prefer read-only flows; mutations hit production Supabase.
