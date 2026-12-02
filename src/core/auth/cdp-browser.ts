import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getBrowserProfileDir } from "../config/paths.js";
import { withFileLock } from "../transport/lock.js";
import { StoredCookie } from "./cookie-store.js";

interface CdpTarget {
  id: string;
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
        };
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
        }
      } catch {
        // ignore malformed frames
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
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
    return new CdpClient(ws);
  }

  call<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

export interface BrowserLoginOptions {
  accountIndex?: number;
  browser?: "auto" | "chrome" | "edge";
  timeoutMs?: number;
  onStatus?: (msg: string) => void;
}

export function findLocalBrowserExecutable(
  preferred: "auto" | "chrome" | "edge" = "auto",
): string | null {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const localApp = process.env.LOCALAPPDATA || "";
    const chromePaths = [
      path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(localApp, "Google", "Chrome", "Application", "chrome.exe"),
    ];
    const edgePaths = [
      path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    ];
    if (preferred === "chrome") candidates.push(...chromePaths, ...edgePaths);
    else if (preferred === "edge") candidates.push(...edgePaths, ...chromePaths);
    else candidates.push(...chromePaths, ...edgePaths);
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/microsoft-edge",
    );
  }

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForDebuggerPort(
  proc: ChildProcess,
  timeoutMs = 15_000,
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for browser DevTools port"));
    }, timeoutMs);

    const onData = (chunk: Buffer) => {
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

async function getPageTarget(
  port: number,
  timeoutMs = 8_000,
): Promise<CdpTarget> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = (await res.json()) as CdpTarget[];
        const page =
          list.find(
            (t) =>
              t.type === "page" &&
              (t.url.includes("notebook.google.com") ||
                t.url.includes("notebooklm.google.com")),
          ) ?? list.find((t) => t.type === "page");
        if (page?.webSocketDebuggerUrl) {
          return page;
        }
      }
    } catch {
      // retry until DevTools target list is ready
    }
    if (Date.now() >= deadline) {
      throw new Error("No debuggable page target exposed by browser");
    }
    await sleep(250);
  }
}

function buildNotebookStartUrl(accountIndex?: number): string {
  if (accountIndex && accountIndex > 0) {
    return `https://notebook.google.com/?authuser=${accountIndex}`;
  }
  return "https://notebook.google.com/";
}

function isGoogleAuthCookieDomain(rawDomain: string): boolean {
  const d = rawDomain.trim().toLowerCase().replace(/^\./, "");
  return (
    d === "google.com" ||
    d.endsWith(".google.com") ||
    /^([a-z0-9-]+\.)*google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(d)
  );
}

/**
 * Two-phase clean browser login:
 * Phase 1: Launches Chrome/Edge WITHOUT `--remote-debugging-port` or automation
 * flags so Google Sign-In treats it as a standard browser. The user signs in
 * to NotebookLM and closes the browser window.
 * Phase 2: Launches headless Chrome/Edge with `--remote-debugging-port=0` on
 * the same profile directory to extract all authenticated cookies via CDP.
 */
export async function loginWithBrowser(
  options: BrowserLoginOptions = {},
): Promise<StoredCookie[]> {
  const exe = findLocalBrowserExecutable(options.browser ?? "auto");
  if (!exe) {
    throw new Error(
      "Could not find Google Chrome or Microsoft Edge. Use `auth import` instead.",
    );
  }

  const profileDir = getBrowserProfileDir();
  fs.mkdirSync(profileDir, { recursive: true });
  const startUrl = buildNotebookStartUrl(options.accountIndex);

  options.onStatus?.(
    `Opening clean browser (${path.basename(exe)}) without remote-debugging flags...\n` +
      "1) Sign in to Google Gemini Notebook (notebook.google.com) in the opened window.\n" +
      "2) Once your notebooks load, CLOSE that browser window to finish cookie capture.",
  );

  const loginProc = spawn(
    exe,
    [
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      startUrl,
    ],
    { stdio: "ignore", windowsHide: false },
  );

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        loginProc.kill();
      } catch {
        // ignore
      }
      reject(new Error("Timed out waiting for login browser window to close."));
    }, options.timeoutMs ?? 300_000);

    loginProc.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    loginProc.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  await sleep(800);
  options.onStatus?.("Extracting session cookies from saved browser profile...");

  const cdpProc = spawn(
    exe,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      startUrl,
    ],
    { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
  );

  let client: CdpClient | null = null;
  try {
    const port = await waitForDebuggerPort(cdpProc);
    await sleep(1000);
    const target = await getPageTarget(port);
    client = await CdpClient.connect(target.webSocketDebuggerUrl!);
    await client.call("Network.enable");
    await client.call("Runtime.enable");

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const { cookies } = await client.call<{ cookies: StoredCookie[] }>(
        "Network.getAllCookies",
      );
      const googleCookies = cookies.filter((c) =>
        isGoogleAuthCookieDomain(c.domain),
      );
      const hasPsid = googleCookies.some(
        (c) =>
          (c.name === "__Secure-1PSID" || c.name === "SID") &&
          c.value.length > 10,
      );
      const hasSapisid = googleCookies.some(
        (c) =>
          (c.name === "SAPISID" || c.name === "__Secure-3PAPISID") &&
          c.value.length > 5,
      );
      if (hasPsid && hasSapisid) {
        return googleCookies;
      }
      await sleep(500);
    }

    throw new Error(
      "Session cookies were not found in the browser profile. Make sure you completed Google sign-in to notebook.google.com before closing the browser window.",
    );
  } finally {
    client?.close();
    try {
      cdpProc.kill();
    } catch {
      // ignore
    }
  }
}

