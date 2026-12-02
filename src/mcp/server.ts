import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { NotebookAssistantClient } from "../core/client.js";
import { getPackageVersion } from "../core/config/paths.js";
import {
  formatMcpNotebookDetail,
  formatMcpNotebooksList,
  formatMcpQueryResult,
  formatMcpSearchResults,
  formatMcpStatus,
} from "./format.js";

function toToolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: message }),
      },
    ],
  };
}

function toJsonResult(data: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

export function createNotebookMcpServer(accountIndex = 0): McpServer {
  const client = new NotebookAssistantClient(accountIndex);

  const server = new McpServer(
    {
      name: "notebook-assistant",
      title: "Notebook Assistant",
      version: getPackageVersion(),
      description:
        "MCP server integrating Google Gemini Notebook (NotebookLM) for notebook management, multi-source ingestion (URL, YouTube, text, Drive, local PDF/Markdown/code), citation-backed grounded Q&A, Fast/Deep Research, Studio generation (audio, video, report, quiz, flashcards, slides, infographic, data table, mind map), notes, and sharing.",
    },
    {
      instructions:
        "Start with `notebook_list` to discover notebook IDs/aliases and their `sources`. Use `notebook_sources` to ingest URLs, YouTube links, inline text, Drive files, or local `.pdf`/`.md`/text files. Use `notebook_query` for citation-backed Q&A grounded strictly in notebook sources (pass `continueLast: true` or `conversationId` for follow-ups). Destructive deletions require `notebook_delete` with `confirm: true`.",
    },
  );

  server.registerTool(
    "notebook_status",
    {
      title: "Check Notebook Assistant Status",
      description:
        "Check authentication status, cookie health, active build label, schema sync summary, optional quota summary, and optional cookie rotation test.",
      inputSchema: {
        testRotate: z
          .boolean()
          .optional()
          .describe("Also call RotateCookies to verify cookie refresh works"),
        includeQuota: z
          .boolean()
          .optional()
          .describe("Also fetch NotebookLM account quota summary"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ testRotate, includeQuota }) => {
      try {
        const status = await client.status({ testRotate, includeQuota });
        return toJsonResult(formatMcpStatus(status));
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "notebook_list",
    {
      title: "List, Search, or Inspect Notebooks & Sources",
      description:
        "Read-only NotebookLM inspector. Omit `notebook` and `sourceId` to list all notebooks (or pass `query` to search across notebooks, or `view: 'customization'` with `artifactType` to inspect Studio customization choices). Pass `notebook` (UUID or local alias) with optional `view` (`overview` | `summary` | `prompts` | `report_suggestions` | `customization` | `notes` | `mind_maps` | `studio` | `chat_history` | `share`) to inspect details. Pass `sourceId` with `sourceView` (`guide` | `freshness` | `content`) to inspect a source.",
      inputSchema: {
        notebook: z
          .string()
          .min(1)
          .optional()
          .describe("Notebook ID or local alias to inspect"),
        view: z
          .enum([
            "overview",
            "summary",
            "prompts",
            "report_suggestions",
            "customization",
            "notes",
            "mind_maps",
            "studio",
            "chat_history",
            "share",
          ])
          .optional()
          .describe("Detail view when `notebook` is provided (default: overview)"),
        sourceId: z
          .string()
          .min(1)
          .optional()
          .describe("Source ID to inspect guide, content, or Drive freshness"),
        sourceView: z
          .enum(["guide", "freshness", "content"])
          .optional()
          .describe("Source inspection view (default: guide)"),
        surface: z
          .enum(["chat", "quiz", "flashcards"])
          .optional()
          .describe("Surface for `view: 'prompts'` (default: chat)"),
        artifactType: z
          .enum([
            "audio",
            "report",
            "video",
            "flashcards",
            "quiz",
            "infographic",
            "slide_deck",
            "data_table",
          ])
          .optional()
          .describe("Artifact type for `view: 'customization'`"),
        query: z
          .string()
          .optional()
          .describe(
            "Search query across notebooks when `notebook` and `sourceId` are omitted, or optional topic filter for `view: 'prompts'`",
          ),
        sourceIds: z
          .array(z.string().min(1))
          .optional()
          .describe("Optional source IDs filter for `view: 'prompts'` or `view: 'report_suggestions'`"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("Turn limit for `view: 'chat_history'` (default: 50)"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({
      notebook,
      view,
      sourceId,
      sourceView,
      surface,
      artifactType,
      query,
      sourceIds,
      limit,
    }) => {
      try {
        if (sourceId) {
          if (sourceView === "freshness") {
            const freshness = await client.checkSourceFreshness(sourceId);
            return toJsonResult({ sourceId, freshness });
          }
          if (sourceView === "content") {
            const sourceContent = await client.getSourceContent(
              sourceId,
              notebook,
            );
            return toJsonResult(
              sourceContent as unknown as Record<string, unknown>,
            );
          }
          const guide = await client.getSourceGuide(sourceId);
          return toJsonResult({ sourceId, guide });
        }

        if (view === "customization") {
          if (!artifactType) {
            throw new Error("`artifactType` is required for view='customization'.");
          }
          const choices =
            await client.getArtifactCustomizationChoices(artifactType);
          return toJsonResult(choices as unknown as Record<string, unknown>);
        }

        if (!notebook) {
          if (query && query.trim().length > 0) {
            const searchRes = await client.searchNotebooks(query);
            return toJsonResult(formatMcpSearchResults(searchRes));
          }
          const list = await client.listNotebooks();
          return toJsonResult(formatMcpNotebooksList(list));
        }

        switch (view ?? "overview") {
          case "overview": {
            const detail = await client.getNotebook(notebook);
            return toJsonResult(formatMcpNotebookDetail(detail));
          }
          case "summary": {
            const summary = await client.summarizeNotebook(notebook);
            return toJsonResult({ notebook, ...summary });
          }
          case "prompts": {
            const prompts = await client.suggestPrompts(notebook, {
              sourceIds,
              surface,
              query,
            });
            return toJsonResult({ notebook, prompts });
          }
          case "report_suggestions": {
            const suggestions = await client.generateReportSuggestions(
              notebook,
              sourceIds,
            );
            return toJsonResult(
              suggestions as unknown as Record<string, unknown>,
            );
          }
          case "notes": {
            const notes = await client.listNotes(notebook);
            return toJsonResult({ notebook, count: notes.length, notes });
          }
          case "mind_maps": {
            const mindMaps = await client.listMindMaps(notebook);
            return toJsonResult({
              notebook,
              count: mindMaps.length,
              mindMaps,
            });
          }
          case "studio": {
            const artifacts = await client.pollStudioStatus(notebook);
            return toJsonResult({
              notebook,
              count: artifacts.length,
              artifacts,
            });
          }
          case "chat_history": {
            const history = await client.getChatHistory(notebook, limit ?? 50);
            return toJsonResult({ notebook, ...history });
          }
          case "share": {
            const shareStatus = await client.getShareStatus(notebook);
            return toJsonResult({ notebook, shareStatus });
          }
        }
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "notebook_manage",
    {
      title: "Create, Rename, Copy, Configure, Note, or Share Notebook",
      description:
        "Non-destructive notebook mutations: create, rename, or copy a notebook, assign a local alias, configure chat persona/response length, create/update notes, or configure public/collaborator sharing.",
      inputSchema: {
        action: z.enum([
          "create_notebook",
          "rename_notebook",
          "copy_notebook",
          "set_alias",
          "configure_chat",
          "share_public",
          "share_user",
          "create_note",
          "update_note",
        ]),
        notebook: z
          .string()
          .optional()
          .describe("Notebook ID or alias (required for all actions except create_notebook)"),
        title: z
          .string()
          .optional()
          .describe("Title for notebook or note"),
        alias: z
          .string()
          .optional()
          .describe("Local human-friendly alias for the notebook"),
        goal: z
          .enum(["default", "learning_guide", "custom"])
          .optional()
          .describe("Chat persona goal for `configure_chat`"),
        customPrompt: z
          .string()
          .optional()
          .describe("Custom persona prompt when `goal='custom'`"),
        responseLength: z
          .enum(["default", "longer", "shorter"])
          .optional()
          .describe("Response length for `configure_chat`"),
        isPublic: z
          .boolean()
          .optional()
          .describe("Public link access toggle for `share_public`"),
        email: z
          .string()
          .optional()
          .describe("Collaborator email for `share_user`"),
        role: z
          .enum(["editor", "viewer", "remove"])
          .optional()
          .describe("Collaborator permission role for `share_user`"),
        notify: z
          .boolean()
          .optional()
          .describe("Send notification email on `share_user` (default true)"),
        message: z
          .string()
          .optional()
          .describe("Optional welcome message for `share_user`"),
        noteId: z
          .string()
          .optional()
          .describe("Note ID for `update_note`"),
        content: z
          .string()
          .optional()
          .describe("Note body content for `create_note` / `update_note`"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        switch (args.action) {
          case "create_notebook": {
            if (!args.title) throw new Error("`title` is required for create_notebook.");
            const created = await client.createNotebook(args.title, args.alias);
            return toJsonResult(created);
          }
          case "rename_notebook": {
            if (!args.notebook || !args.title) {
              throw new Error("`notebook` and `title` are required for rename_notebook.");
            }
            await client.renameNotebook(args.notebook, args.title);
            return toJsonResult({
              notebook: args.notebook,
              title: args.title,
              renamed: true,
            });
          }
          case "copy_notebook": {
            if (!args.notebook) {
              throw new Error("`notebook` is required for copy_notebook.");
            }
            const copied = await client.copyNotebook(
              args.notebook,
              args.title,
              args.alias,
            );
            return toJsonResult(copied);
          }
          case "set_alias": {
            if (!args.notebook || !args.alias) {
              throw new Error("`notebook` and `alias` are required for set_alias.");
            }
            const res = await client.setNotebookAlias(args.notebook, args.alias);
            return toJsonResult(res);
          }
          case "configure_chat": {
            if (!args.notebook) throw new Error("`notebook` is required for configure_chat.");
            await client.configureChat(args.notebook, {
              goal: args.goal,
              customPrompt: args.customPrompt,
              responseLength: args.responseLength,
            });
            return toJsonResult({
              notebook: args.notebook,
              configured: true,
              goal: args.goal ?? "default",
              responseLength: args.responseLength ?? "default",
            });
          }
          case "share_public": {
            if (!args.notebook || args.isPublic === undefined) {
              throw new Error("`notebook` and `isPublic` are required for share_public.");
            }
            const res = await client.setNotebookPublic(
              args.notebook,
              args.isPublic,
            );
            return toJsonResult(res);
          }
          case "share_user": {
            if (!args.notebook || !args.email || !args.role) {
              throw new Error("`notebook`, `email`, and `role` are required for share_user.");
            }
            const res = await client.setNotebookUserPermission(
              args.notebook,
              args.email,
              args.role,
              args.notify ?? true,
              args.message ?? "",
            );
            return toJsonResult(res);
          }
          case "create_note": {
            if (!args.notebook || !args.title) {
              throw new Error("`notebook` and `title` are required for create_note.");
            }
            const res = await client.createNote(
              args.notebook,
              args.title,
              args.content ?? "",
            );
            return toJsonResult(res);
          }
          case "update_note": {
            if (
              !args.notebook ||
              !args.noteId ||
              args.content === undefined
            ) {
              throw new Error(
                "`notebook`, `noteId`, and `content` are required for update_note.",
              );
            }
            await client.updateNote(
              args.notebook,
              args.noteId,
              args.content,
              args.title,
            );
            return toJsonResult({
              notebook: args.notebook,
              noteId: args.noteId,
              updated: true,
            });
          }
        }
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "notebook_sources",
    {
      title: "Add, Rename, or Sync Notebook Sources",
      description:
        "Ingest sources into a notebook (web URL, YouTube URL, inline text/markdown, Google Drive document, or local `.pdf`/`.md`/text/code file), rename a source, or sync a Google Drive source.",
      inputSchema: {
        action: z.enum([
          "add_url",
          "add_text",
          "add_file",
          "add_drive",
          "rename",
          "sync_drive",
        ]),
        notebook: z
          .string()
          .optional()
          .describe("Notebook ID or alias (required for add_* actions)"),
        url: z.string().optional().describe("Web or YouTube URL for `add_url`"),
        urls: z
          .array(z.string().min(1))
          .optional()
          .describe("Multiple Web or YouTube URLs for batched `add_url`"),
        title: z
          .string()
          .optional()
          .describe("Source title (required for add_text and rename)"),
        content: z
          .string()
          .optional()
          .describe("Inline text content for `add_text`"),
        filePath: z
          .string()
          .optional()
          .describe(
            "Local file path for `add_file` (.pdf, images, audio, video, .docx/.pptx/.xlsx/.epub, .txt, .md, code files)",
          ),
        filePaths: z
          .array(z.string().min(1))
          .optional()
          .describe("Multiple local file paths for batched `add_file`"),
        documentId: z
          .string()
          .optional()
          .describe("Google Drive document ID for `add_drive`"),
        docType: z
          .enum(["doc", "slides", "sheets", "pdf"])
          .optional()
          .describe("Drive document type for `add_drive` (default: doc)"),
        sourceId: z
          .string()
          .optional()
          .describe("Source ID for `rename` or `sync_drive`"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        switch (args.action) {
          case "add_url": {
            if (!args.notebook) {
              throw new Error("`notebook` is required for add_url.");
            }
            if (args.urls && args.urls.length > 0) {
              const allUrls = [
                ...(args.url ? [args.url] : []),
                ...args.urls,
              ];
              return toJsonResult(
                await client.addUrlSources(args.notebook, allUrls),
              );
            }
            if (!args.url) {
              throw new Error("`url` or `urls` is required for add_url.");
            }
            return toJsonResult(await client.addUrlSource(args.notebook, args.url));
          }
          case "add_text": {
            if (!args.notebook || !args.title || args.content === undefined) {
              throw new Error(
                "`notebook`, `title`, and `content` are required for add_text.",
              );
            }
            return toJsonResult(
              await client.addTextSource(
                args.notebook,
                args.title,
                args.content,
              ),
            );
          }
          case "add_file": {
            if (!args.notebook) {
              throw new Error("`notebook` is required for add_file.");
            }
            if (args.filePaths && args.filePaths.length > 0) {
              const allPaths = [
                ...(args.filePath ? [args.filePath] : []),
                ...args.filePaths,
              ];
              return toJsonResult(
                await client.addLocalFileSources(args.notebook, allPaths),
              );
            }
            if (!args.filePath) {
              throw new Error(
                "`filePath` or `filePaths` is required for add_file.",
              );
            }
            return toJsonResult(
              await client.addLocalFileSource(args.notebook, args.filePath),
            );
          }
          case "add_drive": {
            if (!args.notebook || !args.documentId) {
              throw new Error(
                "`notebook` and `documentId` are required for add_drive.",
              );
            }
            return toJsonResult(
              await client.addDriveSource(
                args.notebook,
                args.documentId,
                args.title,
                args.docType,
              ),
            );
          }
          case "rename": {
            if (!args.sourceId || !args.title) {
              throw new Error("`sourceId` and `title` are required for rename.");
            }
            await client.renameSource(args.sourceId, args.title);
            return toJsonResult({
              sourceId: args.sourceId,
              title: args.title,
              renamed: true,
            });
          }
          case "sync_drive": {
            if (!args.sourceId) {
              throw new Error("`sourceId` is required for sync_drive.");
            }
            const synced = await client.syncDriveSource(args.sourceId);
            return toJsonResult({ sourceId: args.sourceId, synced });
          }
        }
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "notebook_query",
    {
      title: "Ask Grounded Question on Notebook Sources",
      description:
        "Query NotebookLM grounded strictly in the notebook's sources (with inline citations). Automatically targets all sources in the notebook unless `sourceIds` is provided. Pass `conversationId` or `continueLast: true` for follow-up questions.",
      inputSchema: {
        notebook: z.string().min(1).describe("Notebook ID or local alias"),
        query: z.string().min(1).describe("Question or analysis prompt"),
        sourceIds: z
          .array(z.string().min(1))
          .optional()
          .describe(
            "Optional subset of source IDs (also supports `note:<id>`) to ground the answer",
          ),
        noteIds: z
          .array(z.string().min(1))
          .optional()
          .describe("Optional note IDs to include as grounded context"),
        conversationId: z
          .string()
          .optional()
          .describe("Existing conversation ID for follow-ups"),
        continueLast: z
          .boolean()
          .optional()
          .describe("Continue the latest conversation on this notebook"),
        includeThinking: z
          .boolean()
          .optional()
          .describe("Include model reasoning trace when returned"),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Request timeout in milliseconds (default: 120000)"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args, extra) => {
      try {
        const res = await client.query(args.notebook, args.query, {
          sourceIds: args.sourceIds,
          noteIds: args.noteIds,
          conversationId: args.conversationId,
          continueLast: args.continueLast,
          includeThinking: args.includeThinking,
          timeoutMs: args.timeoutMs,
          signal: extra?.signal,
        });
        return toJsonResult(formatMcpQueryResult(res));
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "notebook_research",
    {
      title: "Run Web or Drive Research for New Sources",
      description:
        "Discover new sources via NotebookLM Fast/Deep Research (`start` -> `poll` -> `import`, or `cancel`). Pass `wait: true` (and optional `autoImport: true`) on `start` to poll until completion automatically.",
      inputSchema: {
        action: z
          .enum(["start", "poll", "import", "cancel"])
          .default("start")
          .describe("Research action (default: start)"),
        notebook: z.string().min(1).describe("Notebook ID or local alias"),
        query: z.string().optional().describe("Research topic (for `start`)"),
        source: z
          .enum(["web", "drive"])
          .optional()
          .describe("Search scope for `start` (default: web)"),
        mode: z
          .enum(["fast", "deep"])
          .optional()
          .describe("Research depth for `start` (default: fast)"),
        wait: z
          .boolean()
          .optional()
          .describe("Wait and poll until research completes (for `start`)"),
        autoImport: z
          .boolean()
          .optional()
          .describe("Automatically import discovered sources when `wait: true`"),
        includeSummary: z
          .boolean()
          .optional()
          .describe("Also import the Deep Research summary as a text source"),
        summaryText: z
          .string()
          .optional()
          .describe("Deep Research summary text for `import` when `includeSummary: true`"),
        taskId: z
          .string()
          .optional()
          .describe("Research task ID (required for `import`, optional for `cancel`)"),
        sources: z
          .array(
            z.object({
              index: z.number().int().optional(),
              url: z.string(),
              title: z.string(),
              description: z.string().optional(),
              resultType: z.number().int().optional(),
            }),
          )
          .optional()
          .describe("Discovered sources array from `poll` (required for `import`)"),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Polling timeout in milliseconds"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args, extra) => {
      try {
        const progressToken = extra?._meta?.progressToken;
        let step = 0;
        const sendProgress = (message: string) => {
          if (progressToken === undefined) return;
          step += 1;
          void extra
            .sendNotification({
              method: "notifications/progress",
              params: { progressToken, progress: step, message },
            })
            .catch(() => {});
        };

        if (args.action === "poll") {
          return toJsonResult(
            (await client.pollResearch(args.notebook)) as unknown as Record<
              string,
              unknown
            >,
          );
        }

        if (args.action === "cancel") {
          return toJsonResult(
            (await client.cancelResearch(
              args.notebook,
              args.taskId,
            )) as unknown as Record<string, unknown>,
          );
        }

        if (args.action === "import") {
          if (!args.taskId || !args.sources) {
            throw new Error("`taskId` and `sources` are required for import.");
          }
          const normalized = args.sources.map((s, idx) => ({
            index: s.index ?? idx,
            url: s.url,
            title: s.title,
            description: s.description ?? "",
            resultType: s.resultType ?? 1,
          }));
          const imported = await client.importResearchSources(
            args.notebook,
            args.taskId,
            normalized,
            {
              includeSummary: args.includeSummary,
              summaryText: args.summaryText,
            },
          );
          return toJsonResult({
            notebook: args.notebook,
            importedCount: imported.length,
            imported,
          });
        }

        if (!args.query) {
          throw new Error("`query` is required for action='start'.");
        }
        const res = await client.startResearch(args.notebook, args.query, {
          source: args.source,
          mode: args.mode,
          wait: args.wait,
          autoImport: args.autoImport,
          includeSummary: args.includeSummary,
          timeoutMs: args.timeoutMs,
          signal: extra?.signal,
          onProgress: (ev) => sendProgress(ev.message),
        });
        return toJsonResult(res as unknown as Record<string, unknown>);
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "notebook_studio",
    {
      title: "Generate, Poll, Read, Rename, Export, or Download Studio Artifacts",
      description:
        "Manage NotebookLM Studio outputs (`audio`, `video`, `report`, `flashcards`, `quiz`, `infographic`, `slide_deck`, `data_table`, `mind_map`): create artifacts (with optional `wait: true` and `saveMedia: true`), check status, read interactive HTML/mind-map JSON, download media/content locally, rename, or export to Google Docs/Sheets.",
      inputSchema: {
        action: z
          .enum(["create", "status", "get", "rename", "export", "download"])
          .default("create")
          .describe("Studio action (default: create)"),
        notebook: z.string().min(1).describe("Notebook ID or local alias"),
        type: z
          .enum([
            "audio",
            "video",
            "report",
            "flashcards",
            "quiz",
            "infographic",
            "slide_deck",
            "data_table",
            "mind_map",
          ])
          .optional()
          .describe("Artifact type for `create`"),
        sourceIds: z
          .array(z.string().min(1))
          .optional()
          .describe("Optional source IDs (defaults to all notebook sources; also supports `note:<id>`)"),
        noteIds: z
          .array(z.string().min(1))
          .optional()
          .describe("Optional note IDs to include as Studio context"),
        language: z
          .string()
          .optional()
          .describe("BCP-47 language code (default: en)"),
        focusPrompt: z
          .string()
          .optional()
          .describe("Optional focus prompt / instructions"),
        reportType: z
          .string()
          .optional()
          .describe("Report template type or title for `type: 'report'`"),
        reportDescription: z
          .string()
          .optional()
          .describe("Report description or instructions for `type: 'report'`"),
        audioFormat: z
          .enum(["deep_dive", "brief", "critique", "debate"])
          .optional(),
        audioLength: z.enum(["short", "default", "long"]).optional(),
        videoStyle: z
          .enum([
            "auto",
            "classic",
            "whiteboard",
            "heritage",
            "paper_craft",
            "watercolor",
            "anime",
            "retro_print",
            "kawaii",
          ])
          .optional(),
        orientation: z.enum(["landscape", "portrait", "square"]).optional(),
        quantity: z.enum(["fewer", "standard", "more"]).optional(),
        difficulty: z.enum(["easy", "medium", "hard"]).optional(),
        artifactId: z
          .string()
          .optional()
          .describe("Artifact ID for `get`, `rename`, `export`, or `download`"),
        title: z
          .string()
          .optional()
          .describe("Title for `rename`, `export`, or `mind_map`"),
        format: z
          .enum(["docs", "sheets"])
          .optional()
          .describe("Destination format for `export` (default: docs)"),
        saveMindMap: z
          .boolean()
          .optional()
          .describe("Save generated mind_map to the notebook (default: true)"),
        saveMedia: z
          .boolean()
          .optional()
          .describe("Download completed artifact media/content locally when `wait: true`"),
        allImages: z
          .boolean()
          .optional()
          .describe("Download all images when an artifact (e.g. slide_deck) has multiple media URLs"),
        outputDir: z
          .string()
          .optional()
          .describe("Directory to save downloaded artifact files (default: ~/Downloads/notebook-assistant)"),
        outputPath: z
          .string()
          .optional()
          .describe("Explicit local file path for downloaded artifact"),
        wait: z
          .boolean()
          .optional()
          .describe("Wait until artifact status reaches completed/failed"),
        timeoutMs: z.number().int().positive().optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args, extra) => {
      try {
        const progressToken = extra?._meta?.progressToken;
        let step = 0;
        const sendProgress = (message: string) => {
          if (progressToken === undefined) return;
          step += 1;
          void extra
            .sendNotification({
              method: "notifications/progress",
              params: { progressToken, progress: step, message },
            })
            .catch(() => {});
        };

        switch (args.action) {
          case "status": {
            const artifacts = await client.pollStudioStatus(args.notebook);
            return toJsonResult({
              notebook: args.notebook,
              count: artifacts.length,
              artifacts,
            });
          }
          case "get": {
            if (!args.artifactId) {
              throw new Error("`artifactId` is required for action='get'.");
            }
            return toJsonResult(
              await client.getArtifactContent(args.notebook, args.artifactId),
            );
          }
          case "download": {
            if (!args.artifactId) {
              throw new Error("`artifactId` is required for action='download'.");
            }
            const dl = await client.downloadStudioArtifact(
              args.notebook,
              args.artifactId,
              {
                outputDir: args.outputDir,
                outputPath: args.outputPath,
                allImages: args.allImages,
                timeoutMs: args.timeoutMs,
                signal: extra?.signal,
              },
            );
            return toJsonResult({
              notebook: args.notebook,
              artifactId: args.artifactId,
              ...dl,
            });
          }
          case "rename": {
            if (!args.artifactId || !args.title) {
              throw new Error(
                "`artifactId` and `title` are required for action='rename'.",
              );
            }
            await client.renameArtifact(
              args.notebook,
              args.artifactId,
              args.title,
            );
            return toJsonResult({
              notebook: args.notebook,
              artifactId: args.artifactId,
              title: args.title,
              renamed: true,
            });
          }
          case "export": {
            if (!args.artifactId) {
              throw new Error("`artifactId` is required for action='export'.");
            }
            const res = await client.exportArtifact(
              args.notebook,
              args.artifactId,
              args.format ?? "docs",
              args.title ?? "Export",
            );
            return toJsonResult({ notebook: args.notebook, result: res });
          }
          case "create": {
            if (!args.type) {
              throw new Error("`type` is required for action='create'.");
            }
            const created = await client.createStudioArtifact({
              notebook: args.notebook,
              type: args.type,
              sourceIds: args.sourceIds,
              noteIds: args.noteIds,
              language: args.language,
              focusPrompt: args.focusPrompt,
              reportType: args.reportType,
              reportDescription: args.reportDescription,
              audioFormat: args.audioFormat,
              audioLength: args.audioLength,
              videoStyle: args.videoStyle,
              orientation: args.orientation,
              quantity: args.quantity,
              difficulty: args.difficulty,
              title: args.title,
              saveMindMap: args.saveMindMap,
              saveMedia: args.saveMedia,
              allImages: args.allImages,
              outputDir: args.outputDir,
              outputPath: args.outputPath,
              wait: args.wait,
              timeoutMs: args.timeoutMs,
              signal: extra?.signal,
              onProgress: (ev) => sendProgress(ev.message),
            });
            return toJsonResult(created as unknown as Record<string, unknown>);
          }
        }
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.registerTool(
    "notebook_delete",
    {
      title: "Delete Notebook, Source, Note, Mind Map, Artifact, or Chat History",
      description:
        "Permanently delete a NotebookLM resource (`notebook`, `source`, `note`, `mind_map`, `artifact`, or `chat_history`). IRREVERSIBLE — requires `confirm: true`.",
      inputSchema: {
        target: z.enum([
          "notebook",
          "source",
          "note",
          "mind_map",
          "artifact",
          "chat_history",
        ]),
        notebook: z
          .string()
          .optional()
          .describe("Notebook ID or alias (required except for target='source')"),
        targetId: z
          .string()
          .optional()
          .describe("Source ID, Note ID, Mind Map ID, or Artifact ID to delete"),
        confirm: z
          .boolean()
          .describe("Must be true to execute permanent deletion"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ target, notebook, targetId, confirm }) => {
      try {
        if (!confirm) {
          throw new Error(
            "Deletion rejected: `confirm: true` is required for irreversible operations.",
          );
        }

        switch (target) {
          case "notebook": {
            if (!notebook) throw new Error("`notebook` is required.");
            await client.deleteNotebook(notebook);
            return toJsonResult({ deleted: true, target, notebook });
          }
          case "source": {
            if (!targetId) throw new Error("`targetId` (sourceId) is required.");
            await client.deleteSource(targetId);
            return toJsonResult({ deleted: true, target, sourceId: targetId });
          }
          case "note":
          case "mind_map": {
            if (!notebook || !targetId) {
              throw new Error("`notebook` and `targetId` are required.");
            }
            await client.deleteNoteOrMindMap(notebook, targetId);
            return toJsonResult({
              deleted: true,
              target,
              notebook,
              id: targetId,
            });
          }
          case "artifact": {
            if (!notebook || !targetId) {
              throw new Error("`notebook` and `targetId` are required.");
            }
            await client.deleteStudioArtifact(notebook, targetId);
            return toJsonResult({
              deleted: true,
              target,
              notebook,
              artifactId: targetId,
            });
          }
          case "chat_history": {
            if (!notebook) throw new Error("`notebook` is required.");
            const res = await client.deleteChatHistory(notebook);
            return toJsonResult({ target, notebook, ...res });
          }
        }
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  return server;
}

export async function startMcpStdioServer(accountIndex = 0): Promise<void> {
  const server = createNotebookMcpServer(accountIndex);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
