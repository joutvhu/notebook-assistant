import fs from "node:fs";
import path from "node:path";
import {
  BASELINE_QUERY_PATH,
  BASELINE_RPCIDS,
  BASELINE_WIZ_KEYS,
  extractBundleUrlsFromHtml,
  extractQueryPathFromBundle,
  extractRpcIdsFromBundle,
  extractWizKeysFromBundle,
  getDefaultBrowserProfile,
  orderBundleUrls,
} from "../../dist/index.js";
import {
  makeTimestampSlug,
  SNIPPETS_DIR,
  writeTextUtf8,
} from "./paths.mjs";
import { redactString } from "./redact.mjs";

export const STABLE_BUNDLE_ANCHORS = {
  rpcids: [
    "/LabsTailwindOrchestrationService.",
    "/LabsTailwindSharingService.",
  ],
  wizKeys: [
    ".configure(",
    'setParam("f.sid"',
    '"cfb2h"',
    "get languageCode()",
  ],
  queryPath: ["GenerateFreeFormStreamed"],
  extraServices: [
    "AgentSessionService/",
    "LabsNotebookService/",
    "ActOnArtifactStreamed",
    "ActOnSelectionStreamed",
  ],
};

function compareMapAgainstBaseline(baseline, extracted) {
  const items = {};
  const counts = { matched: 0, changed: 0, missed: 0 };
  for (const [key, baseVal] of Object.entries(baseline)) {
    const extVal = extracted?.[key];
    if (extVal === undefined) {
      items[key] = { status: "MISSED", baseline: baseVal };
      counts.missed += 1;
    } else if (extVal === baseVal) {
      items[key] = { status: "MATCHED", value: extVal };
      counts.matched += 1;
    } else {
      items[key] = { status: "CHANGED", baseline: baseVal, extracted: extVal };
      counts.changed += 1;
    }
  }
  const newlyDiscovered = {};
  if (extracted && typeof extracted === "object") {
    for (const [k, v] of Object.entries(extracted)) {
      if (!(k in baseline)) {
        newlyDiscovered[k] = v;
      }
    }
  }
  return { items, counts, newlyDiscovered };
}

export function extractBundleSnippets(
  bundles,
  anchors,
  { beforeChars = 420, afterChars = 580, maxMatchesPerAnchor = 2 } = {},
) {
  const snippets = [];
  for (const anchor of anchors) {
    let foundCount = 0;
    for (const bundle of bundles) {
      let searchFrom = 0;
      while (foundCount < maxMatchesPerAnchor) {
        const idx = bundle.text.indexOf(anchor, searchFrom);
        if (idx === -1) break;
        const start = Math.max(0, idx - beforeChars);
        const end = Math.min(
          bundle.text.length,
          idx + anchor.length + afterChars,
        );
        const rawSlice = bundle.text.slice(start, end);
        snippets.push({
          anchor,
          bundleUrl: bundle.url,
          offset: idx,
          length: rawSlice.length,
          text: redactString(rawSlice),
        });
        foundCount += 1;
        searchFrom = idx + anchor.length;
      }
      if (foundCount >= maxMatchesPerAnchor) break;
    }
  }
  return snippets;
}

export function formatSnippetDocument(category, snippets) {
  const lines = [
    `=== Notebook Assistant Dev-Probe Anchor Snippets: ${category} ===`,
    `Generated: ${new Date().toISOString()}`,
    `Snippet count: ${snippets.length}`,
    "",
  ];
  snippets.forEach((s, i) => {
    lines.push(
      `--- [${i + 1}] anchor=${JSON.stringify(s.anchor)} offset=${s.offset} length=${s.length} ---`,
    );
    lines.push(`Bundle: ${s.bundleUrl}`);
    lines.push("");
    lines.push(s.text);
    lines.push("");
  });
  return `${lines.join("\n")}\n`;
}

export function extractExtraServicesFromBundle(jsText) {
  const matches =
    jsText.match(
      /google\.internal\.labs\.tailwind\.[A-Za-z0-9_.\/]+/g,
    ) ?? [];
  return [...new Set(matches)].sort();
}

