export const STABLE_BUNDLE_ANCHORS: Record<string, string[]>;
export function extractBundleSnippets(
  bundles: Array<{ url: string; text: string }>,
  anchors: string[],
  options?: {
    beforeChars?: number;
    afterChars?: number;
    maxMatchesPerAnchor?: number;
  },
): Array<{
  anchor: string;
  bundleUrl: string;
  offset: number;
  length: number;
  text: string;
}>;
export function formatSnippetDocument(
  category: string,
  snippets: Array<{
    anchor: string;
    bundleUrl: string;
    offset: number;
    length: number;
    text: string;
  }>,
): string;
export function extractExtraServicesFromBundle(jsText: string): string[];
export function analyzeBundles(
  bundles: Array<{ url: string; text: string }>,
  options?: {
    alwaysDumpSnippets?: boolean;
    writeSnippets?: boolean;
    snippetsDir?: string;
    timestampSlug?: string;
  },
): {
  bundleCount: number;
  bundles: Array<{
    url: string;
    sizeBytes: number;
    rpcCount: number;
    wizKeyCount: number;
  }>;
  coverage: {
    rpcids: {
      items: Record<string, unknown>;
      counts: { matched: number; changed: number; missed: number };
      newlyDiscovered: Record<string, string>;
    };
    wizKeys: {
      items: Record<string, unknown>;
      counts: { matched: number; changed: number; missed: number };
      newlyDiscovered: Record<string, string>;
    };
    queryPath: { status: string; baseline?: string; extracted?: string; value?: string };
  };
  newlyDiscovered: {
    rpcids: Record<string, string>;
    services: string[];
  };
  missedCategories: string[];
  snippetFiles: Array<{ category: string; path: string; snippetCount: number }>;
};
export function loadBundlesFromTarget(target?: string): Promise<{
  sourceType: string;
  source: string;
  bundles: Array<{ url: string; text: string }>;
}>;
