# Notebook Assistant — Architecture & Protocol Maintenance Guide

## 1. Architecture Overview

- **Single unified entrypoint**: `src/index.ts` -> `dist/index.js` (`bin: notebook-assistant`), exposing library exports, CLI commands (`src/cli/index.ts`), and `notebook-assistant mcp` (`src/mcp/server.ts`).
- **Encrypted auth & transport**:
  - `src/core/auth/cookie-store.ts`: AES-256-GCM encrypted `cookies.enc.json` wrapped with DPAPI (`master.key`) and serialized via `withFileLock("cookies-file")`.
  - `src/core/auth/cdp-browser.ts`: Two-phase clean login on local Chrome/Edge + silent headless `browser-profile/` refresh checking `window.WIZ_global_data?.SNlM0e` on `notebook.google.com`.
  - `src/core/auth/rotate.ts`: Calls `accounts.google.com/RotateCookies` under `rotate-cookies.lock`. `BrowserHttpClient` sends only `accounts.google.com`-matching cookies so host-only `OSID` cookies on `notebook.google.com` are never leaked cross-host.
  - `src/core/transport/http-client.ts`: `Impit` (`browser: "chrome"`) with native `fetch` fallback.
- **Protocol layer (`src/core/protocol/`)**:
  - `wiz-bootstrap.ts`: Fetches `https://notebook.google.com/`, extracts `WIZ_global_data` (`SNlM0e`, `cfb2h`, `FdrFJe`, `TuX5cc`, `S06Grb`) and JS bundle URLs.
  - `schema-sync.ts`: Caches `NotebookSchema` per `cfb2h` build label in `schema-cache.json` and merges optional `schema-overrides.json`.
  - `batchexecute.ts`: Shared `batchexecute` RPC caller and chunked `)]}'` response parser (`wrb.fr` error `[16]` -> `AuthRequiredError`, numeric error tuples -> `NotebookRpcError`).
  - `notebook-rpc.ts`: Typed RPC wrappers for notebooks, sources, `GenerateFreeFormStreamed` query (`Y0vGub`), Fast/Deep Research, Studio artifacts, Mind Maps, Notes, and Sharing.
  - **Verified wire-format notes**:
    - `StudioDelete` (`V5N4be`) takes `[[2], artifactId]` (do not pass `notebookId` in slot 2).
    - `StudioStatus` (`gArtLc`) shares `typeCode = 4` across `flashcards` (`1`), `quiz` (`2`), and `mind_map` (`4`), distinguished by `item[9][1][0]` (`resolveStudioArtifactType`).
    - Saved mind maps created via `CreateNote` (`CYK0Xb`) are returned by `StudioStatus` (`typeCode = 4, variant = 4`) in current builds rather than `GetNotes` (`cFji9`); `client.listMindMaps()` merges both sources.

## 2. Development Diagnostics (`scripts/dev-probe/`)

`scripts/dev-probe/` is a development-only diagnostic and protocol-debugging toolkit. It imports compiled helpers from `dist/index.js`, so always run `npm run build` after modifying `src/` before running any probe script.

### Safety & Isolation Guarantees

- **Write boundary**: All outputs (`reports/`, `snippets/`, `captures/`, `browser-profile/`, `live-home/`) are strictly confined to `tmp/dev-probe/`. Passing `--out` or `--snippets-dir` outside `tmp/dev-probe/` is rejected.
- **Secret redaction**: Cookies, `Authorization: SAPISIDHASH ...`, `SNlM0e` / `at`, `FdrFJe` / `f.sid`, `d2zJAe` / API keys, and `PI9WOb` tokens are automatically masked before writing reports, snippets, or captures.
- **Profile & cookie isolation**:
  - `doctor.mjs live` copies `cookies.enc.json`, `master.key`, `schema-overrides.json`, and `browser-profile/` into `tmp/dev-probe/live-home/` and overrides `NOTEBOOK_ASSISTANT_HOME` so live tests never mutate your production store.
  - `cdp-recorder.mjs` always clones `browser-profile/` into `tmp/dev-probe/browser-profile/<timestamp>/` (skipping lock and cache files) before launching Chrome/Edge with `--remote-debugging-port=0`.

### `doctor.mjs` — Bundle, HAR/Capture & Live Smoke Checks

```powershell
node scripts/dev-probe/doctor.mjs --help
```

1. **`bundle` — Check extractor coverage against live or captured JS bundles**
   ```powershell
   # Check live https://notebook.google.com/ bundles
   node scripts/dev-probe/doctor.mjs bundle

   # Check a local .js file, .har file, or cdp-recorder capture directory
   node scripts/dev-probe/doctor.mjs bundle tmp/dev-probe/captures/<timestamp> --snippets
   ```
   - Compares extracted RPC IDs, WIZ keys, and `GenerateFreeFormStreamed` path against `BASELINE_*`.
   - Automatically writes redacted anchor snippets to `tmp/dev-probe/snippets/` whenever any category is `MISSED` (or always if `--snippets` is passed).
   - Lists newly discovered RPC names/IDs and services not yet in `BASELINE_RPCIDS`.

