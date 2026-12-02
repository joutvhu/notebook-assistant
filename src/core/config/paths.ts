import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

let cachedPkgVersion: string | null = null;

export function getPackageVersion(): string {
  if (cachedPkgVersion) return cachedPkgVersion;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(dir, "package.json");
    if (fs.existsSync(candidate)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(candidate, "utf8")) as {
          name?: string;
          version?: string;
        };
        if (pkg.name === "notebook-assistant" && pkg.version) {
          cachedPkgVersion = pkg.version;
          return cachedPkgVersion;
        }
      } catch {
        // ignore malformed package.json and walk up
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  cachedPkgVersion = "0.0.0";
  return cachedPkgVersion;
}

export interface BrowserProfileMeta {
  chromiumMajor: string;
  userAgent: string;
  secChUa: string;
  secChUaFullVersion: string;
}

const DEFAULT_CHROME_MAJOR = "146";
const DEFAULT_CHROME_FULL = "146.0.7680.178";

export function getDataDir(): string {
  const override = process.env.NOTEBOOK_ASSISTANT_HOME?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "notebook-assistant");
  }
  const xdg =
    process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(xdg, "notebook-assistant");
}

export function getCookiesPath(): string {
  return path.join(getDataDir(), "cookies.enc.json");
}

export function getMasterKeyPath(): string {
  return path.join(getDataDir(), "master.key");
}

export function getSchemaCachePath(): string {
  return path.join(getDataDir(), "schema-cache.json");
}

export function getSchemaOverridesPath(): string {
  const override = process.env.NOTEBOOK_SCHEMA_OVERRIDES?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(getDataDir(), "schema-overrides.json");
}

export function getNotebooksStorePath(accountIndex = 0): string {
  if (accountIndex > 0) {
    return path.join(getDataDir(), `notebooks.u${accountIndex}.json`);
  }
  return path.join(getDataDir(), "notebooks.json");
}

export function getBrowserProfileDir(): string {
  return path.join(getDataDir(), "browser-profile");
}

export function getLockDir(): string {
  return path.join(getDataDir(), "locks");
}

export function getDownloadsDir(): string {
  const override = process.env.NOTEBOOK_DOWNLOADS_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), "Downloads", "notebook-assistant");
}

export function getDefaultBrowserProfile(): BrowserProfileMeta {
  const platformToken =
    process.platform === "darwin"
      ? "Macintosh; Intel Mac OS X 10_15_7"
      : process.platform === "linux"
        ? "X11; Linux x86_64"
        : "Windows NT 10.0; Win64; x64";

  return {
    chromiumMajor: DEFAULT_CHROME_MAJOR,
    userAgent: `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${DEFAULT_CHROME_FULL} Safari/537.36`,
    secChUa: `"Chromium";v="${DEFAULT_CHROME_MAJOR}", "Not-A.Brand";v="24", "Google Chrome";v="${DEFAULT_CHROME_MAJOR}"`,
    secChUaFullVersion: `"${DEFAULT_CHROME_FULL}"`,
  };
}
