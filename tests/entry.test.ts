import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  createCliProgram,
  createNotebookMcpServer,
  getAccountIndex,
  NotebookAssistantClient,
} from "../dist/index.js";

test("src/index.ts exports library, CLI, and MCP entrypoints without side effects", () => {
  assert.equal(typeof NotebookAssistantClient, "function");
  assert.equal(typeof createNotebookMcpServer, "function");

  const program = createCliProgram();
  const commandNames = program.commands.map((c) => c.name());
  assert.ok(commandNames.includes("auth"));
  assert.ok(commandNames.includes("status"));
  assert.ok(commandNames.includes("sync-schema"));
  assert.ok(commandNames.includes("notebooks"));
  assert.ok(commandNames.includes("sources"));
  assert.ok(commandNames.includes("ask"));
  assert.ok(commandNames.includes("chat"));
  assert.ok(commandNames.includes("research"));
  assert.ok(commandNames.includes("studio"));
  assert.ok(commandNames.includes("notes"));
  assert.ok(commandNames.includes("share"));
  assert.ok(commandNames.includes("mcp"));

  const statusCmd = program.commands.find((c) => c.name() === "status")!;
  assert.ok(statusCmd.options.some((o) => o.long === "--quota"));

  const nbCmd = program.commands.find((c) => c.name() === "notebooks")!;
  const nbSubs = nbCmd.commands.map((c) => c.name());
  assert.ok(nbSubs.includes("search"));
  assert.ok(nbSubs.includes("copy"));
  assert.ok(nbSubs.includes("report-suggestions"));

  const srcCmd = program.commands.find((c) => c.name() === "sources")!;
  const addUrlCmd = srcCmd.commands.find((c) => c.name() === "add-url")!;
  const addFileCmd = srcCmd.commands.find((c) => c.name() === "add-file")!;
  assert.equal(addUrlCmd.registeredArguments[1]?.variadic, true);
  assert.equal(addFileCmd.registeredArguments[1]?.variadic, true);

  const askCmd = program.commands.find((c) => c.name() === "ask")!;
  assert.ok(askCmd.options.some((o) => o.long === "--save-note"));

  const chatCmd = program.commands.find((c) => c.name() === "chat")!;
  assert.ok(chatCmd.commands.some((c) => c.name() === "cancel"));

  const resCmd = program.commands.find((c) => c.name() === "research")!;
  assert.ok(resCmd.commands.some((c) => c.name() === "cancel"));
  const resImportCmd = resCmd.commands.find((c) => c.name() === "import")!;
  assert.ok(resImportCmd.options.some((o) => o.long === "--include-summary"));

  const studioCmd = program.commands.find((c) => c.name() === "studio")!;
  assert.ok(studioCmd.commands.some((c) => c.name() === "choices"));
  const studioCreateCmd = studioCmd.commands.find((c) => c.name() === "create")!;
  assert.ok(studioCreateCmd.options.some((o) => o.long === "--note"));
  assert.ok(studioCreateCmd.options.some((o) => o.long === "--report-type"));
  assert.ok(studioCreateCmd.options.some((o) => o.long === "--report-description"));
  assert.ok(studioCreateCmd.options.some((o) => o.long === "--all-images"));
  const studioDownloadCmd = studioCmd.commands.find((c) => c.name() === "download")!;
  assert.ok(studioDownloadCmd.options.some((o) => o.long === "--all-images"));
});

test("getAccountIndex prefers --account over NOTEBOOK_ACCOUNT_INDEX", () => {
  const prev = process.env.NOTEBOOK_ACCOUNT_INDEX;
  try {
    process.env.NOTEBOOK_ACCOUNT_INDEX = "3";

    const p1 = createCliProgram();
    let captured1 = -1;
    p1.commands.find((c) => c.name() === "mcp")!.action((_opts, cmd) => {
      captured1 = getAccountIndex(cmd);
    });
    p1.parse(["node", "notebook-assistant", "mcp"]);
    assert.equal(captured1, 3);

    const p2 = createCliProgram();
    let captured2 = -1;
    p2.commands.find((c) => c.name() === "mcp")!.action((_opts, cmd) => {
      captured2 = getAccountIndex(cmd);
    });
    p2.parse(["node", "notebook-assistant", "-a", "2", "mcp"]);
    assert.equal(captured2, 2);
  } finally {
    if (prev === undefined) {
      delete process.env.NOTEBOOK_ACCOUNT_INDEX;
    } else {
      process.env.NOTEBOOK_ACCOUNT_INDEX = prev;
    }
  }
});

