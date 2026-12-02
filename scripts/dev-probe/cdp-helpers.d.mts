export function cloneBrowserProfile(
  srcDir: string | undefined,
  destDir: string,
  options?: { clean?: boolean },
): {
  cloned: boolean;
  createdEmpty: boolean;
  sourceDir: string | null;
  destDir: string;
  copiedFiles: number;
  skippedEntries: number;
};
export function shouldCaptureResponseBody(
  url: string,
  mimeType?: string,
): boolean;
export function diffUiTrees(
  prevTree: Record<string, unknown>,
  nextTree: Record<string, unknown>,
): {
  summary: {
    totalAdded: number;
    totalRemoved: number;
    totalChanged: number;
    hasChanges: boolean;
  };
  categories: Record<string, unknown>;
};
export function buildDomInspectExpression(): string;
