import { Command } from "commander";
import fs from "node:fs";
import { NotebookAssistantClient } from "../core/client.js";
import { getPackageVersion } from "../core/config/paths.js";
import { startMcpStdioServer } from "../mcp/server.js";

function printOutput(
  data: unknown,
  asJson?: boolean,
  humanFn?: () => void,
): void {
  if (asJson || !humanFn) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  humanFn();
}

export function getAccountIndex(cmd: Command): number {
  const opts = cmd.optsWithGlobals<{ account?: string }>();
  const raw = opts.account ?? process.env.NOTEBOOK_ACCOUNT_INDEX ?? "0";
  const idx = Number.parseInt(raw, 10);
  return Number.isNaN(idx) ? 0 : idx;
}

export function createCliProgram(): Command {
  const program = new Command();

  program
    .name("notebook-assistant")
    .description(
      "Browser-free CLI and MCP server for Google Gemini Notebook (NotebookLM)",
    )
    .version(getPackageVersion())
    .option(
      "-a, --account <index>",
      "Google multi-account index (default: 0, or NOTEBOOK_ACCOUNT_INDEX)",
    );

  // --- auth ---
  const authCmd = program
    .command("auth")
    .description("Manage Google NotebookLM session auth");

  authCmd
    .command("login")
    .description(
      "Open Chrome/Edge cleanly to sign in to NotebookLM, then capture cookies",
    )
    .option("-b, --browser <type>", "auto | chrome | edge", "auto")
    .option("--timeout <ms>", "Login timeout in ms", "300000")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const summary = await client.login({
        browser: opts.browser,
        timeoutMs: Number.parseInt(opts.timeout, 10) || 300_000,
        onStatus: (msg) => {
          if (!opts.json) console.error(msg);
        },
      });
      printOutput(summary, opts.json, () => {
        console.log(`Authenticated! Stored ${summary.totalCookies} cookies.`);
        if (summary.missingRecommended.length > 0) {
          console.log(
            `Warning: missing recommended cookies: ${summary.missingRecommended.join(", ")}`,
          );
        }
      });
    });

  authCmd
    .command("import")
    .description("Import cookies from a JSON file, Netscape file, Cookie header, or stdin")
    .option("-f, --file <path>", "Path to cookie JSON or text file")
    .option("-c, --cookie <header>", "Inline Cookie header or JSON string")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      let raw = "";
      if (opts.file) {
        raw = fs.readFileSync(opts.file, "utf8");
      } else if (opts.cookie) {
        raw = opts.cookie;
      } else {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) {
          chunks.push(Buffer.from(chunk));
        }
        raw = Buffer.concat(chunks).toString("utf8");
      }
      const summary = client.importCookies(raw);
      printOutput(summary, opts.json, () => {
        console.log(`Imported cookies. Total stored: ${summary.totalCookies}`);
        console.log(
          `PSID=${summary.hasPsid}, SID=${summary.hasSid}, PSIDTS=${summary.hasPsidTs}, SAPISID=${summary.hasSapisid}`,
        );
      });
    });

  authCmd
    .command("rotate")
    .description("Rotate Google session cookies now")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.rotateCookies();
      printOutput(res, opts.json, () => {
        console.log(
          `RotateCookies HTTP ${res.status} (rotated=${res.rotated}, updated=${res.updatedCookieNames.join(", ") || "none"})`,
        );
      });
    });

  authCmd
    .command("logout")
    .description("Sign out by clearing encrypted cookies and browser-profile")
    .option("--keep-profile", "Keep Chrome/Edge browser-profile", false)
    .option("--notebooks", "Also delete local notebook alias store", false)
    .option("--all", "Clear cookies, browser-profile, and local notebook store", false)
    .option("--json", "Output JSON")
    .action((opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = client.logout({
        keepProfile: Boolean(opts.keepProfile),
        notebooks: Boolean(opts.notebooks),
        all: Boolean(opts.all),
      });
      printOutput(res, opts.json, () => {
        console.log(JSON.stringify(res, null, 2));
      });
    });

  // --- status & sync ---
  program
    .command("status")
    .description("Show authentication and synced schema status")
    .option("--rotate", "Test RotateCookies endpoint", false)
    .option("--quota", "Fetch NotebookLM account quota summary", false)
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const status = await client.status({
        testRotate: Boolean(opts.rotate),
        includeQuota: Boolean(opts.quota),
      });
      printOutput(status, opts.json, () => {
        console.log(`Data dir:       ${status.dataDir}`);
        console.log(
          `Cookies:        ${status.cookies.totalCookies} stored (PSID=${status.cookies.hasPsid}, SID=${status.cookies.hasSid}, SAPISID=${status.cookies.hasSapisid}, PSIDTS=${status.cookies.hasPsidTs})`,
        );
        console.log(`Authenticated:  ${status.authenticated}`);
        if (status.buildLabel) console.log(`Build label:    ${status.buildLabel}`);
        if (status.schema) {
          console.log(
            `Schema:         ${status.schema.source} (${Object.keys(status.schema.rpcids).length} RPCs)`,
          );
        }
        if (status.quota) {
          const features = status.quota.featureQuotas
            .map((f) => `${f.action}=${f.allowed ? "ok" : "limit"}`)
            .join(", ");
          console.log(
            `Quota:          tier=${status.quota.tierCode ?? "unknown"}${features ? ` (${features})` : ""}`,
          );
        }
        if (status.error) console.log(`Error:          ${status.error}`);
      });
    });

  program
    .command("sync-schema")
    .description("Force-sync WIZ keys, query path, and RPC IDs from live NotebookLM bundle")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const schema = await client.syncSchema(true);
      printOutput(schema, opts.json, () => {
        console.log(`Synced build: ${schema.buildLabel} (${schema.source})`);
        console.log(`Query path:   ${schema.queryPath}`);
        for (const [k, v] of Object.entries(schema.rpcids)) {
          console.log(`  ${k.padEnd(24)} -> ${v}`);
        }
      });
    });

  // --- notebooks ---
  const nbCmd = program
    .command("notebooks")
    .description("Manage notebooks");

  nbCmd
    .command("list")
    .description("List all notebooks")
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const list = await client.listNotebooks();
      printOutput({ notebooks: list }, opts.json, () => {
        for (const nb of list) {
          const aliasTag = nb.alias ? ` (alias: ${nb.alias})` : "";
          console.log(
            `- ${nb.title}${aliasTag} [${nb.id}] — ${nb.sourceCount} sources`,
          );
        }
      });
    });

  nbCmd
    .command("search <query>")
    .description("Search across notebooks by title, alias, or content")
    .option("--json", "Output JSON")
    .action(async (query, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.searchNotebooks(query);
      printOutput(res, opts.json, () => {
        console.log(
          `Search "${res.query}" (${res.source}, ${res.results.length} results):`,
        );
        for (const item of res.results) {
          const aliasTag = item.alias ? ` (alias: ${item.alias})` : "";
          const srcTag = item.sourceTitle ? ` [source: ${item.sourceTitle}]` : "";
          console.log(`- ${item.title}${aliasTag} [${item.notebookId}]${srcTag}`);
        }
      });
    });

  nbCmd
    .command("copy <notebook> [title]")
    .description("Duplicate an existing notebook")
    .option("--alias <name>", "Assign a local alias to the copied notebook")
    .option("--json", "Output JSON")
    .action(async (notebook, title, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.copyNotebook(notebook, title, opts.alias);
      printOutput(res, opts.json);
    });

  nbCmd
    .command("create <title>")
    .description("Create a new notebook")
    .option("--alias <name>", "Assign a local alias")
    .option("--json", "Output JSON")
    .action(async (title, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.createNotebook(title, opts.alias);
      printOutput(res, opts.json);
    });

  nbCmd
    .command("get <notebook>")
    .description("Inspect a notebook and its sources")
    .option("--json", "Output JSON")
    .action(async (notebook, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const detail = await client.getNotebook(notebook);
      printOutput(detail, opts.json);
    });

  nbCmd
    .command("rename <notebook> <title>")
    .description("Rename a notebook")
    .option("--json", "Output JSON")
    .action(async (notebook, title, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      await client.renameNotebook(notebook, title);
      printOutput({ notebook, title, renamed: true }, opts.json);
    });

  nbCmd
    .command("delete <notebook>")
    .description("Permanently delete a notebook")
    .option("--confirm", "Confirm permanent deletion", false)
    .option("--json", "Output JSON")
    .action(async (notebook, opts, cmd) => {
      if (!opts.confirm) {
        throw new Error("Pass --confirm to permanently delete a notebook.");
      }
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      await client.deleteNotebook(notebook);
      printOutput({ notebook, deleted: true }, opts.json);
    });

  nbCmd
    .command("summarize <notebook>")
    .description("Get AI summary and suggested questions for a notebook")
    .option("--json", "Output JSON")
    .action(async (notebook, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.summarizeNotebook(notebook);
      printOutput(res, opts.json);
    });

  nbCmd
    .command("prompts <notebook>")
    .description("Get AI-suggested prompts/questions for a notebook")
    .option("--surface <type>", "chat | quiz | flashcards", "chat")
    .option("--query <text>", "Optional topic filter")
    .option("-s, --source <ids...>", "Optional source IDs subset")
    .option("--json", "Output JSON")
    .action(async (notebook, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.suggestPrompts(notebook, {
        sourceIds: opts.source,
        surface: opts.surface,
        query: opts.query,
      });
      printOutput({ prompts: res }, opts.json);
    });

  nbCmd
    .command("report-suggestions <notebook>")
    .description("Get AI-suggested tailored report formats for a notebook")
    .option("-s, --source <ids...>", "Optional source IDs subset")
    .option("--json", "Output JSON")
    .action(async (notebook, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.generateReportSuggestions(notebook, opts.source);
      printOutput(res, opts.json);
    });

  // --- sources ---
  const srcCmd = program
    .command("sources")
    .description("Manage notebook sources");

  srcCmd
    .command("add-url <notebook> <urls...>")
    .description("Add one or more web URLs or YouTube videos as sources")
    .option("--json", "Output JSON")
    .action(async (notebook, urls: string[], opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res =
        urls.length === 1
          ? await client.addUrlSource(notebook, urls[0]!)
          : await client.addUrlSources(notebook, urls);
      printOutput(res, opts.json);
    });

  srcCmd
    .command("add-text <notebook> <title> <content>")
    .description("Add inline text as a source")
    .option("--json", "Output JSON")
    .action(async (notebook, title, content, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.addTextSource(notebook, title, content);
      printOutput(res, opts.json);
    });

  srcCmd
    .command("add-file <notebook> <filePaths...>")
    .description(
      "Upload or ingest one or more local files (.pdf, image, audio, video, .docx/.pptx/.xlsx/.epub, .md, .txt, code)",
    )
    .option("--json", "Output JSON")
    .action(async (notebook, filePaths: string[], opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res =
        filePaths.length === 1
          ? await client.addLocalFileSource(notebook, filePaths[0]!)
          : await client.addLocalFileSources(notebook, filePaths);
      printOutput(res, opts.json);
    });

  srcCmd
    .command("add-drive <notebook> <documentId>")
    .description("Add a Google Drive document as a source")
    .option("--title <title>", "Display title", "Drive Document")
    .option("--type <docType>", "doc | slides | sheets | pdf", "doc")
    .option("--json", "Output JSON")
    .action(async (notebook, documentId, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.addDriveSource(
        notebook,
        documentId,
        opts.title,
        opts.type,
      );
      printOutput(res, opts.json);
    });

  srcCmd
    .command("guide <sourceId>")
    .description("Get AI-generated summary and key topics for a source")
    .option("--json", "Output JSON")
    .action(async (sourceId, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const guide = await client.getSourceGuide(sourceId);
      printOutput({ sourceId, guide }, opts.json);
    });

  srcCmd
    .command("read <sourceId>")
    .description("Read full text content of an existing source")
    .option("--notebook <notebook>", "Optional notebook ID or alias context")
    .option("--json", "Output JSON")
    .action(async (sourceId, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.getSourceContent(sourceId, opts.notebook);
      printOutput(res, opts.json, () => {
        if (res.header) console.log(`# ${res.header}\n`);
        console.log(res.content ?? "(no plain-text content returned)");
      });
    });

  srcCmd
    .command("rename <sourceId> <title>")
    .description("Rename a source")
    .option("--json", "Output JSON")
    .action(async (sourceId, title, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      await client.renameSource(sourceId, title);
      printOutput({ sourceId, title, renamed: true }, opts.json);
    });

  srcCmd
    .command("freshness <sourceId>")
    .description("Check if a URL/Drive source has newer content")
    .option("--json", "Output JSON")
    .action(async (sourceId, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const freshness = await client.checkSourceFreshness(sourceId);
      printOutput({ sourceId, freshness }, opts.json);
    });

  srcCmd
    .command("sync <sourceId>")
    .description("Sync a Google Drive source to its latest content")
    .option("--json", "Output JSON")
    .action(async (sourceId, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const synced = await client.syncDriveSource(sourceId);
      printOutput({ sourceId, synced }, opts.json);
    });

  srcCmd
    .command("delete <sourceId>")
    .description("Permanently delete a source")
    .option("--confirm", "Confirm permanent deletion", false)
    .option("--json", "Output JSON")
    .action(async (sourceId, opts, cmd) => {
      if (!opts.confirm) {
        throw new Error("Pass --confirm to permanently delete a source.");
      }
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      await client.deleteSource(sourceId);
      printOutput({ sourceId, deleted: true }, opts.json);
    });

  // --- ask / query & chat ---
  program
    .command("ask <notebook> <query>")
    .alias("query")
    .description("Ask a grounded question against notebook sources")
    .option("-s, --source <ids...>", "Optional source IDs subset (supports note:<id>)")
    .option("-n, --note <ids...>", "Optional note IDs to include as context")
    .option("-c, --conversation <id>", "Continue a specific conversationId")
    .option("--continue", "Continue the latest conversation on this notebook", false)
    .option("--thinking", "Include reasoning trace if available", false)
    .option("--save-note <title>", "Save the answer as a note in the notebook")
    .option("--json", "Output JSON")
    .action(async (notebook, query, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.query(notebook, query, {
        sourceIds: opts.source,
        noteIds: opts.note,
        conversationId: opts.conversation,
        continueLast: Boolean(opts.continue),
        includeThinking: Boolean(opts.thinking),
      });
      const savedNote = opts.saveNote
        ? await client.createNote(notebook, opts.saveNote, res.answer)
        : undefined;
      const output = savedNote ? { ...res, savedNote } : res;
      printOutput(output, opts.json, () => {
        console.log(res.answer);
        if (savedNote) {
          console.log(`\nSaved note "${savedNote.title}" [${savedNote.noteId}]`);
        }
      });
    });

  const chatCmd = program
    .command("chat")
    .description("Manage notebook chat history and persona settings");

  chatCmd
    .command("history <notebook>")
    .option("--limit <n>", "Max turns to return", "50")
    .option("--json", "Output JSON")
    .action(async (notebook, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.getChatHistory(
        notebook,
        Number.parseInt(opts.limit, 10) || 50,
      );
      printOutput(res, opts.json);
    });

  chatCmd
    .command("configure <notebook>")
    .option("--goal <goal>", "default | learning_guide | custom", "default")
    .option("--prompt <text>", "Custom prompt when --goal custom")
    .option("--length <len>", "default | longer | shorter", "default")
    .option("--json", "Output JSON")
    .action(async (notebook, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      await client.configureChat(notebook, {
        goal: opts.goal,
        customPrompt: opts.prompt,
        responseLength: opts.length,
      });
      printOutput({ notebook, configured: true }, opts.json);
    });

  chatCmd
    .command("cancel <generationId>")
    .description("Cancel an active chat generation")
    .option("--notebook <notebook>", "Optional notebook ID or alias context")
    .option("--json", "Output JSON")
    .action(async (generationId, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.cancelChatGeneration(
        generationId,
        opts.notebook,
      );
      printOutput(res, opts.json);
    });

  chatCmd
    .command("clear <notebook>")
    .description("Delete chat history for a notebook")
    .option("--confirm", "Confirm permanent deletion", false)
    .option("--json", "Output JSON")
    .action(async (notebook, opts, cmd) => {
      if (!opts.confirm) {
        throw new Error("Pass --confirm to delete chat history.");
      }
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.deleteChatHistory(notebook);
      printOutput(res, opts.json);
    });

  // --- research ---
  const resCmd = program
    .command("research")
    .description("Run Web or Drive research");

  resCmd
    .command("start <notebook> <query>")
    .option("--source <type>", "web | drive", "web")
    .option("--mode <type>", "fast | deep", "fast")
    .option("--wait", "Wait until research completes", false)
    .option("--auto-import", "Import discovered sources after waiting", false)
    .option("--json", "Output JSON")
    .action(async (notebook, query, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.startResearch(notebook, query, {
        source: opts.source,
        mode: opts.mode,
        wait: Boolean(opts.wait),
        autoImport: Boolean(opts.autoImport),
      });
      printOutput(res, opts.json);
    });

  resCmd
    .command("poll <notebook>")
    .option("--json", "Output JSON")
    .action(async (notebook, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.pollResearch(notebook);
      printOutput(res, opts.json);
    });

  resCmd
    .command("cancel <notebook> [taskId]")
    .description("Cancel an in-progress research task")
    .option("--json", "Output JSON")
    .action(async (notebook, taskId, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.cancelResearch(notebook, taskId);
      printOutput(res, opts.json);
    });

  resCmd
    .command("import <notebook> <taskId>")
    .description("Import polled research sources JSON from file or stdin")
    .option("-f, --file <path>", "JSON file containing sources array from poll")
    .option("--include-summary", "Also import Deep Research summary text as a source", false)
    .option("--json", "Output JSON")
    .action(async (notebook, taskId, opts, cmd) => {
      const raw = opts.file
        ? fs.readFileSync(opts.file, "utf8")
        : await (async () => {
            const chunks: Buffer[] = [];
            for await (const chunk of process.stdin) {
              chunks.push(Buffer.from(chunk));
            }
            return Buffer.concat(chunks).toString("utf8");
          })();
      const parsed = JSON.parse(raw) as unknown;
      const sources = Array.isArray(parsed)
        ? parsed
        : ((parsed as { sources?: unknown[] }).sources ?? []);
      const summaryText =
        !Array.isArray(parsed) &&
        typeof (parsed as { summary?: unknown }).summary === "string"
          ? (parsed as { summary: string }).summary
          : undefined;
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const imported = await client.importResearchSources(
        notebook,
        taskId,
        sources as Parameters<typeof client.importResearchSources>[2],
        {
          includeSummary: Boolean(opts.includeSummary),
          ...(summaryText ? { summaryText } : {}),
        },
      );
      printOutput({ importedCount: imported.length, imported }, opts.json);
    });

  // --- studio ---
  const studioCmd = program
    .command("studio")
    .description("Generate and inspect Studio artifacts");

  studioCmd
    .command("status <notebook>")
    .option("--json", "Output JSON")
    .action(async (notebook, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.pollStudioStatus(notebook);
      printOutput({ artifacts: res }, opts.json);
    });

  studioCmd
    .command("create <notebook> <type>")
    .description(
      "Create artifact: audio|video|report|flashcards|quiz|infographic|slide_deck|data_table|mind_map",
    )
    .option("-s, --source <ids...>", "Optional source IDs subset")
    .option("-n, --note <ids...>", "Optional note IDs to include as context")
    .option("--lang <code>", "Language code", "en")
    .option("--focus <prompt>", "Focus prompt")
    .option("--report-type <type>", "Report template type or title")
    .option("--report-description <desc>", "Report description or instructions")
    .option("--title <title>", "Title (e.g. for mind_map)")
    .option("--audio-format <fmt>", "deep_dive | brief | critique | debate")
    .option("--audio-length <len>", "short | default | long")
    .option("--video-style <style>", "auto | classic | whiteboard | heritage | paper_craft | watercolor | anime | retro_print | kawaii")
    .option("--orientation <orient>", "landscape | portrait | square")
    .option("--quantity <qty>", "fewer | standard | more")
    .option("--difficulty <diff>", "easy | medium | hard")
    .option("--no-save-mind-map", "Do not save generated mind_map to the notebook")
    .option("--save", "Wait and download completed artifact locally", false)
    .option("--all-images", "Download all images when artifact has multiple media URLs", false)
    .option("-o, --output <path>", "Explicit output file path (implies --wait)")
    .option("--dir <dir>", "Directory to save downloaded artifact (implies --wait)")
    .option("--wait", "Wait until completion", false)
    .option("--timeout <ms>", "Polling timeout in milliseconds")
    .option("--json", "Output JSON")
    .action(async (notebook, type, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const saveMedia = Boolean(opts.save || opts.output || opts.dir);
      const wait = Boolean(opts.wait || saveMedia);
      const timeoutMs = opts.timeout ? Number.parseInt(opts.timeout, 10) : undefined;
      const res = await client.createStudioArtifact({
        notebook,
        type,
        sourceIds: opts.source,
        noteIds: opts.note,
        language: opts.lang,
        focusPrompt: opts.focus,
        reportType: opts.reportType,
        reportDescription: opts.reportDescription,
        title: opts.title,
        audioFormat: opts.audioFormat,
        audioLength: opts.audioLength,
        videoStyle: opts.videoStyle,
        orientation: opts.orientation,
        quantity: opts.quantity,
        difficulty: opts.difficulty,
        saveMindMap: opts.saveMindMap,
        saveMedia,
        allImages: Boolean(opts.allImages),
        outputDir: opts.dir,
        outputPath: opts.output,
        wait,
        ...(timeoutMs && Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
      });
      printOutput(res, opts.json);
    });

  studioCmd
    .command("choices <type>")
    .description(
      "Get customization choices for an artifact type (audio|report|video|flashcards|quiz|infographic|slide_deck|data_table)",
    )
    .option("--json", "Output JSON")
    .action(async (type, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.getArtifactCustomizationChoices(type);
      printOutput(res, opts.json);
    });

  studioCmd
    .command("get <notebook> <artifactId>")
    .description("Get interactive HTML or mind map tree for a completed artifact")
    .option("--json", "Output JSON")
    .action(async (notebook, artifactId, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.getArtifactContent(notebook, artifactId);
      printOutput(res, opts.json);
    });

  studioCmd
    .command("download <notebook> <artifactId>")
    .description("Download completed studio artifact media or text locally")
    .option("-o, --output <path>", "Explicit output file path")
    .option("--dir <dir>", "Output directory")
    .option("--all-images", "Download all images when artifact has multiple media URLs", false)
    .option("--json", "Output JSON")
    .action(async (notebook, artifactId, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.downloadStudioArtifact(notebook, artifactId, {
        outputPath: opts.output,
        outputDir: opts.dir,
        allImages: Boolean(opts.allImages),
      });
      printOutput(res, opts.json);
    });

  studioCmd
    .command("rename <notebook> <artifactId> <title>")
    .option("--json", "Output JSON")
    .action(async (notebook, artifactId, title, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      await client.renameArtifact(notebook, artifactId, title);
      printOutput({ notebook, artifactId, title, renamed: true }, opts.json);
    });

  studioCmd
    .command("export <notebook> <artifactId>")
    .option("--format <fmt>", "docs | sheets", "docs")
    .option("--title <title>", "Export title", "Export")
    .option("--json", "Output JSON")
    .action(async (notebook, artifactId, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.exportArtifact(
        notebook,
        artifactId,
        opts.format,
        opts.title,
      );
      printOutput(res, opts.json);
    });

  studioCmd
    .command("delete <notebook> <artifactId>")
    .option("--confirm", "Confirm permanent deletion", false)
    .option("--json", "Output JSON")
    .action(async (notebook, artifactId, opts, cmd) => {
      if (!opts.confirm) {
        throw new Error("Pass --confirm to delete a studio artifact.");
      }
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      await client.deleteStudioArtifact(notebook, artifactId);
      printOutput({ notebook, artifactId, deleted: true }, opts.json);
    });

  // --- notes ---
  const notesCmd = program
    .command("notes")
    .description("Manage notes and mind maps");

  notesCmd
    .command("list <notebook>")
    .option("--mind-maps", "List mind maps instead of notes", false)
    .option("--json", "Output JSON")
    .action(async (notebook, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const items = opts.mindMaps
        ? await client.listMindMaps(notebook)
        : await client.listNotes(notebook);
      printOutput({ items }, opts.json);
    });

  notesCmd
    .command("create <notebook> <title> [content]")
    .option("--json", "Output JSON")
    .action(async (notebook, title, content, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.createNote(notebook, title, content ?? "");
      printOutput(res, opts.json);
    });

  notesCmd
    .command("update <notebook> <noteId> <content>")
    .option("--title <title>", "Optional new title (preserves existing if omitted)")
    .option("--json", "Output JSON")
    .action(async (notebook, noteId, content, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      await client.updateNote(notebook, noteId, content, opts.title);
      printOutput({ notebook, noteId, updated: true }, opts.json);
    });

  notesCmd
    .command("delete <notebook> <noteId>")
    .option("--confirm", "Confirm permanent deletion", false)
    .option("--json", "Output JSON")
    .action(async (notebook, noteId, opts, cmd) => {
      if (!opts.confirm) {
        throw new Error("Pass --confirm to permanently delete a note.");
      }
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      await client.deleteNoteOrMindMap(notebook, noteId);
      printOutput({ notebook, noteId, deleted: true }, opts.json);
    });

  // --- share ---
  const shareCmd = program
    .command("share")
    .description("Manage notebook sharing and collaborators");

  shareCmd
    .command("status <notebook>")
    .option("--json", "Output JSON")
    .action(async (notebook, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const status = await client.getShareStatus(notebook);
      printOutput({ notebook, status }, opts.json);
    });

  shareCmd
    .command("public <notebook> <access>")
    .description("Set public link access: public | private")
    .option("--json", "Output JSON")
    .action(async (notebook, access, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const isPublic = access === "public" || access === "anyone_with_link";
      const res = await client.setNotebookPublic(notebook, isPublic);
      printOutput(res, opts.json);
    });

  shareCmd
    .command("user <notebook> <email> <role>")
    .description("Manage collaborator: editor | viewer | remove")
    .option("--no-notify", "Do not send notification email")
    .option("--message <text>", "Optional welcome message", "")
    .option("--json", "Output JSON")
    .action(async (notebook, email, role, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.setNotebookUserPermission(
        notebook,
        email,
        role,
        Boolean(opts.notify),
        opts.message ?? "",
      );
      printOutput(res, opts.json);
    });

  // --- mcp ---
  program
    .command("mcp")
    .description("Start the MCP stdio server")
    .action(async (_opts, cmd) => {
      await startMcpStdioServer(getAccountIndex(cmd));
    });

  return program;
}

export async function runCli(argv = process.argv): Promise<void> {
  const program = createCliProgram();
  await program.parseAsync(argv);
}