/**
 * Silent headless cookie refresh using the persistent `browser-profile/`
 * created during `auth login`.
 */
export async function refreshCookiesWithBrowserProfile(
  options: {
    accountIndex?: number;
    browser?: "auto" | "chrome" | "edge";
    timeoutMs?: number;
  } = {},
): Promise<StoredCookie[] | null> {
  if (process.env.NOTEBOOK_NO_BROWSER_REFRESH === "1") {
    return null;
  }

  const profileDir = getBrowserProfileDir();
  if (!fs.existsSync(profileDir)) {
    return null;
  }

  const exe = findLocalBrowserExecutable(options.browser ?? "auto");
  if (!exe) {
    return null;
  }

  const startUrl = buildNotebookStartUrl(options.accountIndex);
  const timeoutMs = options.timeoutMs ?? 20_000;

  return withFileLock(
    "browser-refresh",
    async () => {
      const cdpProc = spawn(
        exe,
        [
          "--headless=new",
          "--remote-debugging-port=0",
          `--user-data-dir=${profileDir}`,
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-gpu",
          startUrl,
        ],
        { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
      );

      let client: CdpClient | null = null;
      try {
        const port = await waitForDebuggerPort(cdpProc, 15_000);
        await sleep(500);
        const target = await getPageTarget(port);
        client = await CdpClient.connect(target.webSocketDebuggerUrl!);
        await client.call("Network.enable");
        await client.call("Runtime.enable");

        const deadline = Date.now() + timeoutMs;
        let sawSignInSince = 0;

        while (Date.now() < deadline) {
          const stateRes = await client
            .call<{
              result?: {
                value?: {
                  host: string;
                  pathname: string;
                  ready: string;
                  hasSnlm0e: boolean;
                };
              };
            }>("Runtime.evaluate", {
              expression:
                "({ host: location.hostname, pathname: location.pathname, ready: document.readyState, hasSnlm0e: Boolean(window.WIZ_global_data && window.WIZ_global_data.SNlM0e) })",
              returnByValue: true,
            })
            .catch(() => null);

          const st = stateRes?.result?.value;
          if (
            (st?.host === "notebook.google.com" ||
              st?.host === "notebooklm.google.com") &&
            st.hasSnlm0e
          ) {
            await sleep(250);
            const { cookies } = await client.call<{ cookies: StoredCookie[] }>(
              "Network.getAllCookies",
            );
            const googleCookies = cookies.filter((c) =>
              isGoogleAuthCookieDomain(c.domain),
            );
            const hasPsid = googleCookies.some(
              (c) =>
                (c.name === "__Secure-1PSID" || c.name === "SID") &&
                c.value.length > 10,
            );
            const hasSapisid = googleCookies.some(
              (c) =>
                (c.name === "SAPISID" || c.name === "__Secure-3PAPISID") &&
                c.value.length > 5,
            );
            if (hasPsid && hasSapisid) {
              return googleCookies;
            }
          }

          if (
            st?.host === "accounts.google.com" &&
            st.ready === "complete" &&
            (st.pathname.includes("/signin") ||
              st.pathname.includes("/ServiceLogin") ||
              st.pathname.includes("/challenge"))
          ) {
            if (!sawSignInSince) sawSignInSince = Date.now();
            if (Date.now() - sawSignInSince > 4_000) {
              return null;
            }
          } else {
            sawSignInSince = 0;
          }

          await sleep(400);
        }

        return null;
      } catch {
        return null;
      } finally {
        client?.close();
        try {
          cdpProc.kill();
        } catch {
          // ignore
        }
      }
    },
    { timeoutMs: 35_000, staleMs: 60_000 },
  );
}
