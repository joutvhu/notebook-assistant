# Repository Guidelines for AI Agents

## Architecture Invariants

- **Single unified entrypoint:** Keep `src/index.ts` -> `dist/index.js` as the sole entrypoint for library exports, the CLI (`notebook-assistant`), and the MCP stdio server (`notebook-assistant mcp`). Do not split CLI and MCP into separate binaries.
- **Canonical origin:** Use `https://notebook.google.com` as the canonical base URL, `Origin`, and `Referer` (`notebooklm.google.com` redirects 301).
- **Version source of truth:** Never hardcode version strings in `src/cli/index.ts` or `src/mcp/server.ts`; always use `getPackageVersion()` from `src/core/config/paths.ts`.
- **External tests only:** Put all tests in `tests/*.test.ts` (never under `src/`), import from `../dist/index.js`, and keep tests self-contained without hard dependencies on external sibling repositories.

## MCP Design Rules

- **Compact 8-tool surface:** Expose only `notebook_status`, `notebook_list`, `notebook_manage`, `notebook_sources`, `notebook_query`, `notebook_research`, `notebook_studio`, and `notebook_delete`.
- **Read-only vs Mutating vs Destructive separation:** Keep `notebook_status` and `notebook_list` strictly `readOnlyHint: true`, keep non-destructive mutations in `notebook_manage`/`notebook_sources`/`notebook_query`/`notebook_research`/`notebook_studio`, and isolate all irreversible deletions in `notebook_delete` (`destructiveHint: true`, requiring `confirm: true`).
- **Studio artifact downloads inside `notebook_studio`:** Keep media/content downloading (`download` action and `saveMedia` with `wait: true`) inside `notebook_studio` rather than exposing a separate download MCP tool.
- **Automatic schema sync:** Keep `WIZ_global_data` and bundle schema synchronization automatic inside `NotebookAssistantClient` rather than exposing a `notebook_sync_schema` MCP tool (keep `sync-schema` on CLI/library).

## Build, Verification & Packaging

- **Verify changes:** Run `npm test` (builds `dist/`, typechecks `tsconfig.test.json`, runs `node --test tests/*.test.ts`) and `npx tsc --noEmit`.
- **Local global install:** Run `npm run local:publish` (`scripts/publish-local.mjs`). On Windows, if running `notebook-assistant` MCP processes lock `impit-node.*.node` (`EBUSY`/`EPERM`), close the MCP client/IDE before re-running.
- **Protocol maintenance & diagnostics:** Read `docs/MAINTENANCE.md` before modifying `wiz-bootstrap`, `schema-sync`, `batchexecute`, `notebook-rpc`, or `media-download`. Keep all `scripts/dev-probe/` outputs (`npm run probe:bundle`, `probe:live`, `probe:har`, `probe:cdp`) strictly under `tmp/dev-probe/` with secrets redacted.
