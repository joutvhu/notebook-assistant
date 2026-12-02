export const REPO_ROOT: string;
export const TMP_PROBE_ROOT: string;
export const REPORTS_DIR: string;
export const SNIPPETS_DIR: string;
export const CAPTURES_DIR: string;
export const CLONED_PROFILE_DIR: string;
export const LIVE_HOME_DIR: string;
export function makeTimestampSlug(date?: Date): string;
export function isSubPath(parentDir: string, targetPath: string): boolean;
export function resolveProbeOutputPath(
  userPath: string | undefined,
  defaultDir: string,
  defaultFilename: string,
): string;
export function ensureDir(dirPath: string): string;
export function writeTextUtf8(filePath: string, content: string): string;
export function writeJsonUtf8(filePath: string, data: unknown): string;
