# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.4] - 2026-12-03

Initial public release of **Notebook Assistant** — a browser-free CLI and MCP server for Google Gemini Notebook (NotebookLM).

### Added

- **Authentication & Multi-Account Support**:
  - Interactive browser sign-in via Chrome or Edge over CDP (`auth login`) with encrypted local cookie storage.
  - Cookie import from JSON, Netscape `cookies.txt`, raw `Cookie` header strings, or stdin (`auth import`).
  - Session health checks with account tier/quota summary (`status --rotate --quota`), manual/automatic cookie rotation (`auth rotate`), and logout (`auth logout`).
  - Multi-account management via `-a, --account <index>` or `NOTEBOOK_ACCOUNT_INDEX`.
- **Notebooks & Local Aliases**:
  - Full notebook lifecycle management: `notebooks list`, `search`, `create`, `copy`, `get`, `rename`, `delete`, `summarize`, `prompts`, and `report-suggestions`.
  - Short local notebook aliases for referencing notebooks without full UUIDs.
- **Multi-Format Sources**:
  - Ingest web URLs and YouTube links (`sources add-url`, including batch URLs), pasted text/Markdown (`sources add-text`), Google Drive documents (`sources add-drive`), and local files (`sources add-file`, including batch uploads for `.pdf`, Office docs, images, audio, video, Markdown, text, and code files).
  - Inspect and manage existing sources with `sources guide`, `sources read`, `sources rename`, `sources freshness`, `sources sync`, and `sources delete`.
- **Grounded Q&A & Chat**:
  - Citation-backed Q&A (`ask` / `query`) with inline citations (`citations`, `citationMarkers`, `referencedSourceIds`), source/note scoping (`-s`, `-n`, `note:<id>`), follow-up conversation continuation (`--continue`, `-c`), reasoning trace output (`--thinking`), and saving answers directly as notes (`--save-note`).
  - Chat customization and history management: `chat history`, `chat configure` (goal persona & response length), `chat cancel`, and `chat clear`.
- **Web & Google Drive Research**:
  - Fast and Deep Research workflows (`research start`, `poll`, `cancel`, `import`) with automatic polling/import (`--wait --auto-import`) and Deep Research summary import (`--include-summary`).
- **Studio Artifacts & Media Downloads**:
  - Generate, inspect, rename, export (Google Docs/Sheets), download, and delete Studio outputs across `audio`, `video`, `report`, `flashcards`, `quiz`, `infographic`, `slide_deck`, `data_table`, and `mind_map` (`studio status`, `create`, `choices`, `get`, `download`, `rename`, `export`, `delete`).
  - Local media and content saving (`--wait --save`, `--dir`, `-o/--output`, `--all-images`) with configurable `NOTEBOOK_DOWNLOADS_DIR`.
- **Notes, Mind Maps & Sharing**:
  - Note and mind map management (`notes list --mind-maps`, `create`, `update`, `delete`).
  - Sharing controls (`share status`, `share public`, `share user`).
- **MCP Server (`notebook-assistant mcp`)**:
  - Compact 8-tool MCP stdio server: `notebook_status`, `notebook_list`, `notebook_manage`, `notebook_sources`, `notebook_query`, `notebook_research`, `notebook_studio`, and `notebook_delete` (with read-only, non-destructive, and confirmation-gated destructive separation).
- **Protocol Bootstrap, Schema Sync & Packaging**:
  - Browser-free HTTP/TLS transport targeting `https://notebook.google.com`, `WIZ_global_data` bootstrap, and automatic JS bundle schema synchronization (`sync-schema`).
  - Unified library, CLI, and MCP entrypoint (`src/index.ts` -> `dist/index.js`), MIT `LICENSE`, end-user `README.md`, and `docs/MAINTENANCE.md`.
