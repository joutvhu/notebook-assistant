export function classifyEntryUrl(rawUrl: string): string;
export function loadNormalizedCapture(inputPath: string): {
  sourceType: string;
  sourcePath: string;
  entries: Array<{
    index: number;
    method: string;
    url: string;
    category: string;
    status: number;
    mimeType: string;
    requestHeaders: Array<{ name: string; value: string }>;
    responseHeaders: Array<{ name: string; value: string }>;
    requestBody: string;
    responseBody: string;
  }>;
};
export function analyzeCapture(
  capture: ReturnType<typeof loadNormalizedCapture>,
  options?: {
    alwaysDumpSnippets?: boolean;
    snippetsDir?: string;
    timestampSlug?: string;
  },
): Record<string, unknown>;
export function analyzeCaptureAndWriteReport(
  inputPath: string,
  options?: {
    outPath?: string;
    alwaysDumpSnippets?: boolean;
    snippetsDir?: string;
    timestampSlug?: string;
  },
): {
  report: Record<string, unknown>;
  reportPath: string;
};
