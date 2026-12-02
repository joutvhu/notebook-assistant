# Notebook Assistant — Architecture & Protocol Maintenance Guide

This guide documents how `notebook-assistant` communicates with Google Gemini Notebook (`notebook.google.com`), which protocol invariants must be preserved, and how to use `scripts/dev-probe/` to diagnose protocol drift when Google deploys new `boq_labs-tailwind-frontend_*` builds.

---

## 1. Architecture & Entrypoints

```text
Unified Entrypoint: src/index.ts -> dist/index.js (bin: `notebook-assistant`)
  ├── Library exports (`import ... from "notebook-assistant"`)
  ├── CLI (`src/cli/index.ts`)
  └── MCP stdio subcommand (`notebook-assistant mcp` -> `src/mcp/server.ts`, `src/mcp/format.ts`)
  │
  ▼
NotebookAssistantClient (`src/core/client.ts`)
  ├── Auth & Session Security (`src/core/auth/`):
  │     ├── cookie-store.ts  — AES-256-GCM encrypted cookies; master key DPAPI-wrapped on Windows
  │     ├── cdp-browser.ts   — Clean 2-phase Chrome/Edge login -> headless CDP cookie extraction
  │     ├── sapisid.ts       — SAPISIDHASH / SAPISID1PHASH / SAPISID3PHASH header builder
  │     └── rotate.ts        — `accounts.google.com/RotateCookies` under advisory file lock
  ├── Transport (`src/core/transport/`):
  │     ├── http-client.ts   — `Impit` (`browser: "chrome"`) with native `fetch` fallback
  │     └── lock.ts          — Cross-process advisory locks (`rotate-cookies`, `browser-refresh`, `cookies-file`, `notebooks-store`)
  ├── Media & Artifact Downloads (`src/core/media/`):
  │     └── media-download.ts — Manual-redirect downloader for Studio media & text/HTML/JSON artifacts
  ├── Local Store (`src/core/sessions/`):
  │     └── local-store.ts   — Per-account notebook alias & `lastConversationId` persistence
  └── Protocol Layer (`src/core/protocol/`):
        ├── wiz-bootstrap.ts — `GET https://notebook.google.com/` -> `window.WIZ_global_data` + `/_/js/` bundle URLs
        ├── schema-sync.ts   — Auto-syncs RPC IDs, WIZ keys, `batchExecutePath`, and `queryPath` keyed by `cfb2h`
        ├── batchexecute.ts  — Shared `batchexecute` RPC caller & `)]}'` chunked response parser
        └── notebook-rpc.ts  — Typed RPC wrappers for notebooks, sources, streaming query, research, studio, notes, sharing
```

### Critical Protocol Invariants

- **Canonical origin `https://notebook.google.com`**: `notebooklm.google.com` redirects (`301`) to `notebook.google.com`. All HTTP requests, `Origin`, `Referer`, and CDP targets must use `https://notebook.google.com`.
- **Cross-host cookie isolation**: `OSID` / `__Secure-OSID` are host-scoped to `notebook.google.com` / `notebooklm.google.com`. `CookieStore.getCookieHeader("https://accounts.google.com/RotateCookies")` excludes them automatically so `RotateCookies` never leaks host-scoped cookies cross-host.
- **Bundle anchor extraction (`src/core/protocol/schema-sync.ts`)**:
  - Main bundle module is `m=_b` (`orderBundleUrls` puts `m=_b` first).
  - `extractRpcIdsFromBundle` anchors on `/LabsTailwindOrchestrationService.<Method>` and `/LabsTailwindSharingService.<Method>`, reading `{Eb:"<rpcId>",...}` and mapping bundle method names via `BUNDLE_METHOD_TO_RPC_KEY`.
  - `extractWizKeysFromBundle` matches `.configure(<fn>(_.ve("<at>")),<fn>(_.ve("<gaiaId>")))`, `_.ue(_.ve("<buildLabel>"),"")`, `setParam("f.sid",...)`, and `get languageCode()`.
  - `extractQueryPathFromBundle` joins `Im6cmf` (`/_/LabsTailwindUi`) with `/google.internal.labs.tailwind.orchestration.v1.LabsTailwindOrchestrationService/GenerateFreeFormStreamed`.

---

## 2. Development Diagnostics (`scripts/dev-probe/`)

> **Development-only:** All probe outputs are written exclusively under `tmp/dev-probe/` (git-ignored) and automatically redacted via `scripts/dev-probe/redact.mjs` before touching disk. Production files under `%LOCALAPPDATA%\notebook-assistant\` are never modified by probe runs.

### Available npm Scripts

```powershell
npm run probe:bundle                   # Check live notebook.google.com JS bundles against BASELINE_*
npm run probe:live -- --rotate         # 5-layer isolated read-only smoke test
npm run probe:har -- capture.har       # Analyze a .har file or cdp-recorder capture dir
npm run probe:cdp -- open --analyze    # Clone profile -> record sanitized CDP traffic
npm run probe:cdp -- inspect-ui        # Snapshot visible NotebookLM DOM into ui-tree.json
```

### Subcommands & Output Structure

1. **`doctor.mjs bundle [live|<file.js>|<file.har>|<captureDir>]`**
   - Audits extractor coverage for `rpcids`, `wizKeys`, and `queryPath`.
   - Lists newly discovered RPCs/services not yet in `BASELINE_RPCIDS`.
   - Automatically writes anchor snippets into `tmp/dev-probe/snippets/<ts>-<category>.txt` whenever a category reports `MISSED` (or always with `--snippets`).
2. **`doctor.mjs har <path>`**
   - Normalizes browser `.har` exports or `cdp-recorder` directories (`capture.json`).
   - Inspects bootstrap `WIZ_global_data`, decodes `batchexecute` RPCs and `wrb.fr` error tuples, parses `GenerateFreeFormStreamed` responses, and flags anomalies (`UNKNOWN_BATCHEXECUTE_RPC`, `BATCHEXECUTE_WRB_ERROR`, HTTP errors).
3. **`doctor.mjs live [--account <n>] [--rotate] [--no-recover]`**
   - Copies encrypted cookies (`cookies.enc.json`, `master.key`, `schema-overrides.json`) and clones `browser-profile/` into `tmp/dev-probe/live-home/` with `NOTEBOOK_ASSISTANT_HOME` pointed there.
   - Runs 5 strictly read-only layers: `cookies` → `bootstrap` → `bundleSync` → `listNotebooks` → `getNotebook`.
4. **`cdp-recorder.mjs <open|inspect-ui|diff-ui|probe>`**
   - Clones `browser-profile/` into `tmp/dev-probe/browser-profile/` before launching Chrome/Edge with `--remote-debugging-port=0`.
   - Captures sanitized network entries into `tmp/dev-probe/captures/<timestamp>/capture.json` and optionally runs `har-analyzer.mjs`.
