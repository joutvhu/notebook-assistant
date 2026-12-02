import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  findLocalBrowserExecutable,
  getBrowserProfileDir,
  parseWizGlobalDataFromHtml,
} from "../../dist/index.js";
import {
  buildDomInspectExpression,
  cloneBrowserProfile,
  diffUiTrees,
  shouldCaptureResponseBody,
} from "./cdp-helpers.mjs";
import { analyzeCaptureAndWriteReport } from "./har-analyzer.mjs";
import {
  CAPTURES_DIR,
  CLONED_PROFILE_DIR,
  ensureDir,
  isSubPath,
  makeTimestampSlug,
  resolveProbeOutputPath,
  TMP_PROBE_ROOT,
  writeJsonUtf8,
} from "./paths.mjs";
import {
  collectSecretsFromWiz,
  redactObject,
  redactString,
  redactUrl,
} from "./redact.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function printHelp() {
  console.log(`notebook-assistant dev-probe cdp-recorder (development-only CDP toolkit)

Usage:
  node scripts/dev-probe/cdp-recorder.mjs <subcommand> [options]

Subcommands:
  open                 Clone profile -> launch headed Chrome/Edge -> attach CDP
                       Network listeners -> record sanitized requests/responses
                       to tmp/dev-probe/captures/<timestamp>/ (never passes
                       --remote-debugging-port for login).
  inspect-ui           Inspect visible Gemini Notebook DOM (notebook, source,
                       studio, input controls) into ui-tree.json (+ optional
                       screenshot & --diff).
  diff-ui <a.json> <b.json>
                       Compare two saved ui-tree.json snapshots offline.
  probe                Interact with NotebookLM (--prompt "..." and optional
                       --click "..."), capture sanitized network traffic, and
                       run doctor analysis on the capture.

Options:
  --url <url>          Target URL (default: https://notebook.google.com/)
  --account <n>        Account index when using default URL (default: 0)
  --browser <name>     auto | chrome | edge (default: auto)
  --profile <dir>      Source browser profile directory to clone
                       (default: %LOCALAPPDATA%\\notebook-assistant\\browser-profile)
  --duration <sec>     For "open": auto-stop after <sec> seconds
  --analyze            Run doctor analysis after capture
  --no-analyze         Skip doctor analysis after capture
  --wait-ms <ms>       Extra wait after page ready before inspecting/probing (default: 1500)
  --screenshot         For "inspect-ui": also save screenshot.png in capture dir
  --diff <prev.json>   For "inspect-ui": diff against previous ui-tree.json
  --prompt <text>      For "probe": prompt text to type and submit
  --click <target>     For "probe": CSS selector or accessible label/text to click before typing
  --timeout-ms <ms>    For "probe": timeout waiting for query traffic (default: 60000)
  --out <path>         Custom output file or directory under tmp/dev-probe/
  --json               Print machine-readable JSON output
  -h, --help           Show this help
`);
}

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--analyze") {
      flags.analyze = true;
    } else if (arg === "--no-analyze") {
      flags.analyze = false;
    } else if (arg === "--screenshot") {
      flags.screenshot = true;
    } else if (arg === "--url" && argv[i + 1]) {
      flags.url = argv[++i];
    } else if (arg === "--account" && argv[i + 1]) {
      flags.account = Number.parseInt(argv[++i], 10) || 0;
    } else if (arg === "--browser" && argv[i + 1]) {
      flags.browser = argv[++i];
    } else if (arg === "--profile" && argv[i + 1]) {
      flags.profile = argv[++i];
    } else if (arg === "--duration" && argv[i + 1]) {
      flags.durationSec = Number.parseFloat(argv[++i]);
    } else if (arg === "--wait-ms" && argv[i + 1]) {
      flags.waitMs = Number.parseInt(argv[++i], 10);
    } else if (arg === "--diff" && argv[i + 1]) {
      flags.diff = argv[++i];
    } else if (arg === "--prompt" && argv[i + 1]) {
      flags.prompt = argv[++i];
    } else if (arg === "--click" && argv[i + 1]) {
      flags.click = argv[++i];
    } else if (arg === "--timeout-ms" && argv[i + 1]) {
      flags.timeoutMs = Number.parseInt(argv[++i], 10);
    } else if (arg === "--out" && argv[i + 1]) {
      flags.out = argv[++i];
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

class CdpSessionClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();

    this.ws.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || "CDP error"));
          } else {
            entry.resolve(msg.result);
          }
        }
        return;
      }
      if (msg.method) {
        const set = this.listeners.get(msg.method);
        if (set) {
          for (const fn of set) {
            try {
              fn(msg.params ?? {});
            } catch {
              // ignore
            }
          }
        }
      }
    });

    this.ws.addEventListener("close", () => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error("CDP WebSocket closed"));
      }
      this.pending.clear();
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        ws.removeEventListener("error", onError);
        resolve();
      };
      const onError = () => {
        ws.removeEventListener("open", onOpen);
        reject(new Error(`Failed to connect CDP WebSocket: ${wsUrl}`));
      };
      ws.addEventListener("open", onOpen, { once: true });
      ws.addEventListener("error", onError, { once: true });
    });
    return new CdpSessionClient(ws);
  }

  on(method, fn) {
    if (!this.listeners.has(method)) {
      this.listeners.set(method, new Set());
    }
    this.listeners.get(method).add(fn);
  }

  call(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForDebuggerPort(proc, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for browser DevTools port"));
    }, timeoutMs);

    const onData = (chunk) => {
      buffer += chunk.toString("utf8");
      const m = buffer.match(/DevTools listening on ws:\/\/[^:]+:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        proc.stderr?.off("data", onData);
        resolve(Number.parseInt(m[1], 10));
      }
    };

    proc.stderr?.on("data", onData);
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited prematurely with code ${code ?? -1}`));
    });
  });
}

async function getPageTarget(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  const list = await res.json();
  const page =
    list.find(
      (t) =>
        t.type === "page" &&
        (t.url.includes("notebook.google.com") ||
          t.url.includes("notebooklm.google.com")),
    ) ?? list.find((t) => t.type === "page");
  if (!page?.webSocketDebuggerUrl) {
    throw new Error("No debuggable page target exposed by browser");
  }
  return page;
}

function buildTargetUrl(flags) {
  if (flags.url) return flags.url;
  return flags.account && flags.account > 0
    ? `https://notebook.google.com/?authuser=${flags.account}`
    : "https://notebook.google.com/";
}

