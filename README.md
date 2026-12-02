# Notebook Assistant

Browser-free CLI and MCP (Model Context Protocol) server for **Google Gemini Notebook (`notebook.google.com`)**—providing notebook management, multi-source ingestion, citation-backed grounded Q&A, Fast/Deep Research, Studio generation, notes, and sharing for AI coding agents.

## Architecture

- **Encrypted Cookie Store (`src/core/auth/cookie-store.ts`)**: Stores Google session cookies locally in `%LOCALAPPDATA%\notebook-assistant\cookies.enc.json` using AES-256-GCM with a master key protected by Windows DPAPI.
- **Browser-Free HTTP + TLS Impersonation (`src/core/transport/http-client.ts`)**: Uses `impit` (`browser: "chrome"`) with cross-process file locking (`lock.ts`), proactive `accounts.google.com/RotateCookies` refresh (`rotate.ts`), and silent headless `browser-profile/` fallback recovery (`cdp-browser.ts`).
- **Auto-Syncing Protocol Schema (`src/core/protocol/wiz-bootstrap.ts`, `schema-sync.ts`)**: Extracts `WIZ_global_data` (`SNlM0e`, `cfb2h`, `FdrFJe`, `TuX5cc`, `Im6cmf`) from `https://notebook.google.com/` and caches `LabsTailwindUi` RPC IDs, WIZ keys, and `GenerateFreeFormStreamed` endpoints keyed by `cfb2h` build label—automatically re-syncing from the live JS bundle when Google deploys updates.
- **Full NotebookLM Feature Coverage (`src/core/protocol/notebook-rpc.ts`, `src/core/media/media-download.ts`)**: Supports notebook CRUD, multi-source ingestion (Web URL, YouTube, inline text, Google Drive, local `.pdf`/`.md`/text/code via `unpdf`), grounded Q&A, Fast/Deep Research, Studio artifacts (Audio, Video, Report, Quiz, Flashcards, Slides, Infographic, Data Table, Mind Map) with local artifact downloads, notes, and sharing.

## Documentation

- [Maintenance, Protocol & Troubleshooting Guide](docs/MAINTENANCE.md) — covers internal invariants, `WIZ_global_data` / `SchemaSync` mechanics, bundle search anchors, and `dev-probe` troubleshooting when Gemini Notebook changes.

## Setup & Usage

### Installation

```bash
npm install
npm run build
npm run local:publish
```

### 1. Authenticate (one-time)

```bash
# Opens Chrome/Edge via CDP cleanly to sign in and capture Google session cookies
notebook-assistant auth login

# Or import cookies from a JSON array, Netscape cookies.txt, or Cookie header
notebook-assistant auth import --file cookies.json
notebook-assistant auth import --file cookies.txt

# Sign out (clears stored cookies and browser-profile)
notebook-assistant auth logout
```

### 2. Verify & Sync

```bash
notebook-assistant status --rotate --json
notebook-assistant sync-schema --json
```

### 3. CLI Usage

```bash
# Notebooks
notebook-assistant notebooks list --json
notebook-assistant notebooks create "Architecture Notes" --alias arch --json
notebook-assistant notebooks summarize arch --json
notebook-assistant notebooks prompts arch --surface chat --json

# Sources
notebook-assistant sources add-url arch "https://developers.google.com/notebook/docs/mcp" --json
notebook-assistant sources add-file arch ./spec.pdf --json
notebook-assistant sources guide <sourceId> --json

# Grounded Q&A & Chat
notebook-assistant ask arch "Summarize the key limitations" --json
notebook-assistant ask arch "Elaborate on point 2" --continue --json
notebook-assistant chat history arch --json
notebook-assistant chat configure arch --goal learning_guide --length longer --json

# Research
notebook-assistant research start arch "Gemini Notebook API" --mode fast --wait --auto-import --json

# Studio & Downloads
notebook-assistant studio create arch audio --wait --save --json
notebook-assistant studio status arch --json
notebook-assistant studio download arch <artifactId> --json

# Notes & Sharing
notebook-assistant notes create arch "Review Notes" "Key takeaways..." --json
notebook-assistant share status arch --json
```

### 4. MCP Server Configuration

Run via stdio using the unified `notebook-assistant` command (`notebook-assistant mcp`):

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

### 5. Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `NOTEBOOK_ASSISTANT_HOME` | `%LOCALAPPDATA%\notebook-assistant` (Win) / `~/.local/share/notebook-assistant` | Override local state/cookie/schema directory |
| `NOTEBOOK_ACCOUNT_INDEX` | `0` | Default Google multi-account index (`-a, --account` overrides) |
| `NOTEBOOK_DOWNLOADS_DIR` | `~/Downloads/notebook-assistant` | Default output directory for downloaded studio artifacts |
| `NOTEBOOK_NO_BROWSER_REFRESH` | unset | Set to `1` to disable silent headless `browser-profile/` cookie recovery |
| `NOTEBOOK_SCHEMA_OVERRIDES` | `<dataDir>/schema-overrides.json` | Override path to optional JSON schema overrides |
