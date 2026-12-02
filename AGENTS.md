# Repository Guidelines for AI Agents

## Architecture Invariants

- **Single unified entrypoint:** Keep `src/index.ts` -> `dist/index.js` as the sole entrypoint for library exports, the CLI (`notebook-assistant`), and the MCP stdio server (`notebook-assistant mcp`). Do not split CLI and MCP into separate binaries.
- **Version source of truth:** Never hardcode version strings in `src/cli/index.ts` or `src/mcp/server.ts`; always use `getPackageVersion()` from `src/core/config/paths.ts`.
- **External tests only:** Put all tests in `tests/*.test.ts` (never under `src/`), import from `../dist/index.js`, and keep tests self-contained without hard dependencies on external sibling repositories.

## MCP Design Rules

- **Compact 8-tool surface:** Expose `notebook_status`, `notebook_list`, `notebook_manage`, `notebook_sources`, `notebook_query`, `notebook_research`, `notebook_studio`, and `notebook_delete`.
- **Read-only vs Mutating vs Destructive separation:** Keep `notebook_status` and `notebook_list` strictly `readOnlyHint: true`, keep non-destructive mutations in `notebook_manage`/`notebook_sources`/`notebook_query`/`notebook_research`/`notebook_studio`, and isolate all irreversible deletions in `notebook_delete` (`destructiveHint: true`, requiring `confirm: true`).
- **Automatic schema sync:** Keep `WIZ_global_data` and bundle schema synchronization automatic inside `NotebookAssistantClient` rather than exposing a `notebook_sync_schema` MCP tool.

## Build, Verification & Packaging

- **Verify changes:** Run `npm test` (builds `dist/`, typechecks `tsconfig.test.json`, runs `node --test tests/*.test.ts`) and `npx tsc --noEmit`.
- **Local global install:** Run `npm run local:publish` (`scripts/publish-local.mjs`).