async function launchRecordedBrowser(flags, captureDir) {
  const exe = findLocalBrowserExecutable(flags.browser ?? "auto");
  if (!exe) {
    throw new Error("Could not find Chrome or Edge executable.");
  }

  const srcProfile = flags.profile ?? getBrowserProfileDir();
  const clonedDir = path.join(CLONED_PROFILE_DIR, makeTimestampSlug());
  const cloneInfo = cloneBrowserProfile(srcProfile, clonedDir);
  const startUrl = buildTargetUrl(flags);

  const proc = spawn(
    exe,
    [
      "--remote-debugging-port=0",
      `--user-data-dir=${clonedDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      startUrl,
    ],
    { stdio: ["ignore", "ignore", "pipe"], windowsHide: false },
  );

  const port = await waitForDebuggerPort(proc);
  await sleep(700);
  const target = await getPageTarget(port);
  const cdp = await CdpSessionClient.connect(target.webSocketDebuggerUrl);
  await cdp.call("Network.enable");
  await cdp.call("Page.enable");
  await cdp.call("Runtime.enable");

  const entriesByReqId = new Map();
  const orderedEntries = [];
  const secrets = new Set();

  cdp.on("Network.requestWillBeSent", (params) => {
    const req = params.request ?? {};
    const entry = {
      requestId: params.requestId,
      method: req.method ?? "GET",
      url: req.url ?? "",
      status: 0,
      mimeType: "",
      requestHeaders: req.headers ?? {},
      responseHeaders: {},
      requestBody: req.postData ?? "",
      responseBody: "",
    };
    entriesByReqId.set(params.requestId, entry);
    orderedEntries.push(entry);
  });

  cdp.on("Network.responseReceived", (params) => {
    const entry = entriesByReqId.get(params.requestId);
    if (!entry) return;
    entry.status = Number(params.response?.status ?? 0);
    entry.mimeType = params.response?.mimeType ?? "";
    entry.responseHeaders = params.response?.headers ?? {};
  });

  cdp.on("Network.loadingFinished", async (params) => {
    const entry = entriesByReqId.get(params.requestId);
    if (!entry) return;
    if (!shouldCaptureResponseBody(entry.url, entry.mimeType)) return;
    try {
      const bodyRes = await cdp.call("Network.getResponseBody", {
        requestId: params.requestId,
      });
      const text = bodyRes.base64Encoded
        ? Buffer.from(bodyRes.body ?? "", "base64").toString("utf8")
        : String(bodyRes.body ?? "");
      entry.responseBody = text;
      if (
        /^https:\/\/notebook(?:lm)?\.google\.com\//i.test(entry.url) &&
        text.includes("WIZ_global_data")
      ) {
        const wiz = parseWizGlobalDataFromHtml(text);
        for (const s of collectSecretsFromWiz(wiz)) secrets.add(s);
      }
    } catch {
      // ignore unavailable bodies
    }
  });

  const finalizeCapture = () => {
    const extraSecrets = [...secrets];
    const sanitized = redactObject(
      {
        capturedAt: new Date().toISOString(),
        targetUrl: redactUrl(startUrl, extraSecrets),
        profileClone: cloneInfo,
        entries: orderedEntries.map((e) => ({
          method: e.method,
          url: redactUrl(e.url, extraSecrets),
          status: e.status,
          mimeType: e.mimeType,
          requestHeaders: e.requestHeaders,
          responseHeaders: e.responseHeaders,
          requestBody: redactString(e.requestBody, extraSecrets),
          responseBody: redactString(e.responseBody, extraSecrets),
        })),
      },
      extraSecrets,
    );
    const captureJsonPath = path.join(captureDir, "capture.json");
    writeJsonUtf8(captureJsonPath, sanitized);
    return captureJsonPath;
  };

  return { proc, cdp, cloneInfo, finalizeCapture };
}

async function main() {
  const { positionals, flags } = parseCliArgs(process.argv.slice(2));
  const sub = positionals[0];
  if (!sub || flags.help) {
    printHelp();
    return;
  }

  if (sub === "diff-ui") {
    const aPath = positionals[1];
    const bPath = positionals[2];
    if (!aPath || !bPath) {
      throw new Error("Usage: cdp-recorder.mjs diff-ui <a.json> <b.json>");
    }
    const prev = JSON.parse(fs.readFileSync(path.resolve(aPath), "utf8"));
    const next = JSON.parse(fs.readFileSync(path.resolve(bPath), "utf8"));
    const diff = diffUiTrees(prev, next);
    console.log(JSON.stringify(diff, null, 2));
    return;
  }

  const ts = makeTimestampSlug();
  const captureDir = flags.out
    ? resolveProbeOutputPath(flags.out, CAPTURES_DIR, ts)
    : ensureDir(path.join(CAPTURES_DIR, ts));
  ensureDir(captureDir);

  if (!isSubPath(TMP_PROBE_ROOT, captureDir)) {
    throw new Error(`Invalid capture directory: ${captureDir}`);
  }

  const { proc, cdp, finalizeCapture } = await launchRecordedBrowser(
    flags,
    captureDir,
  );

  try {
    if (sub === "open") {
      if (flags.durationSec && flags.durationSec > 0) {
        await sleep(flags.durationSec * 1000);
      } else {
        await new Promise((resolve) => {
          proc.once("exit", resolve);
          process.once("SIGINT", resolve);
        });
      }
    } else if (sub === "inspect-ui") {
      await sleep(flags.waitMs ?? 2500);
      const evalRes = await cdp.call("Runtime.evaluate", {
        expression: buildDomInspectExpression(),
        returnByValue: true,
      });
      const tree = evalRes?.result?.value ?? {};
      const treePath = path.join(captureDir, "ui-tree.json");
      writeJsonUtf8(treePath, tree);
      if (flags.screenshot) {
        const shot = await cdp.call("Page.captureScreenshot", {
          format: "png",
        });
        if (shot?.data) {
          fs.writeFileSync(
            path.join(captureDir, "screenshot.png"),
            Buffer.from(shot.data, "base64"),
          );
        }
      }
      if (flags.diff) {
        const prev = JSON.parse(
          fs.readFileSync(path.resolve(flags.diff), "utf8"),
        );
        writeJsonUtf8(
          path.join(captureDir, "ui-diff.json"),
          diffUiTrees(prev, tree),
        );
      }
      if (flags.json) {
        console.log(JSON.stringify({ captureDir, treePath, tree }, null, 2));
      } else {
        console.log(`Saved UI snapshot: ${treePath}`);
      }
    } else if (sub === "probe") {
      await sleep(flags.waitMs ?? 2500);
      if (flags.click) {
        const targetLit = JSON.stringify(flags.click);
        await cdp.call("Runtime.evaluate", {
          expression: `(() => {
            const t = ${targetLit};
            const el = document.querySelector(t) || Array.from(document.querySelectorAll('button,[role="button"],a')).find(e => (e.getAttribute('aria-label')||'').includes(t) || (e.innerText||'').includes(t));
            if (el) el.click();
            return Boolean(el);
          })()`,
          returnByValue: true,
        });
        await sleep(800);
      }
      if (flags.prompt) {
        const promptLit = JSON.stringify(flags.prompt);
        await cdp.call("Runtime.evaluate", {
          expression: `(() => {
            const box = document.querySelector('textarea, [contenteditable="true"]');
            if (!box) return false;
            box.focus();
            if ('value' in box) {
              box.value = ${promptLit};
              box.dispatchEvent(new Event('input', { bubbles: true }));
            } else {
              box.textContent = ${promptLit};
              box.dispatchEvent(new Event('input', { bubbles: true }));
            }
            return true;
          })()`,
          returnByValue: true,
        });
        await sleep(300);
        await cdp.call("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
        });
        await cdp.call("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
        });
      }
      await sleep(flags.timeoutMs ?? 8000);
    } else {
      throw new Error(`Unknown subcommand: ${sub}`);
    }

    const captureJsonPath = finalizeCapture();
    const shouldAnalyze =
      flags.analyze === true || (sub === "probe" && flags.analyze !== false);
    if (shouldAnalyze) {
      const { reportPath } = analyzeCaptureAndWriteReport(captureDir, {
        timestampSlug: ts,
      });
      console.log(`Capture: ${captureJsonPath}\nReport:  ${reportPath}`);
    } else if (sub !== "inspect-ui") {
      console.log(`Capture saved: ${captureJsonPath}`);
    }
  } finally {
    cdp.close();
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
