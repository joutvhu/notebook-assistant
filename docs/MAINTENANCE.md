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
  - `batchexecute.ts`: Shared `batchexecute` RPC caller and chunked `)]}'` response parser (`wrb.fr` error `[16]` -> `AuthRequiredError`).
  - `notebook-rpc.ts`: Typed RPC wrappers for notebooks, sources, `GenerateFreeFormStreamed` query (`Y0vGub`), Fast/Deep Research, Studio artifacts, Mind Maps, Notes, and Sharing.

## 2. Development Diagnostics (`scripts/dev-probe/`)

- `node scripts/dev-probe/doctor.mjs bundle [live|<file.js>|<file.har>|<captureDir>]` — validates live or captured `notebook.google.com` JS bundles against `BASELINE_RPCIDS`, `BASELINE_WIZ_KEYS`, and `BASELINE_QUERY_PATH`, listing newly discovered RPCs/services and writing anchor snippets on misses.
- `node scripts/dev-probe/doctor.mjs har <path>` — analyzes `.har` files or `cdp-recorder` capture directories with secret redaction.
- `node scripts/dev-probe/doctor.mjs live` — runs an isolated 5-layer read-only check (`cookies` -> `bootstrap` -> `bundleSync` -> `listNotebooks` -> `getNotebook`) under `tmp/dev-probe/live-home/`.
- `node scripts/dev-probe/cdp-recorder.mjs <open|inspect-ui|diff-ui|probe>` — captures sanitized browser traffic and DOM snapshots from `https://notebook.google.com/` into `tmp/dev-probe/captures/`.