2. **`har` — Analyze a `.har` export or `cdp-recorder` capture directory**
   ```powershell
   node scripts/dev-probe/doctor.mjs har path/to/notebook.har
   node scripts/dev-probe/doctor.mjs har tmp/dev-probe/captures/<timestamp> --json
   ```
   - Summarizes bootstrap HTML (`WIZ_global_data` fields), JS bundle coverage, `batchexecute` RPC calls, and `GenerateFreeFormStreamed` responses.
   - Flags anomalies such as `UNKNOWN_BATCHEXECUTE_RPC`, `BATCHEXECUTE_WRB_ERROR`, `BATCHEXECUTE_HTTP_ERROR`, `QUERY_PARSE_ERROR`, and `QUERY_HTTP_ERROR`.

3. **`live` — 5-layer isolated read-only smoke check**
   ```powershell
   node scripts/dev-probe/doctor.mjs live
   node scripts/dev-probe/doctor.mjs live --rotate --account 0
   node scripts/dev-probe/doctor.mjs live --no-recover --json
   ```
   - Runs sequentially: `cookies` -> `bootstrap` -> `bundleSync` -> `listNotebooks` -> `getNotebook` (first notebook).
   - Common flags: `--account <n>`, `--rotate` (force `RotateCookies`), `--no-recover` (skip Tier 2 headless profile refresh), `--out <path>`, `--json`.

### `cdp-recorder.mjs` — Sanitized Traffic & UI Snapshot Capture

```powershell
node scripts/dev-probe/cdp-recorder.mjs --help
```

1. **`open` — Launch cloned Chrome/Edge and record sanitized network traffic**
   ```powershell
   # Record for 30 seconds (or omit --duration and close browser / Ctrl+C to finish)
   node scripts/dev-probe/cdp-recorder.mjs open --duration 30 --analyze

   # Target a specific notebook URL
   node scripts/dev-probe/cdp-recorder.mjs open --url "https://notebook.google.com/notebook/<uuid>" --analyze
   ```
   - Saves `tmp/dev-probe/captures/<timestamp>/capture.json` and (with `--analyze`) runs `har` analysis to `tmp/dev-probe/reports/`.

2. **`inspect-ui` & `diff-ui` — Snapshot and compare visible NotebookLM UI controls**
   ```powershell
   # Capture ui-tree.json (+ optional screenshot.png)
   node scripts/dev-probe/cdp-recorder.mjs inspect-ui --url "https://notebook.google.com/notebook/<uuid>" --screenshot

   # Compare against a previous snapshot
   node scripts/dev-probe/cdp-recorder.mjs inspect-ui --diff tmp/dev-probe/captures/<prev>/ui-tree.json
   node scripts/dev-probe/cdp-recorder.mjs diff-ui <prev/ui-tree.json> <next/ui-tree.json>
   ```

3. **`probe` — Automate a simple click/prompt interaction and analyze the traffic**
   ```powershell
   node scripts/dev-probe/cdp-recorder.mjs probe --url "https://notebook.google.com/notebook/<uuid>" --prompt "Summarize key points" --timeout-ms 10000
   ```
   - Automatically runs capture analysis unless `--no-analyze` is passed.
   - Common flags: `--account <n>`, `--browser auto|chrome|edge`, `--profile <dir>`, `--wait-ms <ms>`, `--click <selector-or-label>`, `--out <dir>`, `--json`.

### Output Layout (`tmp/dev-probe/`)

| Path | Contents |
|---|---|
| `tmp/dev-probe/reports/` | Sanitized JSON reports (`bundle-*.json`, `har-*.json`, `live-*.json`) |
| `tmp/dev-probe/snippets/` | Redacted JS bundle slices around anchor patterns when extractors miss or `--snippets` is set |
| `tmp/dev-probe/captures/<ts>/` | `capture.json`, `ui-tree.json`, `ui-diff.json`, `screenshot.png` |
| `tmp/dev-probe/browser-profile/` | Cloned Chrome/Edge profiles used by `cdp-recorder.mjs` |
| `tmp/dev-probe/live-home/` | Isolated `NOTEBOOK_ASSISTANT_HOME` copy used by `doctor.mjs live` |

### Typical Protocol-Drift Troubleshooting Workflow

1. Run `npm run build` and `node scripts/dev-probe/doctor.mjs bundle` to check if Google changed `WIZ_global_data` keys, `queryPath`, or RPC IDs.
2. Run `node scripts/dev-probe/doctor.mjs live --rotate` to verify authentication, bootstrap, bundle sync, and basic RPC calls in isolation.
3. For failing RPC payloads (such as changed parameter tuples or new enum variants), run `node scripts/dev-probe/cdp-recorder.mjs open --url "https://notebook.google.com/notebook/<uuid>" --analyze`, perform the action manually in the browser, and inspect `tmp/dev-probe/captures/<ts>/capture.json` + `tmp/dev-probe/reports/har-<ts>.json`.
4. Test temporary RPC/WIZ overrides via `<dataDir>/schema-overrides.json` before updating `src/core/protocol/schema-sync.ts` or `src/core/protocol/notebook-rpc.ts`, then verify with `npm test` and `npx tsc --noEmit`.
