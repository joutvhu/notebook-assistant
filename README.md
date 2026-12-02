# Notebook Assistant

Browser-free CLI and MCP (Model Context Protocol) server for **Google Gemini Notebook (NotebookLM)**—built on the same zero-Playwright HTTP + TLS impersonation, DPAPI/AES-256-GCM cookie encryption, two-phase CDP login, proactive `RotateCookies` refresh, and automatic `WIZ_global_data` / JS bundle schema sync architecture as `gemini-assistant`.

## Features

- **Browser-Free HTTP + TLS Impersonation (`impit`)**: Communicates directly with `notebooklm.google.com` `batchexecute` and `GenerateFreeFormStreamed` without running a background browser.
- **Encrypted Cookie Store (`cookies.enc.json`)**: AES-256-GCM encryption protected by Windows DPAPI (`CurrentUser`), with cross-process advisory file locks (`locks/`), proactive `RotateCookies`, and silent headless `browser-profile/` fallback recovery.
- **Zero-Playwright Two-Phase Browser Login (`auth login`)**: Launches local Chrome/Edge cleanly without automation flags so Google Sign-In works reliably, then extracts `HttpOnly` cookies via CDP.
- **Auto-Syncing Protocol Schema (`SchemaRegistry`)**: Extracts `SNlM0e`, `cfb2h`, `FdrFJe`, `TuX5cc` from `WIZ_global_data` and caches bundle-synced `Query` paths and WIZ keys by build label (`boq_labs-tailwind-frontend_*`), with `schema-overrides.json` support.
- **Compact 8-Tool MCP Surface**: Consolidates notebook management, multi-source ingestion (URL, YouTube, text, Drive, local `.pdf`/`.md`/code via `unpdf`), citation-backed Q&A, Fast/Deep Research, Studio generation (Audio/Video/Report/Quiz/Flashcards/Slides/Infographic/Data Table/Mind Map), notes, sharing, and confirmed deletion.

## Setup & Usage

```bash
npm install
npm run build
npm test
```

### Authenticate (one-time)

```bash
notebook-assistant auth login
# or import from cookies.json / cookies.txt / Cookie header
notebook-assistant auth import --file cookies.json
```

### Verify Status

```bash
notebook-assistant status --rotate --json
notebook-assistant sync-schema --json
```

### CLI Examples

```bash
notebook-assistant notebooks list --json
notebook-assistant notebooks create "Architecture Notes" --alias arch --json
notebook-assistant sources add-url arch "https://developers.google.com/notebook/docs/mcp" --json
notebook-assistant sources add-file arch ./spec.pdf --json
notebook-assistant ask arch "Summarize the key limitations" --json
notebook-assistant research start arch "Gemini Notebook API" --mode fast --wait --auto-import --json
notebook-assistant studio create arch audio --wait --json
```

### MCP Server Configuration

```json
{
  "mcpServers": {
    "notebook-assistant": {
      "command": "notebook-assistant",
      "args": ["mcp"]
    }
  }
}
```

Exposed MCP tools:
- `notebook_status`
- `notebook_list`
- `notebook_manage`
- `notebook_sources`
- `notebook_query`
- `notebook_research`
- `notebook_studio`
- `notebook_delete`

### Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `NOTEBOOK_ASSISTANT_HOME` | `%LOCALAPPDATA%\notebook-assistant` (Win) / `~/.local/share/notebook-assistant` | Override local state/cookie/schema directory |
| `NOTEBOOK_ACCOUNT_INDEX` | `0` | Default Google multi-account index (`-a, --account` overrides) |
| `NOTEBOOK_NO_BROWSER_REFRESH` | unset | Set to `1` to disable silent headless `browser-profile/` cookie recovery |
| `NOTEBOOK_SCHEMA_OVERRIDES` | `<dataDir>/schema-overrides.json` | Override path to optional JSON schema overrides |
