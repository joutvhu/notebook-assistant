import { BrowserHttpClient } from "../transport/http-client.js";
import {
  BASELINE_WIZ_KEYS,
  extractWizKeysFromBundle,
  orderBundleUrls,
  type WizKeyMap,
} from "./schema-sync.js";

export interface WizBootstrapData {
  at: string; // SNlM0e
  buildLabel: string; // cfb2h
  fSid: string; // FdrFJe
  apiKey: string; // d2zJAe
  serverToken: string; // PI9WOb
  locale: string; // TuX5cc
  gaiaId?: string; // S06Grb
  accountIndex: number;
  bundleUrls: string[];
  raw: Record<string, unknown>;
}

export class AuthRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthRequiredError";
  }
}

function extractBalancedJsonObject(
  source: string,
  startBraceIdx: number,
): string | null {
  let depth = 0;
  let inString = false;
  let quote = "";
  let escaped = false;

  for (let i = startBraceIdx; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        inString = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return source.slice(startBraceIdx, i + 1);
      }
    }
  }
  return null;
}

export function parseWizGlobalDataFromHtml(
  html: string,
): Record<string, unknown> | null {
  const marker = /WIZ_global_data\s*=\s*\{/;
  const match = marker.exec(html);
  if (!match) return null;
  const braceIdx = html.indexOf("{", match.index);
  if (braceIdx === -1) return null;
  const jsonText = extractBalancedJsonObject(html, braceIdx);
  if (!jsonText) return null;
  return JSON.parse(jsonText) as Record<string, unknown>;
}

export function extractBundleUrlsFromHtml(html: string): string[] {
  const matches = [
    ...(html.match(
      /https:\/\/[a-z0-9.-]*gstatic\.com\/[^"'<>\\\s]*\/_\/js\/[^\s"'<>\\]+/g,
    ) ?? []),
    ...(html.match(
      /https:\/\/[^\s"'<>\\]+\bLabsTailwindUi[^\s"'<>\\]*\/_\/js\/[^\s"'<>\\]*\bm=[^\s"'<>\\]+/g,
    ) ?? []),
  ];
  return [...new Set(matches)].filter((u) => !u.includes("/_/ss/"));
}

function getWizString(wiz: Record<string, unknown>, key: string): string {
  const val = wiz[key];
  return typeof val === "string" ? val : "";
}

function findWizValueByPattern(
  wiz: Record<string, unknown>,
  pattern: RegExp,
): string {
  for (const val of Object.values(wiz)) {
    if (typeof val === "string" && pattern.test(val)) {
      return val;
    }
  }
  return "";
}

export function resolveWizBootstrapFields(
  wiz: Record<string, unknown>,
  bundleUrls: string[],
  accountIndex = 0,
  wizKeys?: Partial<WizKeyMap>,
): WizBootstrapData {
  const keys: WizKeyMap = { ...BASELINE_WIZ_KEYS, ...wizKeys };
  const at = getWizString(wiz, keys.at);
  const buildLabel =
    getWizString(wiz, keys.buildLabel) ||
    findWizValueByPattern(wiz, /^boq_labs-tailwind-frontend_/);
  const fSid = getWizString(wiz, keys.fSid);
  const apiKey =
    getWizString(wiz, keys.apiKey) ||
    findWizValueByPattern(wiz, /^AIza[0-9A-Za-z_-]{20,}$/);
  const serverToken = getWizString(wiz, keys.serverToken);
  const locale = getWizString(wiz, keys.locale) || "en";
  const gaiaId = getWizString(wiz, keys.gaiaId) || undefined;

  return {
    at,
    buildLabel,
    fSid,
    apiKey,
    serverToken,
    locale,
    gaiaId,
    accountIndex,
    bundleUrls,
    raw: wiz,
  };
}

async function discoverWizKeysFromBundleUrls(
  http: BrowserHttpClient,
  bundleUrls: string[],
): Promise<Partial<WizKeyMap>> {
  const discovered: Partial<WizKeyMap> = {};
  for (const url of orderBundleUrls(bundleUrls).slice(0, 2)) {
    try {
      const res = await http.request(url, {
        method: "GET",
        headers: { accept: "*/*" },
        timeoutMs: 30_000,
      });
      if (!res.ok) continue;
      const js = await res.text();
      Object.assign(discovered, extractWizKeysFromBundle(js));
      if (discovered.at && discovered.buildLabel) break;
    } catch {
      // continue to next bundle url
    }
  }
  return discovered;
}

const checkedMissingAtBuilds = new Set<string>();

export async function fetchWizBootstrap(
  http: BrowserHttpClient,
  accountIndex = 0,
  options: { wizKeys?: Partial<WizKeyMap>; syncedBuildLabel?: string } = {},
): Promise<WizBootstrapData> {
  let keys: WizKeyMap = { ...BASELINE_WIZ_KEYS, ...options.wizKeys };
  const appUrl =
    accountIndex > 0
      ? `https://notebook.google.com/?authuser=${accountIndex}`
      : "https://notebook.google.com/";

  const res = await http.request(appUrl, {
    method: "GET",
    headers: {
      accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    },
    timeoutMs: 30_000,
  });

  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel().catch(() => {});
    res.dispose();
    throw new AuthRequiredError(
      `NotebookLM returned HTTP ${res.status} (session expired). Run \`notebook-assistant auth login\`.`,
    );
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    res.dispose();
    throw new Error(`Failed to load NotebookLM page: HTTP ${res.status}`);
  }

  const appHtml = await res.text();
  const wiz = parseWizGlobalDataFromHtml(appHtml);
  const bundleUrls = extractBundleUrlsFromHtml(appHtml);

  const readBuildLabel = (w: Record<string, unknown> | null): string =>
    w
      ? getWizString(w, keys.buildLabel) ||
        findWizValueByPattern(w, /^boq_labs-tailwind-frontend_/)
      : "";

  if (!wiz) {
    if (
      appHtml.includes("accounts.google.com/ServiceLogin") ||
      appHtml.includes("accounts.google.com/v3/signin")
    ) {
      throw new AuthRequiredError(
        "Google session is not authenticated. Run `notebook-assistant auth login` or `auth import`.",
      );
    }
    throw new AuthRequiredError(
      "Could not extract WIZ_global_data from notebook.google.com (session may have expired).",
    );
  }

  const currentBuildLabel = readBuildLabel(wiz);
  const shouldProbeBundleForKeys =
    bundleUrls.length > 0 &&
    (!currentBuildLabel ||
      (!getWizString(wiz, keys.at) &&
        currentBuildLabel !== options.syncedBuildLabel &&
        !checkedMissingAtBuilds.has(currentBuildLabel)));

  if (shouldProbeBundleForKeys) {
    const discovered = await discoverWizKeysFromBundleUrls(http, bundleUrls);
    if (Object.keys(discovered).length > 0) {
      keys = { ...keys, ...discovered };
    }
    if (currentBuildLabel && !getWizString(wiz, keys.at)) {
      if (checkedMissingAtBuilds.size >= 16) checkedMissingAtBuilds.clear();
      checkedMissingAtBuilds.add(currentBuildLabel);
    }
  }

  const resolved = resolveWizBootstrapFields(wiz, bundleUrls, accountIndex, keys);
  if (!resolved.at) {
    throw new AuthRequiredError(
      `Missing ${keys.at} token in WIZ_global_data (session is logged out or expired).`,
    );
  }
  if (!resolved.buildLabel) {
    throw new Error(
      `Missing ${keys.buildLabel} buildLabel in WIZ_global_data (NotebookLM bootstrap format may have changed).`,
    );
  }

  return resolved;
}
