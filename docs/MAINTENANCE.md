# Notebook Assistant — Architecture & Protocol Maintenance Guide

## 1. Architecture Overview

- **Single unified entrypoint**: `src/index.ts` -> `dist/index.js` (`bin: notebook-assistant`), exposing library exports, CLI commands (`src/cli/index.ts`), and `notebook-assistant mcp` (`src/mcp/server.ts`).
- **Encrypted auth & transport**:
  - `src/core/auth/cookie-store.ts`: AES-256-GCM encrypted `cookies.enc.json` wrapped with DPAPI (`master.key`) and serialized via `withFileLock("cookies-file")`.
  - `src/core/auth/cdp-browser.ts`: Two-phase clean login on local Chrome/Edge + silent headless `browser-profile/` refresh checking `window.WIZ_global_data?.SNlM0e` on `notebooklm.google.com`.
  - `src/core/auth/rotate.ts`: Calls `accounts.google.com/RotateCookies` under `rotate-cookies.lock`. `BrowserHttpClient` sends only `accounts.google.com`-matching cookies so host-only `OSID` cookies on `notebooklm.google.com` are never leaked cross-host.
  - `src/core/transport/http-client.ts`: `Impit` (`browser: "chrome"`) with native `fetch` fallback.
- **Protocol layer (`src/core/protocol/`)**:
  - `wiz-bootstrap.ts`: Fetches `https://notebooklm.google.com/`, extracts `WIZ_global_data` (`SNlM0e`, `cfb2h`, `FdrFJe`, `TuX5cc`, `S06Grb`) and JS bundle URLs.
  - `schema-sync.ts`: Caches `NotebookSchema` per `cfb2h` build label in `schema-cache.json` and merges optional `schema-overrides.json`.
  - `batchexecute.ts`: Shared `batchexecute` RPC caller and chunked `)]}'` response parser (`wrb.fr` error `[16]` -> `AuthRequiredError`).
  - `notebook-rpc.ts`: Typed RPC wrappers for notebooks, sources, `GenerateFreeFormStreamed` query (`Y0vGub`), Fast/Deep Research, Studio artifacts, Mind Maps, Notes, and Sharing.