test("dist/index.js runs as unified CLI entrypoint and reports package version", () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")) as {
    version: string;
  };
  const entryPath = path.resolve("dist/index.js");
  const res = spawnSync(process.execPath, [entryPath, "--help"], {
    encoding: "utf8",
  });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Usage: notebook-assistant/);
  assert.match(res.stdout, /\bmcp\b/);

  const verRes = spawnSync(process.execPath, [entryPath, "--version"], {
    encoding: "utf8",
  });
  assert.equal(verRes.status, 0);
  assert.equal(verRes.stdout.trim(), pkg.version);
});

test("MCP stdio server lists all 8 tools and exits cleanly on stdin close", async () => {
  const entryPath = path.resolve("dist/index.js");
  const child = spawn(process.execPath, [entryPath, "mcp"], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdout = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString("utf8");
  });

  const initMsg = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" },
    },
  });
  const listMsg = JSON.stringify({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  });

  child.stdin.write(`${initMsg}\n${listMsg}\n`);
  await new Promise((r) => setTimeout(r, 400));
  child.stdin.end();

  const code = await new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve(null);
    }, 4000);
    child.on("close", (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });

  assert.equal(code, 0);
  const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")) as {
    version: string;
  };
  const lines = stdout
    .trim()
    .split(/\r?\n/)
    .map(
      (l) =>
        JSON.parse(l) as {
          id?: number;
          result?: {
            serverInfo?: {
              name?: string;
              title?: string;
              version?: string;
              description?: string;
            };
            instructions?: string;
            tools?: Array<{
              name: string;
              annotations?: {
                readOnlyHint?: boolean;
                destructiveHint?: boolean;
              };
              inputSchema?: {
                properties?: Record<string, unknown>;
              };
            }>;
          };
        },
    );

  const initResp = lines.find((l) => l.id === 1);
  assert.equal(initResp?.result?.serverInfo?.version, pkg.version);
  assert.equal(initResp?.result?.serverInfo?.title, "Notebook Assistant");
  assert.ok(
    initResp?.result?.serverInfo?.description?.includes("Gemini Notebook"),
  );

  const listResp = lines.find((l) => l.id === 2);
  const tools = listResp?.result?.tools ?? [];
  const toolNames = tools.map((t) => t.name).sort();
  assert.deepEqual(toolNames, [
    "notebook_delete",
    "notebook_list",
    "notebook_manage",
    "notebook_query",
    "notebook_research",
    "notebook_sources",
    "notebook_status",
    "notebook_studio",
  ]);

  const byName = new Map(tools.map((t) => [t.name, t]));
  assert.equal(byName.get("notebook_status")?.annotations?.readOnlyHint, true);
  assert.equal(byName.get("notebook_list")?.annotations?.readOnlyHint, true);
  assert.equal(byName.get("notebook_delete")?.annotations?.destructiveHint, true);

  assert.ok("includeQuota" in (byName.get("notebook_status")?.inputSchema?.properties ?? {}));
  assert.ok("artifactType" in (byName.get("notebook_list")?.inputSchema?.properties ?? {}));
  assert.ok("urls" in (byName.get("notebook_sources")?.inputSchema?.properties ?? {}));
  assert.ok("filePaths" in (byName.get("notebook_sources")?.inputSchema?.properties ?? {}));
  assert.ok("includeSummary" in (byName.get("notebook_research")?.inputSchema?.properties ?? {}));
  assert.ok("summaryText" in (byName.get("notebook_research")?.inputSchema?.properties ?? {}));
  assert.ok("noteIds" in (byName.get("notebook_studio")?.inputSchema?.properties ?? {}));
  assert.ok("reportType" in (byName.get("notebook_studio")?.inputSchema?.properties ?? {}));
  assert.ok("reportDescription" in (byName.get("notebook_studio")?.inputSchema?.properties ?? {}));
  assert.ok("allImages" in (byName.get("notebook_studio")?.inputSchema?.properties ?? {}));
});
