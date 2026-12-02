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
    .option("--json", "Output JSON")
    .action(async (opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const status = await client.status({ testRotate: Boolean(opts.rotate) });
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

  // --- sources ---
  const srcCmd = program
    .command("sources")
    .description("Manage notebook sources");

  srcCmd
    .command("add-url <notebook> <url>")
    .description("Add a web URL or YouTube video as a source")
    .option("--json", "Output JSON")
    .action(async (notebook, url, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.addUrlSource(notebook, url);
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
    .command("add-file <notebook> <filePath>")
    .description("Ingest a local .pdf, .md, .txt, or code file as a source")
    .option("--json", "Output JSON")
    .action(async (notebook, filePath, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.addLocalFileSource(notebook, filePath);
      printOutput(res, opts.json);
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

  // --- ask / query ---
  program
    .command("ask <notebook> <query>")
    .alias("query")
    .description("Ask a grounded question against notebook sources")
    .option("-s, --source <ids...>", "Optional source IDs subset")
    .option("-c, --conversation <id>", "Continue a specific conversationId")
    .option("--continue", "Continue the latest conversation on this notebook", false)
    .option("--thinking", "Include reasoning trace if available", false)
    .option("--json", "Output JSON")
    .action(async (notebook, query, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.query(notebook, query, {
        sourceIds: opts.source,
        conversationId: opts.conversation,
        continueLast: Boolean(opts.continue),
        includeThinking: Boolean(opts.thinking),
      });
      printOutput(res, opts.json, () => {
        console.log(res.answer);
      });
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
    .option("--lang <code>", "Language code", "en")
    .option("--focus <prompt>", "Focus prompt")
    .option("--wait", "Wait until completion", false)
    .option("--json", "Output JSON")
    .action(async (notebook, type, opts, cmd) => {
      const client = new NotebookAssistantClient(getAccountIndex(cmd));
      const res = await client.createStudioArtifact({
        notebook,
        type,
        language: opts.lang,
        focusPrompt: opts.focus,
        wait: Boolean(opts.wait),
      });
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
