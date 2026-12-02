import fs from "node:fs";
import path from "node:path";
import {
  BASELINE_RPCIDS,
  extractBundleUrlsFromHtml,
  parseBatchExecuteChunks,
  parseStreamingQueryResponse,
  parseWizGlobalDataFromHtml,
  resolveWizBootstrapFields,
} from "../../dist/index.js";
import { analyzeBundles } from "./bundle-analyzer.mjs";
import {
  makeTimestampSlug,
  REPORTS_DIR,
  resolveProbeOutputPath,
  writeJsonUtf8,
} from "./paths.mjs";
import {
  collectSecretsFromWiz,
  redactHeaders,
  redactObject,
  redactUrl,
} from "./redact.mjs";

const RPC_ID_TO_NAME = new Map(
  Object.entries(BASELINE_RPCIDS).map(([name, id]) => [id, name]),
);

function decodeHarContentText(content) {
  if (!content || typeof content.text !== "string") return "";
  if (content.encoding === "base64") {
    return Buffer.from(content.text, "base64").toString("utf8");
  }
  return content.text;
}

function normalizeHeaderList(headers) {
  if (!headers) return [];
  if (Array.isArray(headers)) {
    return headers.map((h) => ({
      name: String(h?.name ?? ""),
      value: String(h?.value ?? ""),
    }));
  }
  if (typeof headers === "object") {
    return Object.entries(headers).map(([name, value]) => ({
      name,
      value: String(value ?? ""),
    }));
  }
  return [];
}

function extractPostBodyText(request) {
  if (!request) return "";
  if (typeof request.postData === "string") return request.postData;
  if (typeof request.postData?.text === "string") return request.postData.text;
  if (
    Array.isArray(request.postData?.params) &&
    request.postData.params.length > 0
  ) {
    const usp = new URLSearchParams();
    for (const p of request.postData.params) {
      if (p?.name) usp.append(p.name, p.value ?? "");
    }
    return usp.toString();
  }
  return "";
}

export function classifyEntryUrl(rawUrl) {
  if (typeof rawUrl !== "string") return "other";
  if (
    /^https:\/\/notebook(?:lm)?\.google\.com\/(?:notebook\/|\?|$|#)/i.test(
      rawUrl,
    )
  ) {
    return "appHtml";
  }
  if (rawUrl.includes("/_/js/")) return "jsBundle";
  if (rawUrl.includes("/_/LabsTailwindUi/data/batchexecute")) {
    return "batchexecute";
  }
  if (rawUrl.includes("GenerateFreeFormStreamed")) return "query";
  if (
    rawUrl.includes("AgentSessionService") ||
    rawUrl.includes("ActOnArtifactStreamed") ||
    rawUrl.includes("ActOnSelectionStreamed")
  ) {
    return "streamOther";
  }
  return "other";
}

