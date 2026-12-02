import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, "..", "..");
export const TMP_PROBE_ROOT = path.join(REPO_ROOT, "tmp", "dev-probe");
export const REPORTS_DIR = path.join(TMP_PROBE_ROOT, "reports");
export const SNIPPETS_DIR = path.join(TMP_PROBE_ROOT, "snippets");
export const CAPTURES_DIR = path.join(TMP_PROBE_ROOT, "captures");
export const CLONED_PROFILE_DIR = path.join(TMP_PROBE_ROOT, "browser-profile");
export const LIVE_HOME_DIR = path.join(TMP_PROBE_ROOT, "live-home");

export function makeTimestampSlug(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, "-");
}

export function isSubPath(parentDir, targetPath) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function resolveProbeOutputPath(userPath, defaultDir, defaultFilename) {
  if (!userPath) {
    return path.join(defaultDir, defaultFilename);
  }
  const resolved = path.isAbsolute(userPath)
    ? path.resolve(userPath)
    : path.resolve(REPO_ROOT, userPath);
  if (!isSubPath(TMP_PROBE_ROOT, resolved)) {
    throw new Error(
      `Refusing to write outside tmp/dev-probe/: "${resolved}". Use a path under "${TMP_PROBE_ROOT}".`,
    );
  }
  return resolved;
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

export function writeTextUtf8(filePath, content) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, content, { encoding: "utf8" });
  return filePath;
}

export function writeJsonUtf8(filePath, data) {
  return writeTextUtf8(filePath, `${JSON.stringify(data, null, 2)}\n`);
}