export function analyzeBundles(bundles, options = {}) {
  const orderedBundles = [...bundles].sort((a, b) => {
    const order = orderBundleUrls([a.url, b.url]);
    return order[0] === a.url ? -1 : 1;
  });

  const discoveredRpcids = {};
  const discoveredWizKeys = {};
  const extraServices = new Set();
  let queryPath = null;
  const bundleSummaries = [];

  for (const b of orderedBundles) {
    if (!b.text || b.text.length === 0) continue;
    const rpcs = extractRpcIdsFromBundle(b.text);
    Object.assign(discoveredRpcids, rpcs);

    const wiz = extractWizKeysFromBundle(b.text);
    Object.assign(discoveredWizKeys, wiz);

    if (!queryPath) {
      queryPath = extractQueryPathFromBundle(b.text);
    }

    for (const svc of extractExtraServicesFromBundle(b.text)) {
      extraServices.add(svc);
    }

    bundleSummaries.push({
      url: b.url,
      sizeBytes: Buffer.byteLength(b.text, "utf8"),
      rpcCount: Object.keys(rpcs).length,
      wizKeyCount: Object.keys(wiz).length,
    });
  }

  // `Query` uses streaming GenerateFreeFormStreamed rather than batchexecute RPC ID.
  const batchexecuteBaseline = { ...BASELINE_RPCIDS };
  delete batchexecuteBaseline.Query;

  const rpcidsCmp = compareMapAgainstBaseline(
    batchexecuteBaseline,
    discoveredRpcids,
  );
  const wizKeysCmp = compareMapAgainstBaseline(
    {
      at: BASELINE_WIZ_KEYS.at,
      buildLabel: BASELINE_WIZ_KEYS.buildLabel,
      fSid: BASELINE_WIZ_KEYS.fSid,
      gaiaId: BASELINE_WIZ_KEYS.gaiaId,
    },
    discoveredWizKeys,
  );

  const queryPathStatus =
    queryPath === null
      ? { status: "MISSED", baseline: BASELINE_QUERY_PATH }
      : queryPath === BASELINE_QUERY_PATH
        ? { status: "MATCHED", value: queryPath }
        : {
            status: "CHANGED",
            baseline: BASELINE_QUERY_PATH,
            extracted: queryPath,
          };

  const missedCategories = [];
  if (rpcidsCmp.counts.missed > 0) missedCategories.push("rpcids");
  if (wizKeysCmp.counts.missed > 0) missedCategories.push("wizKeys");
  if (queryPathStatus.status === "MISSED") missedCategories.push("queryPath");

  const snippetCategories = options.alwaysDumpSnippets
    ? Object.keys(STABLE_BUNDLE_ANCHORS)
    : missedCategories;

  const snippetFiles = [];
  const snippetsDir = options.snippetsDir ?? SNIPPETS_DIR;
  const ts = options.timestampSlug ?? makeTimestampSlug();

  if (options.writeSnippets !== false && snippetCategories.length > 0) {
    for (const cat of snippetCategories) {
      const anchors = STABLE_BUNDLE_ANCHORS[cat] ?? [];
      const snippets = extractBundleSnippets(orderedBundles, anchors);
      if (snippets.length === 0) continue;
      const outPath = path.join(snippetsDir, `${ts}-${cat}.txt`);
      writeTextUtf8(outPath, formatSnippetDocument(cat, snippets));
      snippetFiles.push({
        category: cat,
        path: outPath,
        snippetCount: snippets.length,
      });
    }
  }

  return {
    bundleCount: orderedBundles.length,
    bundles: bundleSummaries,
    coverage: {
      rpcids: rpcidsCmp,
      wizKeys: wizKeysCmp,
      queryPath: queryPathStatus,
    },
    newlyDiscovered: {
      rpcids: rpcidsCmp.newlyDiscovered,
      services: [...extraServices],
    },
    missedCategories,
    snippetFiles,
  };
}

export async function loadBundlesFromTarget(target = "live") {
  if (!target || target === "live") {
    const profile = getDefaultBrowserProfile();
    const res = await fetch("https://notebook.google.com/", {
      headers: {
        "user-agent": profile.userAgent,
        accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      redirect: "follow",
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch https://notebook.google.com/: HTTP ${res.status}`);
    }
    const html = await res.text();
    const urls = orderBundleUrls(extractBundleUrlsFromHtml(html));
    if (urls.length === 0) {
      throw new Error("No JS bundle URLs found on https://notebook.google.com/");
    }

    const bundles = [];
    for (const url of urls.slice(0, 4)) {
      const jsRes = await fetch(url, {
        headers: { "user-agent": profile.userAgent, accept: "*/*" },
      });
      if (!jsRes.ok) continue;
      bundles.push({ url, text: await jsRes.text() });
    }
    return {
      sourceType: "live",
      source: "https://notebook.google.com/",
      bundles,
    };
  }

  const resolved = path.resolve(target);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Target does not exist: ${resolved}`);
  }
  const stat = fs.statSync(resolved);

  if (stat.isDirectory()) {
    const captureJson = path.join(resolved, "capture.json");
    if (!fs.existsSync(captureJson)) {
      throw new Error(`No capture.json found in directory: ${resolved}`);
    }
    const cap = JSON.parse(fs.readFileSync(captureJson, "utf8"));
    const bundles = (cap.entries ?? [])
      .filter(
        (e) =>
          typeof e?.url === "string" &&
          e.url.includes("/_/js/") &&
          typeof e?.responseBody === "string" &&
          e.responseBody.length > 0,
      )
      .map((e) => ({ url: e.url, text: e.responseBody }));
    return { sourceType: "capture-dir", source: resolved, bundles };
  }

  if (resolved.toLowerCase().endsWith(".har")) {
    const har = JSON.parse(fs.readFileSync(resolved, "utf8"));
    const entries = Array.isArray(har?.log?.entries) ? har.log.entries : [];
    const bundles = entries
      .filter(
        (e) =>
          typeof e?.request?.url === "string" &&
          e.request.url.includes("/_/js/") &&
          typeof e?.response?.content?.text === "string",
      )
      .map((e) => {
        const c = e.response.content;
        const text =
          c.encoding === "base64"
            ? Buffer.from(c.text, "base64").toString("utf8")
            : c.text;
        return { url: e.request.url, text };
      });
    return { sourceType: "har", source: resolved, bundles };
  }

  return {
    sourceType: "js-file",
    source: resolved,
    bundles: [{ url: resolved, text: fs.readFileSync(resolved, "utf8") }],
  };
}