export function loadNormalizedCapture(inputPath) {
  const resolved = path.resolve(inputPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Input path does not exist: ${resolved}`);
  }
  const stat = fs.statSync(resolved);

  if (stat.isDirectory()) {
    const captureJson = path.join(resolved, "capture.json");
    if (!fs.existsSync(captureJson)) {
      throw new Error(
        `Capture directory does not contain capture.json: ${resolved}`,
      );
    }
    const raw = JSON.parse(fs.readFileSync(captureJson, "utf8"));
    const list = Array.isArray(raw.entries) ? raw.entries : [];
    const entries = list.map((e, index) => ({
      index,
      method: e.method ?? "GET",
      url: e.url ?? "",
      category: classifyEntryUrl(e.url ?? ""),
      status: Number(e.status ?? 0),
      mimeType: e.mimeType ?? "",
      requestHeaders: normalizeHeaderList(e.requestHeaders),
      responseHeaders: normalizeHeaderList(e.responseHeaders),
      requestBody: typeof e.requestBody === "string" ? e.requestBody : "",
      responseBody: typeof e.responseBody === "string" ? e.responseBody : "",
    }));
    return { sourceType: "capture-dir", sourcePath: resolved, entries };
  }

  const har = JSON.parse(fs.readFileSync(resolved, "utf8"));
  const rawEntries = Array.isArray(har?.log?.entries) ? har.log.entries : [];
  const entries = rawEntries.map((e, index) => {
    const url = e?.request?.url ?? "";
    const status = Number(e?.response?.status ?? 0);
    const mimeType = e?.response?.content?.mimeType ?? "";
    const isTextLike =
      !mimeType ||
      mimeType.includes("text") ||
      mimeType.includes("json") ||
      mimeType.includes("javascript") ||
      mimeType.includes("html") ||
      mimeType.includes("xml") ||
      mimeType.includes("x-www-form-urlencoded");
    const responseBody = isTextLike
      ? decodeHarContentText(e?.response?.content)
      : "";
    return {
      index,
      method: e?.request?.method ?? "GET",
      url,
      category: classifyEntryUrl(url),
      status,
      mimeType,
      requestHeaders: normalizeHeaderList(e?.request?.headers),
      responseHeaders: normalizeHeaderList(e?.response?.headers),
      requestBody: extractPostBodyText(e?.request),
      responseBody,
    };
  });

  return { sourceType: "har", sourcePath: resolved, entries };
}

function decodeBatchExecuteCalls(requestBody) {
  try {
    const params = new URLSearchParams(requestBody);
    const fReq = params.get("f.req");
    if (!fReq) return [];
    const outer = JSON.parse(fReq);
    if (!Array.isArray(outer) || !Array.isArray(outer[0])) return [];
    return outer[0]
      .filter((item) => Array.isArray(item) && typeof item[0] === "string")
      .map((item) => ({
        rpcId: item[0],
        methodName: RPC_ID_TO_NAME.get(item[0]) ?? null,
        paramsPreview:
          typeof item[1] === "string" ? item[1].slice(0, 160) : null,
      }));
  } catch {
    return [];
  }
}

export function analyzeCapture(capture, options = {}) {
  const secrets = new Set();
  const anomalies = [];
  const appBootstrap = [];
  const bundles = [];
  const batchexecuteEntries = [];
  const rpcCounts = {};
  const queryEntries = [];
  const streamOtherEntries = [];

  for (const entry of capture.entries) {
    if (entry.category === "appHtml" && entry.responseBody) {
      const wiz = parseWizGlobalDataFromHtml(entry.responseBody);
      const bundleUrls = extractBundleUrlsFromHtml(entry.responseBody);
      const resolved = wiz ? resolveWizBootstrapFields(wiz, bundleUrls) : null;
      if (wiz || resolved) {
        for (const s of collectSecretsFromWiz(wiz, resolved)) {
          secrets.add(s);
        }
      }
      appBootstrap.push({
        entryIndex: entry.index,
        status: entry.status,
        url: entry.url,
        hasWizGlobalData: Boolean(wiz),
        buildLabel: resolved?.buildLabel ?? null,
        locale: resolved?.locale ?? null,
        hasAt: Boolean(resolved?.at),
        hasFSid: Boolean(resolved?.fSid),
        bundleUrlCount: bundleUrls.length,
      });
    } else if (entry.category === "jsBundle" && entry.responseBody) {
      bundles.push({ url: entry.url, text: entry.responseBody });
    } else if (entry.category === "batchexecute") {
      const calls = decodeBatchExecuteCalls(entry.requestBody);
      for (const c of calls) {
        const label = c.methodName ? `${c.methodName}(${c.rpcId})` : c.rpcId;
        rpcCounts[label] = (rpcCounts[label] ?? 0) + 1;
        if (!c.methodName) {
          anomalies.push({
            code: "UNKNOWN_BATCHEXECUTE_RPC",
            entryIndex: entry.index,
            detail: `Unmapped batchexecute RPC ID "${c.rpcId}"`,
          });
        }
      }
      const chunks = entry.responseBody
        ? parseBatchExecuteChunks(entry.responseBody)
        : [];
      const errors = [];
      for (const chunk of chunks) {
        if (!Array.isArray(chunk)) continue;
        for (const item of chunk) {
          if (
            Array.isArray(item) &&
            item[0] === "wrb.fr" &&
            Array.isArray(item[5]) &&
            item[5].length > 0
          ) {
            errors.push({ rpcId: item[1], error: item[5] });
            anomalies.push({
              code: "BATCHEXECUTE_WRB_ERROR",
              entryIndex: entry.index,
              detail: `RPC ${item[1]} returned error tuple ${JSON.stringify(item[5])}`,
            });
          }
        }
      }
      if (entry.status >= 400) {
        anomalies.push({
          code: "BATCHEXECUTE_HTTP_ERROR",
          entryIndex: entry.index,
          detail: `batchexecute HTTP ${entry.status}`,
        });
      }
      batchexecuteEntries.push({
        entryIndex: entry.index,
        status: entry.status,
        calls,
        chunkCount: chunks.length,
        errors,
      });
    } else if (entry.category === "query") {
      let parsedQuery = null;
      if (entry.responseBody) {
        try {
          parsedQuery = parseStreamingQueryResponse(entry.responseBody);
        } catch (err) {
          anomalies.push({
            code: "QUERY_PARSE_ERROR",
            entryIndex: entry.index,
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (entry.status >= 400) {
        anomalies.push({
          code: "QUERY_HTTP_ERROR",
          entryIndex: entry.index,
          detail: `GenerateFreeFormStreamed HTTP ${entry.status}`,
        });
      }
      queryEntries.push({
        entryIndex: entry.index,
        status: entry.status,
        answerLength: parsedQuery?.answer?.length ?? 0,
        hasThinking: Boolean(parsedQuery?.thinking),
        requestHeaders: redactHeaders(entry.requestHeaders),
      });
    } else if (entry.category === "streamOther") {
      streamOtherEntries.push({
        entryIndex: entry.index,
        status: entry.status,
        url: redactUrl(entry.url),
      });
    }
  }

  const bundleAnalysis =
    bundles.length > 0
      ? analyzeBundles(bundles, {
          alwaysDumpSnippets: options.alwaysDumpSnippets,
          snippetsDir: options.snippetsDir,
          timestampSlug: options.timestampSlug,
        })
      : null;

  const extraSecrets = [...secrets];
  return redactObject(
    {
      analyzedAt: new Date().toISOString(),
      sourceType: capture.sourceType,
      sourcePath: capture.sourcePath,
      summary: {
        totalEntries: capture.entries.length,
        counts: {
          appHtml: appBootstrap.length,
          jsBundles: bundles.length,
          batchexecute: batchexecuteEntries.length,
          query: queryEntries.length,
          streamOther: streamOtherEntries.length,
        },
      },
      appBootstrap,
      bundleAnalysis,
      batchexecute: {
        rpcCounts,
        entries: batchexecuteEntries,
      },
      query: queryEntries,
      streamOther: streamOtherEntries,
      anomalies,
    },
    extraSecrets,
  );
}

export function analyzeCaptureAndWriteReport(inputPath, options = {}) {
  const ts = options.timestampSlug ?? makeTimestampSlug();
  const capture = loadNormalizedCapture(inputPath);
  const report = analyzeCapture(capture, {
    alwaysDumpSnippets: options.alwaysDumpSnippets,
    snippetsDir: options.snippetsDir,
    timestampSlug: ts,
  });
  const reportPath = resolveProbeOutputPath(
    options.outPath,
    REPORTS_DIR,
    `har-${ts}.json`,
  );
  writeJsonUtf8(reportPath, report);
  return { report, reportPath };
}
