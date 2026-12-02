import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BrowserHttpClient } from "../transport/http-client.js";
import {
  callNotebookRpc,
  NotebookRpcError,
  NOTEBOOKLM_BASE_URL,
  parseBatchExecuteChunks,
  ProtocolDriftError,
} from "./batchexecute.js";
import { SchemaRegistry, WIRE_ENUMS } from "./schema-sync.js";
import { AuthRequiredError, WizBootstrapData } from "./wiz-bootstrap.js";

const SOURCE_ADD_TIMEOUT_MS = 120_000;
const QUERY_TIMEOUT_MS = 120_000;

export interface NotebookSourceSummary {
  id: string;
  title: string;
}

export interface NotebookSummary {
  id: string;
  title: string;
  sourceCount: number;
  sources: NotebookSourceSummary[];
  isOwned: boolean;
  isShared: boolean;
  createdAt: string | null;
  modifiedAt: string | null;
}

export interface NotebookDetail extends NotebookSummary {
  raw: unknown;
}

export interface QueryCitationRange {
  startIndex: number;
  endIndex: number;
}

export interface QueryCitation {
  index: number;
  text: string;
  ranges?: QueryCitationRange[];
  sourceId?: string;
  url?: string;
  title?: string;
  objectId?: string;
  originType?: string | number;
  originId?: string;
}

export interface QueryCitationMarker {
  startIndex: number;
  endIndex: number;
  citationIds: string[];
}

export interface QueryResult {
  notebookId: string;
  conversationId: string;
  answer: string;
  thinking?: string;
  sourceIdsUsed: string[];
  citations?: QueryCitation[];
  citationMarkers?: QueryCitationMarker[];
  referencedSourceIds?: string[];
}

export interface NotebookSearchResultItem {
  notebookId: string;
  title: string;
  snippet?: string;
  scope?: number;
  sourceId?: string;
  sourceTitle?: string;
  alias?: string;
  matchType?: "remote" | "title" | "alias" | "source";
}

export interface NotebookSearchResult {
  query: string;
  source: "remote" | "local_fallback";
  results: NotebookSearchResultItem[];
  totalCount: number;
  raw?: unknown;
}

export interface QuotaUsageWindow {
  windowCode: number;
  window: "daily" | "monthly" | "unknown";
  resetAt: string | null;
  usedPercent: number | null;
  remainingPercent: number | null;
}

export interface FeatureQuota {
  actionCode: number;
  action: string;
  allowed: boolean;
  limit?: number;
  limitType?: number | string;
  resetWindow?: string;
  usedRatio?: number;
}

export interface QuotaSummary {
  tierCode: number | null;
  usageWindows: QuotaUsageWindow[];
  featureQuotas: FeatureQuota[];
  raw?: unknown;
}

export interface ReportSuggestion {
  title: string;
  description: string;
  prompt: string;
  sourceIds: string[];
  audience?: string;
  styleCode?: number;
}

export interface ResearchDiscoveredSource {
  index: number;
  url: string;
  title: string;
  description: string;
  resultType: number;
}

export interface ResearchPollResult {
  taskId?: string;
  status: "no_research" | "in_progress" | "completed";
  query?: string;
  sourceType?: "web" | "drive";
  mode?: "fast" | "deep";
  sources: ResearchDiscoveredSource[];
  sourceCount: number;
  summary?: string;
  message?: string;
}

export interface StudioArtifactInfo {
  artifactId: string;
  title: string;
  type: string;
  status: string;
  content: string | null;
  mediaUrl: string | null;
  mediaUrls?: string[];
}

export interface SourceContentResult {
  sourceId: string;
  title: string;
  header?: string;
  content: string | null;
  raw?: unknown;
}

export interface NoteRecord {
  id: string;
  title: string;
  content: string | null;
  createdAt: string | null;
}

function templateBlock(): unknown[] {
  return [
    2,
    null,
    null,
    [1, null, null, null, null, null, null, null, null, null, [1]],
  ];
}

function artifactClientOptions(): unknown[] {
  return [...templateBlock(), [[1, 4, 8, 2, 3, 6]]];
}

export function parseRpcTimestamp(tsArray: unknown): string | null {
  if (!Array.isArray(tsArray) || tsArray.length < 1) return null;
  const seconds = tsArray[0];
  if (typeof seconds !== "number" || seconds < 1_000_000_000) return null;
  try {
    return new Date(seconds * 1000).toISOString();
  } catch {
    return null;
  }
}

export function studioStatusToString(code: unknown): string {
  switch (code) {
    case 1:
      return "pending";
    case 2:
      return "in_progress";
    case 3:
      return "completed";
    case 4:
      return "failed";
    case 5:
      return "suggested";
    default:
      return "unknown";
  }
}

export function extractSourceIdsFromNotebook(notebookData: unknown): string[] {
  const sourceIds: string[] = [];
  if (!Array.isArray(notebookData)) return sourceIds;
  const info = Array.isArray(notebookData[0]) ? notebookData[0] : notebookData;
  if (!Array.isArray(info) || !Array.isArray(info[1])) return sourceIds;

  for (const src of info[1]) {
    if (!Array.isArray(src) || src.length === 0) continue;
    const idWrapper = src[0];
    if (Array.isArray(idWrapper) && typeof idWrapper[0] === "string") {
      sourceIds.push(idWrapper[0]);
    } else if (typeof idWrapper === "string") {
      sourceIds.push(idWrapper);
    }
  }
  return sourceIds;
}

export function extractSourcesFromNotebook(
  notebookData: unknown,
): NotebookSourceSummary[] {
  const out: NotebookSourceSummary[] = [];
  if (!Array.isArray(notebookData)) return out;
  const info = Array.isArray(notebookData[0]) ? notebookData[0] : notebookData;
  if (!Array.isArray(info) || !Array.isArray(info[1])) return out;

  for (const src of info[1]) {
    if (!Array.isArray(src) || src.length < 2) continue;
    const idWrapper = src[0];
    const id = Array.isArray(idWrapper) ? idWrapper[0] : idWrapper;
    if (typeof id === "string" && id) {
      out.push({
        id,
        title: typeof src[1] === "string" && src[1] ? src[1] : "Untitled",
      });
    }
  }
  return out;
}

export async function listNotebooksRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
): Promise<NotebookSummary[]> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "ListNotebooks",
    [null, 1, null, [2]],
  );
  if (!Array.isArray(result)) return [];

  const list = Array.isArray(result[0]) ? result[0] : result;
  const notebooks: NotebookSummary[] = [];

  for (const nbData of list) {
    if (!Array.isArray(nbData) || nbData.length < 3) continue;
    const title = typeof nbData[0] === "string" ? nbData[0] : "Untitled";
    const sourcesData = Array.isArray(nbData[1]) ? nbData[1] : [];
    const notebookId = nbData[2];
    if (typeof notebookId !== "string" || !notebookId) continue;

    let isOwned = true;
    let isShared = false;
    let createdAt: string | null = null;
    let modifiedAt: string | null = null;

    if (nbData.length > 5 && Array.isArray(nbData[5])) {
      const metadata = nbData[5] as unknown[];
      isOwned = metadata[0] === 1;
      if (metadata.length > 1) isShared = Boolean(metadata[1]);
      if (metadata.length > 5) modifiedAt = parseRpcTimestamp(metadata[5]);
      if (metadata.length > 8) createdAt = parseRpcTimestamp(metadata[8]);
    }

    const sources: NotebookSourceSummary[] = [];
    for (const src of sourcesData) {
      if (!Array.isArray(src) || src.length < 2) continue;
      const srcIds = src[0];
      const srcId = Array.isArray(srcIds) ? srcIds[0] : srcIds;
      const srcTitle = typeof src[1] === "string" && src[1] ? src[1] : "Untitled";
      if (typeof srcId === "string" && srcId) {
        sources.push({ id: srcId, title: srcTitle });
      }
    }

    notebooks.push({
      id: notebookId,
      title,
      sourceCount: sources.length,
      sources,
      isOwned,
      isShared,
      createdAt,
      modifiedAt,
    });
  }

  return notebooks;
}

export async function getNotebookRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
): Promise<NotebookDetail> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "GetNotebook",
    [notebookId, null, templateBlock(), null, 0],
    { sourcePath: `/notebook/${notebookId}` },
  );

  const info =
    Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
  const arr = Array.isArray(info) ? info : [];
  const title = typeof arr[0] === "string" ? arr[0] : "Untitled";
  const sources = extractSourcesFromNotebook(result);

  let isOwned = true;
  let isShared = false;
  let createdAt: string | null = null;
  let modifiedAt: string | null = null;
  if (arr.length > 5 && Array.isArray(arr[5])) {
    const metadata = arr[5] as unknown[];
    isOwned = metadata[0] === 1;
    if (metadata.length > 1) isShared = Boolean(metadata[1]);
    if (metadata.length > 5) modifiedAt = parseRpcTimestamp(metadata[5]);
    if (metadata.length > 8) createdAt = parseRpcTimestamp(metadata[8]);
  }

  return {
    id: notebookId,
    title,
    sourceCount: sources.length,
    sources,
    isOwned,
    isShared,
    createdAt,
    modifiedAt,
    raw: result,
  };
}

export async function createNotebookRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  title: string,
): Promise<string> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "CreateNotebook",
    [title, null, null, templateBlock()],
  );
  if (Array.isArray(result)) {
    if (typeof result[2] === "string" && result[2]) return result[2];
    if (typeof result[0] === "string" && result[0]) return result[0];
  }
  throw new Error("CreateNotebook did not return a notebook ID.");
}

export async function renameNotebookRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  newTitle: string,
): Promise<void> {
  await callNotebookRpc(
    http,
    wiz,
    schema,
    "RenameNotebook",
    [notebookId, [[null, null, null, [null, newTitle]]]],
    { sourcePath: `/notebook/${notebookId}` },
  );
}

export async function deleteNotebookRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
): Promise<void> {
  await callNotebookRpc(
    http,
    wiz,
    schema,
    "DeleteNotebook",
    [[notebookId], [2]],
  );
}

export async function summarizeNotebookRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
): Promise<{
  summary: string;
  suggestedTopics: Array<{ question: string; prompt: string }>;
  raw?: unknown;
}> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "SummarizeNotebook",
    [notebookId, [2]],
    { sourcePath: `/notebook/${notebookId}` },
  );

  const outer = Array.isArray(result) ? result[0] : null;
  const summary =
    Array.isArray(outer) &&
    Array.isArray(outer[0]) &&
    typeof outer[0][0] === "string"
      ? outer[0][0]
      : "";
  const suggestedTopics: Array<{ question: string; prompt: string }> = [];
  const topicsList =
    Array.isArray(outer) && Array.isArray(outer[1]) ? outer[1][0] : null;
  if (Array.isArray(topicsList)) {
    for (const topic of topicsList) {
      if (Array.isArray(topic) && topic.length >= 2) {
        suggestedTopics.push({
          question: String(topic[0] ?? ""),
          prompt: String(topic[1] ?? ""),
        });
      }
    }
  }
  return {
    summary,
    suggestedTopics,
    ...(!summary && suggestedTopics.length === 0 ? { raw: result } : {}),
  };
}

export async function suggestPromptsRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  sourceIds?: string[],
  surface: "chat" | "quiz" | "flashcards" = "chat",
  query?: string,
): Promise<unknown> {
  let ids = sourceIds;
  if (!ids || ids.length === 0) {
    const detail = await getNotebookRpc(http, wiz, schema, notebookId);
    ids = detail.sources.map((s) => s.id);
  }
  const modeCode = surface === "quiz" ? 8 : surface === "flashcards" ? 9 : 4;
  return callNotebookRpc(
    http,
    wiz,
    schema,
    "SuggestPrompts",
    [
      templateBlock(),
      notebookId,
      ids.map((id) => [id]),
      modeCode,
      null,
      query?.trim() ? query.trim() : null,
    ],
    { sourcePath: `/notebook/${notebookId}` },
  );
}

function extractAddedSources(result: unknown): NotebookSourceSummary[] {
  const out: NotebookSourceSummary[] = [];
  if (Array.isArray(result) && Array.isArray(result[0])) {
    for (const row of result[0] as unknown[]) {
      if (!Array.isArray(row) || row.length === 0) continue;
      const idHolder = row[0];
      const id = Array.isArray(idHolder) ? idHolder[0] : idHolder;
      if (typeof id === "string" && id) {
        const title =
          typeof row[1] === "string" && row[1] ? row[1] : "Untitled";
        out.push({ id, title });
      }
    }
  }
  return out;
}

function extractAddedSourceId(result: unknown): string {
  return extractAddedSources(result)[0]?.id ?? "";
}

function buildUrlSourceData(url: string): unknown[] {
  const lower = url.toLowerCase();
  const isYoutube =
    lower.includes("youtube.com") || lower.includes("youtu.be");
  return isYoutube
    ? [null, null, null, null, null, null, null, [url], null, null, 1]
    : [null, null, [url], null, null, null, null, null, null, null, 1];
}

export async function addUrlSourceRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  url: string,
): Promise<string> {
  const sourceData = buildUrlSourceData(url);

  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "AddSource",
    [[sourceData], notebookId, templateBlock()],
    { sourcePath: `/notebook/${notebookId}`, timeoutMs: SOURCE_ADD_TIMEOUT_MS },
  );
  return extractAddedSourceId(result);
}

export async function addUrlSourcesRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  urls: string[],
): Promise<NotebookSourceSummary[]> {
  const cleanUrls = urls.map((u) => u.trim()).filter(Boolean);
  if (cleanUrls.length === 0) return [];
  const sourcesData = cleanUrls.map((url) => buildUrlSourceData(url));
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "AddSource",
    [sourcesData, notebookId, templateBlock()],
    { sourcePath: `/notebook/${notebookId}`, timeoutMs: SOURCE_ADD_TIMEOUT_MS },
  );
  return extractAddedSources(result);
}

export async function addTextSourceRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  title: string,
  content: string,
): Promise<string> {
  const sourceData = [
    null,
    [title, content],
    null,
    2,
    null,
    null,
    null,
    null,
    null,
    null,
    1,
  ];
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "AddSource",
    [[sourceData], notebookId, templateBlock()],
    { sourcePath: `/notebook/${notebookId}`, timeoutMs: SOURCE_ADD_TIMEOUT_MS },
  );
  return extractAddedSourceId(result);
}

export async function addDriveSourceRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  documentId: string,
  title = "Drive Document",
  docType: "doc" | "slides" | "sheets" | "pdf" = "doc",
): Promise<string> {
  const mimeMap: Record<string, string> = {
    doc: "application/vnd.google-apps.document",
    slides: "application/vnd.google-apps.presentation",
    sheets: "application/vnd.google-apps.spreadsheet",
    pdf: "application/pdf",
  };
  const mimeType = mimeMap[docType] ?? mimeMap.doc;
  const sourceData = [
    [documentId, mimeType, 1, title],
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    1,
  ];
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "AddSource",
    [
      [sourceData],
      notebookId,
      [2],
      [1, null, null, null, null, null, null, null, null, null, [1]],
    ],
    { sourcePath: `/notebook/${notebookId}`, timeoutMs: SOURCE_ADD_TIMEOUT_MS },
  );
  return extractAddedSourceId(result);
}

const TEXT_FILE_EXTS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".xml",
  ".html",
  ".htm",
  ".sql",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".java",
  ".go",
  ".rs",
  ".c",
  ".cpp",
  ".h",
  ".cs",
  ".rb",
  ".php",
  ".sh",
  ".ps1",
  ".log",
  ".env",
  ".toml",
  ".ini",
]);

export async function extractLocalFileText(filePath: string): Promise<{
  title: string;
  content: string;
}> {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`File not found: ${filePath}`);
  }
  const ext = path.extname(absPath).toLowerCase();
  const title = path.basename(absPath);

  if (ext === ".pdf") {
    const { extractText } = await import("unpdf");
    const buffer = fs.readFileSync(absPath);
    const extracted = await extractText(new Uint8Array(buffer), {
      mergePages: true,
    });
    const text = Array.isArray(extracted.text)
      ? extracted.text.join("\n")
      : String(extracted.text ?? "");
    if (!text.trim()) {
      throw new Error(`PDF contains no extractable text: ${filePath}`);
    }
    return { title, content: text };
  }

  if (TEXT_FILE_EXTS.has(ext) || ext === "") {
    const text = fs.readFileSync(absPath, "utf8");
    if (!text.trim()) {
      throw new Error(`File is empty or contains no readable text: ${filePath}`);
    }
    return { title, content: text };
  }

  throw new Error(
    `Unsupported local file extension "${ext}". Supported: .pdf and plain-text/code/markdown files.`,
  );
}

const NATIVE_UPLOAD_EXT_WIRE_TYPE: Record<string, number | undefined> = {
  ".pdf": 3,
  ".csv": 16,
  ".png": 13,
  ".jpg": 13,
  ".jpeg": 13,
  ".webp": 13,
  ".gif": 13,
  ".bmp": 13,
  ".heic": 13,
  ".avif": 13,
  ".mp3": 10,
  ".wav": 10,
  ".m4a": 10,
  ".aac": 10,
  ".ogg": 10,
  ".flac": 10,
  ".opus": 10,
  ".wma": 10,
  ".mp4": 25,
  ".mov": 25,
  ".webm": 25,
  ".mkv": 25,
  ".avi": 25,
  ".docx": undefined,
  ".pptx": undefined,
  ".xlsx": undefined,
  ".epub": undefined,
  ".rtf": undefined,
  ".odt": undefined,
};

function extractTentativeSourceId(result: unknown): string {
  if (!Array.isArray(result)) return "";
  // r3a parses field 3 (result[2]) -> array of TentativeOrFailedSource rows
  const candidates = Array.isArray(result[2]) ? result[2] : result;
  for (const row of candidates) {
    if (!Array.isArray(row) || row[0] === null || row[0] === undefined) {
      continue;
    }
    const sourceObj = Array.isArray(row[0]) ? row[0] : row;
    const idHolder = Array.isArray(sourceObj[0]) ? sourceObj[0][0] : sourceObj[0];
    if (typeof idHolder === "string" && idHolder) {
      return idHolder;
    }
  }
  return extractAddedSourceId(result);
}

function formatTentativeFailure(failedEntry: unknown): string {
  if (typeof failedEntry === "string") return failedEntry;
  if (!Array.isArray(failedEntry)) return JSON.stringify(failedEntry);
  const parts: string[] = [];
  for (const item of failedEntry) {
    if (typeof item === "string" && item.trim()) {
      parts.push(item.trim());
    } else if (typeof item === "number") {
      parts.push(`code=${item}`);
    } else if (Array.isArray(item)) {
      const nested = item
        .filter((x) => typeof x === "string" || typeof x === "number")
        .map((x) => String(x));
      if (nested.length > 0) parts.push(nested.join(": "));
    }
  }
  return parts.length > 0 ? parts.join(" - ") : JSON.stringify(failedEntry);
}

export async function addTentativeSourcesRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  files: Array<{ name: string; wireSourceType?: number }>,
): Promise<string[]> {
  if (files.length === 0) return [];
  const entries = files.map((f) =>
    f.wireSourceType !== undefined ? [f.name, f.wireSourceType] : [f.name],
  );
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "AddTentativeSources",
    [entries, notebookId, templateBlock()],
    { sourcePath: `/notebook/${notebookId}`, timeoutMs: SOURCE_ADD_TIMEOUT_MS },
  );
  const sourceIds: string[] = [];
  const failures: string[] = [];
  if (Array.isArray(result)) {
    const candidates = Array.isArray(result[2]) ? result[2] : result;
    for (const row of candidates) {
      if (!Array.isArray(row)) continue;
      if (row[0] === null || row[0] === undefined) {
        if (row[1] !== null && row[1] !== undefined) {
          failures.push(formatTentativeFailure(row[1]));
        }
        continue;
      }
      const sourceObj = Array.isArray(row[0]) ? row[0] : row;
      const idHolder = Array.isArray(sourceObj[0])
        ? sourceObj[0][0]
        : sourceObj[0];
      if (typeof idHolder === "string" && idHolder) {
        sourceIds.push(idHolder);
      } else if (row[1] !== null && row[1] !== undefined) {
        failures.push(formatTentativeFailure(row[1]));
      }
    }
  }
  if (failures.length > 0) {
    throw new Error(`AddTentativeSources failed: ${failures.join("; ")}`);
  }
  if (sourceIds.length === 0) {
    const single = extractTentativeSourceId(result);
    if (single) sourceIds.push(single);
  }
  return sourceIds;
}

export async function uploadScottyFile(
  http: BrowserHttpClient,
  notebookId: string,
  sourceId: string,
  fileName: string,
  bytes: Uint8Array,
  accountIndex = 0,
): Promise<void> {
  const startUrl = `${NOTEBOOKLM_BASE_URL}/upload/_/?authuser=${accountIndex}`;
  const metadata = JSON.stringify({
    PROJECT_ID: notebookId,
    SOURCE_NAME: fileName,
    SOURCE_ID: sourceId,
  });

  const startRes = await http.request(startUrl, {
    method: "POST",
    headers: {
      "x-goog-upload-protocol": "resumable",
      "x-goog-upload-command": "start",
      "x-goog-upload-header-content-length": String(bytes.byteLength),
      "x-goog-authuser": String(accountIndex),
      "content-type": "application/json",
      origin: NOTEBOOKLM_BASE_URL,
      referer: `${NOTEBOOKLM_BASE_URL}/notebook/${notebookId}`,
    },
    body: metadata,
    timeoutMs: SOURCE_ADD_TIMEOUT_MS,
  });

  const uploadUrl = startRes.headers.get("x-goog-upload-url");
  await startRes.text().catch(() => {});

  if (startRes.status === 401 || startRes.status === 403) {
    throw new AuthRequiredError(
      `Scotty upload start rejected with HTTP ${startRes.status}.`,
    );
  }
  if (!startRes.ok || !uploadUrl) {
    throw new Error(
      `Scotty upload start failed (HTTP ${startRes.status}, missing X-Goog-Upload-URL).`,
    );
  }

  const finalizeRes = await http.request(uploadUrl, {
    method: "POST",
    headers: {
      "x-goog-upload-command": "upload, finalize",
      "x-goog-upload-offset": "0",
      "x-goog-authuser": String(accountIndex),
      "content-type": "application/octet-stream",
      origin: NOTEBOOKLM_BASE_URL,
      referer: `${NOTEBOOKLM_BASE_URL}/notebook/${notebookId}`,
    },
    body: bytes,
    timeoutMs: SOURCE_ADD_TIMEOUT_MS,
  });

  const finalizeText = await finalizeRes.text().catch(() => "");
  if (finalizeRes.status === 401 || finalizeRes.status === 403) {
    throw new AuthRequiredError(
      `Scotty upload finalize rejected with HTTP ${finalizeRes.status}.`,
    );
  }
  if (!finalizeRes.ok) {
    throw new Error(
      `Scotty upload finalize failed (HTTP ${finalizeRes.status}): ${finalizeText.slice(0, 200)}`,
    );
  }
}

export async function addLocalFileSourceRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  filePath: string,
): Promise<string> {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`File not found: ${filePath}`);
  }
  const ext = path.extname(absPath).toLowerCase();
  const fileName = path.basename(absPath);

  if (ext in NATIVE_UPLOAD_EXT_WIRE_TYPE) {
    const bytes = fs.readFileSync(absPath);
    if (bytes.byteLength === 0) {
      throw new Error(`File is empty: ${filePath}`);
    }
    const wireSourceType = NATIVE_UPLOAD_EXT_WIRE_TYPE[ext];
    const ids = await addTentativeSourcesRpc(http, wiz, schema, notebookId, [
      { name: fileName, wireSourceType },
    ]);
    const sourceId = ids[0];
    if (!sourceId) {
      throw new Error(
        `AddTentativeSources did not return a source ID for "${fileName}".`,
      );
    }
    await uploadScottyFile(
      http,
      notebookId,
      sourceId,
      fileName,
      bytes,
      wiz.accountIndex,
    );
    return sourceId;
  }

  const { title, content } = await extractLocalFileText(filePath);
  return addTextSourceRpc(http, wiz, schema, notebookId, title, content);
}

export async function addLocalFileSourcesRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  filePaths: string[],
): Promise<NotebookSourceSummary[]> {
  if (filePaths.length === 0) return [];

  const nativeItems: Array<{
    fileName: string;
    wireSourceType?: number;
    bytes: Uint8Array;
  }> = [];
  const textItems: Array<{ title: string; content: string }> = [];

  for (const filePath of filePaths) {
    const absPath = path.resolve(filePath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`File not found: ${filePath}`);
    }
    const ext = path.extname(absPath).toLowerCase();
    const fileName = path.basename(absPath);

    if (ext in NATIVE_UPLOAD_EXT_WIRE_TYPE) {
      const bytes = fs.readFileSync(absPath);
      if (bytes.byteLength === 0) {
        throw new Error(`File is empty: ${filePath}`);
      }
      nativeItems.push({
        fileName,
        wireSourceType: NATIVE_UPLOAD_EXT_WIRE_TYPE[ext],
        bytes,
      });
    } else {
      textItems.push(await extractLocalFileText(filePath));
    }
  }

  const added: NotebookSourceSummary[] = [];

  if (nativeItems.length > 0) {
    const ids = await addTentativeSourcesRpc(
      http,
      wiz,
      schema,
      notebookId,
      nativeItems.map((item) => ({
        name: item.fileName,
        wireSourceType: item.wireSourceType,
      })),
    );
    if (ids.length !== nativeItems.length) {
      throw new Error(
        `AddTentativeSources returned ${ids.length} source ID(s) for ${nativeItems.length} file(s).`,
      );
    }
    for (let i = 0; i < nativeItems.length; i++) {
      const item = nativeItems[i]!;
      const sourceId = ids[i]!;
      await uploadScottyFile(
        http,
        notebookId,
        sourceId,
        item.fileName,
        item.bytes,
        wiz.accountIndex,
      );
      added.push({ id: sourceId, title: item.fileName });
    }
  }

  if (textItems.length > 0) {
    const sourcesData = textItems.map((item) => [
      null,
      [item.title, item.content],
      null,
      2,
      null,
      null,
      null,
      null,
      null,
      null,
      1,
    ]);
    const result = await callNotebookRpc(
      http,
      wiz,
      schema,
      "AddSource",
      [sourcesData, notebookId, templateBlock()],
      { sourcePath: `/notebook/${notebookId}`, timeoutMs: SOURCE_ADD_TIMEOUT_MS },
    );
    const batchAdded = extractAddedSources(result);
    if (batchAdded.length > 0) {
      added.push(...batchAdded);
    }
  }

  return added;
}

function extractStringsFromNestedArray(node: unknown): string | null {
  const parts: string[] = [];
  const visit = (cur: unknown) => {
    if (typeof cur === "string") {
      const t = cur.trim();
      if (t) parts.push(t);
      return;
    }
    if (Array.isArray(cur)) {
      for (const item of cur) visit(item);
    }
  };
  // Es richdoc shape: [ [elements, annotations], ..., objects ] -> prefer body elements at node[0][0]
  if (
    Array.isArray(node) &&
    Array.isArray(node[0]) &&
    Array.isArray(node[0][0])
  ) {
    visit(node[0][0]);
  } else {
    visit(node);
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

export async function getSourceContentRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  sourceId: string,
  notebookId?: string,
): Promise<SourceContentResult> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "GetSource",
    [[sourceId], [2], templateBlock()],
    notebookId ? { sourcePath: `/notebook/${notebookId}` } : {},
  );

  if (!Array.isArray(result)) {
    return { sourceId, title: "Untitled", content: null, raw: result };
  }

  const srcMeta = Array.isArray(result[0]) ? result[0] : null;
  const title =
    srcMeta && typeof srcMeta[1] === "string" && srcMeta[1]
      ? srcMeta[1]
      : "Untitled";

  let header: string | undefined;
  let content: string | null = null;

  // Oneof content in Uoc: field 2 (result[1]) plainText, field 3 (result[2]) text/url, field 4 (result[3]) richDoc
  if (Array.isArray(result[1])) {
    const plain = result[1] as unknown[];
    if (typeof plain[0] === "string" && plain[0]) header = plain[0];
    if (typeof plain[1] === "string") content = plain[1];
  } else if (typeof result[2] === "string") {
    content = result[2];
  } else if (result[3] !== undefined && result[3] !== null) {
    const extracted = extractStringsFromNestedArray(result[3]);
    if (extracted) content = extracted;
  }

  return {
    sourceId,
    title,
    ...(header ? { header } : {}),
    content,
    ...(content === null ? { raw: result } : {}),
  };
}

export async function deleteSourceRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  sourceId: string,
): Promise<void> {
  await callNotebookRpc(http, wiz, schema, "DeleteSource", [[[sourceId]], [2]]);
}

export async function renameSourceRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  sourceId: string,
  newTitle: string,
): Promise<void> {
  await callNotebookRpc(http, wiz, schema, "UpdateSource", [
    null,
    [sourceId],
    [[[newTitle]]],
  ]);
}

export async function getSourceGuideRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  sourceId: string,
): Promise<unknown> {
  return callNotebookRpc(http, wiz, schema, "GetSourceGuide", [[[[sourceId]]]]);
}

export async function checkSourceFreshnessRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  sourceId: string,
): Promise<unknown> {
  return callNotebookRpc(http, wiz, schema, "CheckSourceFreshness", [
    null,
    [sourceId],
    [2],
  ]);
}

export async function syncDriveSourceRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  sourceId: string,
): Promise<{ id: string | null; title: string } | null> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "SyncDriveSource",
    [null, [sourceId], [2]],
  );
  if (Array.isArray(result) && result.length > 0 && Array.isArray(result[0])) {
    const srcData = result[0] as unknown[];
    return {
      id: Array.isArray(srcData[0]) ? String(srcData[0][0] ?? "") : null,
      title: typeof srcData[1] === "string" ? srcData[1] : "Unknown",
    };
  }
  return null;
}

function parseCitationsList(rawCitations: unknown): QueryCitation[] {
  if (!Array.isArray(rawCitations)) return [];
  const out: QueryCitation[] = [];

  for (let idx = 0; idx < rawCitations.length; idx++) {
    const entry = rawCitations[idx];
    if (!Array.isArray(entry)) continue;

    const text = typeof entry[0] === "string" ? entry[0] : "";
    const ranges: QueryCitationRange[] = [];
    if (Array.isArray(entry[3])) {
      for (const r of entry[3]) {
        if (!Array.isArray(r)) continue;
        if (r.length >= 3 && typeof r[1] === "number" && typeof r[2] === "number") {
          ranges.push({ startIndex: r[1], endIndex: r[2] });
        } else if (
          r.length === 2 &&
          typeof r[0] === "number" &&
          typeof r[1] === "number"
        ) {
          ranges.push({ startIndex: r[0], endIndex: r[1] });
        }
      }
    }

    let sourceId: string | undefined;
    let url: string | undefined;
    let title: string | undefined;
    let originType: string | number | undefined;
    let originId: string | undefined;

    const citationSource = entry[5];
    if (Array.isArray(citationSource)) {
      const sourceRev = citationSource[0];
      if (Array.isArray(sourceRev)) {
        const sidHolder = sourceRev[0];
        if (Array.isArray(sidHolder) && typeof sidHolder[0] === "string") {
          sourceId = sidHolder[0];
        } else if (typeof sidHolder === "string" && sidHolder) {
          sourceId = sidHolder;
        }
      }
      const ephemeralWeb = citationSource[1];
      if (Array.isArray(ephemeralWeb)) {
        if (typeof ephemeralWeb[0] === "string" && ephemeralWeb[0]) {
          url = ephemeralWeb[0];
        }
        if (typeof ephemeralWeb[1] === "string" && ephemeralWeb[1]) {
          title = ephemeralWeb[1];
        }
      }
      const knowledgeOrigin = citationSource[2];
      if (Array.isArray(knowledgeOrigin)) {
        if (
          typeof knowledgeOrigin[0] === "string" ||
          typeof knowledgeOrigin[0] === "number"
        ) {
          originType = knowledgeOrigin[0];
        }
        if (typeof knowledgeOrigin[1] === "string" && knowledgeOrigin[1]) {
          originId = knowledgeOrigin[1];
        }
      }
    }

    const rawObjectId = entry[6];
    const objectId = Array.isArray(rawObjectId)
      ? typeof rawObjectId[0] === "string"
        ? rawObjectId[0]
        : undefined
      : typeof rawObjectId === "string"
        ? rawObjectId
        : undefined;

    if (
      text ||
      ranges.length > 0 ||
      sourceId ||
      url ||
      objectId ||
      originId
    ) {
      out.push({
        index: idx + 1,
        text,
        ...(ranges.length > 0 ? { ranges } : {}),
        ...(sourceId ? { sourceId } : {}),
        ...(url ? { url } : {}),
        ...(title ? { title } : {}),
        ...(objectId ? { objectId } : {}),
        ...(originType !== undefined ? { originType } : {}),
        ...(originId ? { originId } : {}),
      });
    }
  }

  return out;
}

function parseCitationMarkers(rawMarkers: unknown): QueryCitationMarker[] {
  if (!Array.isArray(rawMarkers)) return [];
  const out: QueryCitationMarker[] = [];

  for (const entry of rawMarkers) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const span = entry[0];
    if (
      !Array.isArray(span) ||
      typeof span[1] !== "number" ||
      typeof span[2] !== "number"
    ) {
      continue;
    }
    const rawIds = Array.isArray(entry[1]) ? entry[1] : [];
    const citationIds = rawIds
      .filter((id) => id !== null && id !== undefined)
      .map((id) => String(id));
    out.push({
      startIndex: span[1],
      endIndex: span[2],
      citationIds,
    });
  }

  return out;
}

function parseReferencedSourceIds(rawG5a: unknown): string[] {
  if (!Array.isArray(rawG5a)) return [];
  const rawList = Array.isArray(rawG5a[0]) ? rawG5a[0] : rawG5a;
  const ids: string[] = [];
  for (const entry of rawList) {
    const sid = Array.isArray(entry) ? entry[0] : entry;
    if (typeof sid === "string" && sid && !ids.includes(sid)) {
      ids.push(sid);
    }
  }
  return ids;
}

export function parseStreamingQueryResponse(rawData: string): {
  answer: string;
  thinking?: string;
  citations?: QueryCitation[];
  citationMarkers?: QueryCitationMarker[];
  referencedSourceIds?: string[];
} {
  const chunks = parseBatchExecuteChunks(rawData);
  let longestAnswer = "";
  let longestThinking = "";
  let latestCitations: QueryCitation[] = [];
  let latestMarkers: QueryCitationMarker[] = [];
  let latestReferencedSourceIds: string[] = [];

  for (const chunk of chunks) {
    if (!Array.isArray(chunk)) continue;
    for (const item of chunk) {
      if (!Array.isArray(item) || item.length < 3 || item[0] !== "wrb.fr") {
        continue;
      }
      const errArr = item[5];
      if (Array.isArray(errArr) && errArr.length > 0) {
        const code =
          typeof errArr[0] === "number"
            ? errArr[0]
            : typeof errArr[0] === "string" && /^\d+$/.test(errArr[0])
              ? Number(errArr[0])
              : undefined;
        if (code === 16) {
          throw new AuthRequiredError(
            "NotebookLM query error 16: session authentication expired.",
          );
        }
        if (code !== undefined) {
          throw new NotebookRpcError(
            code,
            `NotebookLM query failed with error code ${code}`,
          );
        }
      }

      const innerJsonStr = item[2];
      if (typeof innerJsonStr !== "string") continue;

      let innerData: unknown;
      try {
        innerData = JSON.parse(innerJsonStr);
      } catch {
        continue;
      }

      if (!Array.isArray(innerData) || innerData.length === 0) continue;
      const firstElem = innerData[0];

      if (Array.isArray(firstElem) && firstElem.length > 0) {
        const text = firstElem[0];
        if (typeof text === "string" && text.length > 0) {
          let isAnswer = false;
          if (firstElem.length > 4 && Array.isArray(firstElem[4])) {
            const typeInfo = firstElem[4] as unknown[];
            isAnswer = typeInfo[typeInfo.length - 1] === 1;
          }
          if (isAnswer && text.length > longestAnswer.length) {
            longestAnswer = text;
          } else if (!isAnswer && text.length > longestThinking.length) {
            longestThinking = text;
          }
        }
      } else if (
        typeof firstElem === "string" &&
        firstElem.length > longestThinking.length
      ) {
        longestThinking = firstElem;
      }

      if (innerData.length > 1) {
        const parsedCitations = parseCitationsList(innerData[1]);
        if (parsedCitations.length > 0) {
          latestCitations = parsedCitations;
        }
      }
      if (innerData.length > 2) {
        const parsedMarkers = parseCitationMarkers(innerData[2]);
        if (parsedMarkers.length > 0) {
          latestMarkers = parsedMarkers;
        }
      }
      if (innerData.length > 3) {
        const parsedRefIds = parseReferencedSourceIds(innerData[3]);
        if (parsedRefIds.length > 0) {
          latestReferencedSourceIds = parsedRefIds;
        }
      }
    }
  }

  return {
    answer: longestAnswer || longestThinking || "No answer received.",
    ...(longestAnswer && longestThinking ? { thinking: longestThinking } : {}),
    ...(latestCitations.length > 0 ? { citations: latestCitations } : {}),
    ...(latestMarkers.length > 0 ? { citationMarkers: latestMarkers } : {}),
    ...(latestReferencedSourceIds.length > 0
      ? { referencedSourceIds: latestReferencedSourceIds }
      : {}),
  };
}

let reqIdCounter = Math.floor(Math.random() * 900_000 + 100_000);

export async function queryNotebookRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  queryText: string,
  options: {
    sourceIds?: string[];
    noteIds?: string[];
    conversationId?: string;
    includeThinking?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<QueryResult> {
  const explicitSourceIds = options.sourceIds ?? [];
  const explicitNoteIds = options.noteIds ?? [];
  let sourceIds = [...explicitSourceIds];
  const noteIds: string[] = [];

  // Support `note:<id>` inline syntax inside `sourceIds`
  const plainSourceIds: string[] = [];
  for (const id of sourceIds) {
    if (id.startsWith("note:")) {
      const nid = id.slice(5);
      if (nid && !noteIds.includes(nid)) noteIds.push(nid);
    } else {
      plainSourceIds.push(id);
    }
  }
  for (const nid of explicitNoteIds) {
    if (nid && !noteIds.includes(nid)) noteIds.push(nid);
  }
  sourceIds = plainSourceIds;

  if (sourceIds.length === 0 && noteIds.length === 0) {
    const detail = await getNotebookRpc(http, wiz, schema, notebookId);
    sourceIds = detail.sources.map((s) => s.id);
  }

  const cid = options.conversationId || randomUUID();
  const sourcesPayload: unknown[] = [
    ...sourceIds.map((id) => [[id]]),
    ...noteIds.map((id) => [null, null, null, [id, 2]]),
  ];
  const params = [
    sourcesPayload,
    queryText,
    null,
    templateBlock(),
    cid,
    null,
    null,
    notebookId,
  ];
  const fReq = JSON.stringify([null, JSON.stringify(params)]);
  const bodyParts = [`f.req=${encodeURIComponent(fReq)}`];
  if (wiz.at) bodyParts.push(`at=${encodeURIComponent(wiz.at)}`);
  const body = `${bodyParts.join("&")}&`;

  reqIdCounter += 100_000;
  const qs = new URLSearchParams({
    bl: wiz.buildLabel,
    hl: wiz.locale || "en",
    _reqid: String(reqIdCounter),
    rt: "c",
  });
  if (wiz.fSid) qs.set("f.sid", wiz.fSid);
  if (wiz.accountIndex > 0) qs.set("authuser", String(wiz.accountIndex));

  const url = `${NOTEBOOKLM_BASE_URL}${schema.getQueryPath()}?${qs.toString()}`;
  const res = await http.request(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
      origin: NOTEBOOKLM_BASE_URL,
      referer: `${NOTEBOOKLM_BASE_URL}/notebook/${notebookId}`,
      "x-same-domain": "1",
    },
    body,
    timeoutMs: options.timeoutMs ?? QUERY_TIMEOUT_MS,
    signal: options.signal,
  });

  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel().catch(() => {});
    res.dispose();
    throw new AuthRequiredError(
      `NotebookLM query rejected with HTTP ${res.status}.`,
    );
  }

  if (res.status === 404 || res.status === 400) {
    const errBody = await res.text().catch(() => "");
    throw new ProtocolDriftError(
      `NotebookLM query returned HTTP ${res.status}: ${errBody.slice(0, 200)}`,
    );
  }

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new Error(
      `NotebookLM query failed with HTTP ${res.status}: ${errBody.slice(0, 200)}`,
    );
  }

  const rawText = await res.text();
  if (
    rawText.includes("accounts.google.com/ServiceLogin") ||
    rawText.includes("accounts.google.com/v3/signin")
  ) {
    throw new AuthRequiredError(
      "NotebookLM query redirected to Google Sign-In (session expired).",
    );
  }

  const parsed = parseStreamingQueryResponse(rawText);
  return {
    notebookId,
    conversationId: cid,
    answer: parsed.answer,
    ...(options.includeThinking && parsed.thinking
      ? { thinking: parsed.thinking }
      : {}),
    sourceIdsUsed: [
      ...sourceIds,
      ...noteIds.map((id) => `note:${id}`),
    ],
    ...(parsed.citations?.length ? { citations: parsed.citations } : {}),
    ...(parsed.citationMarkers?.length
      ? { citationMarkers: parsed.citationMarkers }
      : {}),
    ...(parsed.referencedSourceIds?.length
      ? { referencedSourceIds: parsed.referencedSourceIds }
      : {}),
  };
}

export async function configureChatRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  options: {
    goal?: "default" | "learning_guide" | "custom";
    customPrompt?: string;
    responseLength?: "default" | "longer" | "shorter";
  } = {},
): Promise<void> {
  const goal = options.goal ?? "default";
  const length = options.responseLength ?? "default";
  const goalCode = WIRE_ENUMS.chatGoal[goal] ?? 1;
  const lengthCode = WIRE_ENUMS.chatResponseLength[length] ?? 1;
  const goalArray =
    goal === "custom" && options.customPrompt
      ? [goalCode, options.customPrompt]
      : [goalCode];
  const chatSettings = [goalArray, [lengthCode]];

  await callNotebookRpc(
    http,
    wiz,
    schema,
    "RenameNotebook",
    [notebookId, [[null, null, null, null, null, null, null, chatSettings]]],
    { sourcePath: `/notebook/${notebookId}` },
  );
}

export async function getLastConversationIdRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
): Promise<string | null> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "GetLastConversationId",
    [templateBlock(), null, notebookId, 20],
    { sourcePath: `/notebook/${notebookId}` },
  );
  const candidate = Array.isArray(result)
    ? Array.isArray(result[0])
      ? Array.isArray(result[0][0])
        ? result[0][0][0]
        : result[0][0]
      : result[0]
    : null;
  return typeof candidate === "string" ? candidate : null;
}

export async function getChatHistoryRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  limit = 50,
): Promise<{ conversationId: string | null; turns: unknown }> {
  const cid = await getLastConversationIdRpc(http, wiz, schema, notebookId);
  if (!cid) return { conversationId: null, turns: [] };
  const turns = await callNotebookRpc(
    http,
    wiz,
    schema,
    "GetConversationTurns",
    [templateBlock(), null, null, cid, limit],
    { sourcePath: `/notebook/${notebookId}` },
  );
  return { conversationId: cid, turns };
}

export async function deleteChatHistoryRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
): Promise<{ deleted: boolean; conversationId: string | null }> {
  const cid = await getLastConversationIdRpc(http, wiz, schema, notebookId);
  if (!cid) return { deleted: false, conversationId: null };
  await callNotebookRpc(
    http,
    wiz,
    schema,
    "DeleteChatHistory",
    [templateBlock(), cid, null, true],
    { sourcePath: `/notebook/${notebookId}` },
  );
  return { deleted: true, conversationId: cid };
}

export async function startResearchRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  query: string,
  source: "web" | "drive" = "web",
  mode: "fast" | "deep" = "fast",
): Promise<{
  taskId: string;
  reportId: string | null;
  notebookId: string;
  query: string;
  source: "web" | "drive";
  mode: "fast" | "deep";
}> {
  const sourceType = source === "web" ? 1 : 2;
  const isDeep = mode === "deep";
  const method = isDeep ? "StartDeepResearch" : "StartFastResearch";
  const params = isDeep
    ? [null, [1], [query, sourceType], 5, notebookId]
    : [[query, sourceType], null, 1, notebookId];

  const result = await callNotebookRpc(http, wiz, schema, method, params, {
    sourcePath: `/notebook/${notebookId}`,
  });

  if (!Array.isArray(result) || !result[0]) {
    throw new Error("StartResearch did not return a research task ID.");
  }

  return {
    taskId: String(result[0]),
    reportId: result[1] ? String(result[1]) : null,
    notebookId,
    query,
    source,
    mode,
  };
}

export async function pollResearchRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
): Promise<ResearchPollResult> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "PollResearch",
    [null, null, notebookId],
    { sourcePath: `/notebook/${notebookId}` },
  );

  if (!Array.isArray(result) || result.length === 0) {
    return {
      status: "no_research",
      sources: [],
      sourceCount: 0,
      message: "No active research found",
    };
  }

  let taskList: unknown[] = result;
  if (
    Array.isArray(result[0]) &&
    result[0].length > 0 &&
    Array.isArray(result[0][0])
  ) {
    taskList = result[0] as unknown[];
  }

  for (const taskData of taskList) {
    if (!Array.isArray(taskData) || taskData.length < 2) continue;
    const taskId = taskData[0];
    if (typeof taskId !== "string") continue;

    const taskInfo = taskData[1];
    if (!Array.isArray(taskInfo)) continue;

    const queryInfo = Array.isArray(taskInfo[1]) ? taskInfo[1] : null;
    const researchMode = taskInfo[2];
    const sourcesAndSummary = Array.isArray(taskInfo[3]) ? taskInfo[3] : [];
    const statusCode = taskInfo[4];

    const queryText = queryInfo && typeof queryInfo[0] === "string" ? queryInfo[0] : "";
    const sourceType = queryInfo && queryInfo[1] === 2 ? "drive" : "web";
    const sourcesData = Array.isArray(sourcesAndSummary[0])
      ? (sourcesAndSummary[0] as unknown[])
      : [];
    const summary =
      typeof sourcesAndSummary[1] === "string" ? sourcesAndSummary[1] : "";

    const sources: ResearchDiscoveredSource[] = [];
    for (let idx = 0; idx < sourcesData.length; idx++) {
      const src = sourcesData[idx];
      if (!Array.isArray(src) || src.length < 2) continue;
      if (src[0] === null && typeof src[1] === "string") {
        sources.push({
          index: idx,
          url: "",
          title: src[1],
          description: "",
          resultType: typeof src[3] === "number" ? src[3] : 5,
        });
      } else {
        sources.push({
          index: idx,
          url: typeof src[0] === "string" ? src[0] : "",
          title: typeof src[1] === "string" ? src[1] : "",
          description: typeof src[2] === "string" ? src[2] : "",
          resultType: typeof src[3] === "number" ? src[3] : 1,
        });
      }
    }

    const status =
      statusCode === 2 || statusCode === 6 ? "completed" : "in_progress";

    return {
      taskId,
      status,
      query: queryText,
      sourceType,
      mode: researchMode === 5 ? "deep" : "fast",
      sources,
      sourceCount: sources.length,
      summary,
    };
  }

  return {
    status: "no_research",
    sources: [],
    sourceCount: 0,
    message: "No active research found",
  };
}

export async function importResearchSourcesRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  taskId: string,
  sources: ResearchDiscoveredSource[],
  options: { includeSummary?: boolean; summaryText?: string } = {},
): Promise<NotebookSourceSummary[]> {
  const includeSummary = options.includeSummary === true;
  if (sources.length === 0 && !(includeSummary && options.summaryText)) {
    return [];
  }
  const sourceArray: unknown[] = [];
  let addedSummary = false;

  for (const src of sources) {
    if (src.resultType === 5) {
      if (includeSummary) {
        const title = src.title || "Deep Research Summary";
        const content = options.summaryText || src.description || src.title || "";
        if (content) {
          sourceArray.push([
            null,
            [title, content],
            null,
            2,
            null,
            null,
            null,
            null,
            null,
            null,
            2,
          ]);
          addedSummary = true;
        }
      }
      continue;
    }
    if (!src.url) continue;
    const title = src.title || "Untitled";
    if (src.resultType === 1) {
      sourceArray.push([
        null,
        null,
        [src.url, title],
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        2,
      ]);
    } else {
      const docId = src.url.includes("id=")
        ? src.url.split("id=").pop()?.split("&")[0] || null
        : null;
      if (docId) {
        const mimeMap: Record<number, string> = {
          2: "application/vnd.google-apps.document",
          3: "application/vnd.google-apps.presentation",
          8: "application/vnd.google-apps.spreadsheet",
        };
        const mime = mimeMap[src.resultType] ?? mimeMap[2];
        sourceArray.push([
          [docId, mime, 1, title],
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          2,
        ]);
      } else {
        sourceArray.push([
          null,
          null,
          [src.url, title],
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          2,
        ]);
      }
    }
  }

  if (includeSummary && !addedSummary && options.summaryText) {
    sourceArray.push([
      null,
      ["Deep Research Summary", options.summaryText],
      null,
      2,
      null,
      null,
      null,
      null,
      null,
      null,
      2,
    ]);
  }

  if (sourceArray.length === 0) return [];
  let result: unknown;
  try {
    result = await callNotebookRpc(
      http,
      wiz,
      schema,
      "ImportResearch",
      [null, [1], taskId, notebookId, sourceArray],
      { sourcePath: `/notebook/${notebookId}`, timeoutMs: 120_000 },
    );
  } catch (err) {
    if (err instanceof NotebookRpcError && err.code === 9) {
      throw new NotebookRpcError(
        9,
        `NotebookLM could not import the selected research sources (taskId=${taskId}): the selected URLs may be unreachable/blocked or this research task has already been imported/expired.`,
      );
    }
    throw err;
  }

  const imported: NotebookSourceSummary[] = [];
  if (Array.isArray(result)) {
    const rows =
      result.length > 0 &&
      Array.isArray(result[0]) &&
      result[0].length > 0 &&
      Array.isArray(result[0][0])
        ? (result[0] as unknown[])
        : result;
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const id = Array.isArray(row[0]) ? row[0][0] : row[0];
      if (typeof id === "string" && id) {
        imported.push({
          id,
          title: typeof row[1] === "string" && row[1] ? row[1] : "Untitled",
        });
      }
    }
  }
  return imported;
}

export async function createStudioArtifactRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  input: {
    notebookId: string;
    type:
      | "audio"
      | "video"
      | "report"
      | "flashcards"
      | "quiz"
      | "infographic"
      | "slide_deck"
      | "data_table";
    sourceIds: string[];
    noteIds?: string[];
    language?: string;
    focusPrompt?: string;
    reportType?: string;
    reportDescription?: string;
    audioFormat?: "deep_dive" | "brief" | "critique" | "debate";
    audioLength?: "short" | "default" | "long";
    videoStyle?: string;
    orientation?: "landscape" | "portrait" | "square";
    quantity?: "fewer" | "standard" | "more";
    difficulty?: "easy" | "medium" | "hard";
  },
): Promise<{
  artifactId: string | null;
  notebookId: string;
  type: string;
  status: string;
}> {
  const { notebookId, type } = input;
  const language = input.language ?? "en";
  const focusPrompt = input.focusPrompt ?? "";

  const plainSourceIds: string[] = [];
  const noteIds: string[] = [];
  for (const sid of input.sourceIds) {
    if (sid.startsWith("note:")) {
      const nid = sid.slice(5);
      if (nid && !noteIds.includes(nid)) noteIds.push(nid);
    } else if (sid && !plainSourceIds.includes(sid)) {
      plainSourceIds.push(sid);
    }
  }
  for (const nid of input.noteIds ?? []) {
    if (nid && !noteIds.includes(nid)) noteIds.push(nid);
  }

  const sourcesNested: unknown[] = [
    ...plainSourceIds.map((sid) => [[sid]]),
    ...noteIds.map((nid) => [null, null, null, null, null, null, [nid, 2]]),
  ];
  const sourcesSimple = plainSourceIds.map((sid) => [sid]);

  let params: unknown[];
  if (type === "audio") {
    const fmt = WIRE_ENUMS.audioFormat[input.audioFormat ?? "deep_dive"] ?? 1;
    const len = WIRE_ENUMS.audioLength[input.audioLength ?? "default"] ?? 2;
    params = [
      [2],
      notebookId,
      [
        null,
        null,
        1,
        sourcesNested,
        null,
        null,
        [null, [focusPrompt, len, null, sourcesSimple, language, null, fmt]],
      ],
    ];
  } else if (type === "video") {
    const style = WIRE_ENUMS.videoStyle[input.videoStyle ?? "auto"] ?? 1;
    params = [
      [2],
      notebookId,
      [
        null,
        null,
        3,
        sourcesNested,
        null,
        null,
        [
          null,
          [focusPrompt, null, null, sourcesSimple, language, null, 1, null, null, style],
        ],
      ],
    ];
  } else if (type === "report") {
    const reportOptions =
      input.reportType || input.reportDescription
        ? [
            input.reportType || focusPrompt,
            input.reportDescription ?? null,
            focusPrompt || null,
            sourcesSimple,
            language,
          ]
        : [focusPrompt, null, null, sourcesSimple, language];
    params = [
      [2],
      notebookId,
      [
        null,
        null,
        2,
        sourcesNested,
        null,
        null,
        [null, reportOptions],
      ],
    ];
  } else if (type === "flashcards" || type === "quiz") {
    const variant =
      type === "quiz"
        ? WIRE_ENUMS.studioVariant.QUIZ
        : WIRE_ENUMS.studioVariant.FLASHCARDS;
    const optionPair = [
      WIRE_ENUMS.quizQuantity[input.quantity ?? "standard"] ?? 2,
      WIRE_ENUMS.quizDifficulty[input.difficulty ?? "medium"] ?? 2,
    ];
    const instructions = focusPrompt || null;
    const inner =
      variant === WIRE_ENUMS.studioVariant.QUIZ
        ? [variant, null, instructions, null, null, null, null, optionPair]
        : [variant, null, instructions, null, null, null, optionPair];
    params = [
      artifactClientOptions(),
      notebookId,
      [null, null, 4, sourcesNested, null, null, null, null, null, [null, inner]],
    ];
  } else if (type === "infographic") {
    const orient =
      WIRE_ENUMS.infographicOrientation[input.orientation ?? "landscape"] ?? 1;
    params = [
      [2],
      notebookId,
      [
        null,
        null,
        7,
        sourcesNested,
        null,
        null,
        [
          null,
          [
            focusPrompt,
            null,
            null,
            sourcesSimple,
            language,
            null,
            null,
            null,
            null,
            null,
            orient,
          ],
        ],
      ],
    ];
  } else if (type === "slide_deck") {
    params = [
      [2],
      notebookId,
      [
        null,
        null,
        8,
        sourcesNested,
        null,
        null,
        [null, [focusPrompt, null, null, sourcesSimple, language]],
      ],
    ];
  } else {
    params = [
      [2],
      notebookId,
      [
        null,
        null,
        9,
        sourcesNested,
        null,
        null,
        [null, [focusPrompt, null, null, sourcesSimple, language]],
      ],
    ];
  }

  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "StudioGenerate",
    params,
    { sourcePath: `/notebook/${notebookId}` },
  );

  const first = Array.isArray(result) ? result[0] : null;
  const artifactId =
    Array.isArray(first) && typeof first[0] === "string" ? first[0] : null;
  const statusCode =
    Array.isArray(first) && first.length > 4 ? first[4] : undefined;

  return {
    artifactId,
    notebookId,
    type,
    status: statusCode !== undefined ? studioStatusToString(statusCode) : "in_progress",
  };
}

export function resolveStudioArtifactType(item: unknown[]): string {
  const typeCode = typeof item[2] === "number" ? item[2] : 0;
  if (typeCode === 4) {
    const optionsBlock = Array.isArray(item[9]) ? item[9] : null;
    const variantBlock =
      optionsBlock && Array.isArray(optionsBlock[1]) ? optionsBlock[1] : null;
    const variant = variantBlock ? variantBlock[0] : undefined;
    if (variant === WIRE_ENUMS.studioVariant.QUIZ) return "quiz";
    if (variant === WIRE_ENUMS.studioVariant.INTERACTIVE_MIND_MAP) {
      return "mind_map";
    }
    return "flashcards";
  }

  const typeMap: Record<number, string> = {
    1: "audio",
    2: "report",
    3: "video",
    7: "infographic",
    8: "slide_deck",
    9: "data_table",
  };
  return typeMap[typeCode] ?? "unknown";
}

function isHttpUrl(val: unknown): val is string {
  return typeof val === "string" && /^https?:\/\//i.test(val.trim());
}

function pickMediaFromList(entries: unknown): {
  primary: string | null;
  all: string[];
} {
  if (!Array.isArray(entries)) return { primary: null, all: [] };
  const all: string[] = [];
  let preferred: string | null = null;
  for (const entry of entries) {
    if (!Array.isArray(entry)) continue;
    const url = isHttpUrl(entry[0]) ? entry[0].trim() : null;
    if (!url) continue;
    all.push(url);
    const mediaType = entry[1];
    // type 4 is direct downloadable audio/video stream in NotebookLM Dt entries
    if (mediaType === 4 && !preferred) {
      preferred = url;
    }
  }
  return { primary: preferred ?? all[0] ?? null, all };
}

export function extractStudioArtifactPayload(
  type: string,
  item: unknown[],
): {
  content: string | null;
  mediaUrl: string | null;
  mediaUrls: string[];
} {
  let content: string | null =
    Array.isArray(item[7]) && typeof item[7][0] === "string"
      ? item[7][0]
      : null;
  let mediaUrl: string | null =
    typeof item[8] === "string" && item[8] ? item[8] : null;
  const mediaUrls: string[] = [];
  if (mediaUrl) mediaUrls.push(mediaUrl);

  if (type === "audio" && Array.isArray(item[6])) {
    const audio = item[6] as unknown[];
    const dt = pickMediaFromList(audio[5]);
    const fallback = isHttpUrl(audio[2])
      ? audio[2].trim()
      : isHttpUrl(audio[3])
        ? audio[3].trim()
        : null;
    const chosen = dt.primary ?? fallback;
    if (chosen && !mediaUrl) mediaUrl = chosen;
    for (const u of dt.all) {
      if (!mediaUrls.includes(u)) mediaUrls.push(u);
    }
    if (fallback && !mediaUrls.includes(fallback)) mediaUrls.push(fallback);
  } else if (type === "video" && Array.isArray(item[8])) {
    const video = item[8] as unknown[];
    const dt = pickMediaFromList(video[4]);
    const fallback = isHttpUrl(video[1]) ? video[1].trim() : null;
    const chosen = dt.primary ?? fallback;
    if (chosen && !mediaUrl) mediaUrl = chosen;
    for (const u of dt.all) {
      if (!mediaUrls.includes(u)) mediaUrls.push(u);
    }
    if (fallback && !mediaUrls.includes(fallback)) mediaUrls.push(fallback);
  } else if (type === "report" && Array.isArray(item[7])) {
    const rep = item[7] as unknown[];
    if (!content && rep[2] !== undefined && rep[2] !== null) {
      content =
        typeof rep[2] === "string"
          ? rep[2]
          : extractStringsFromNestedArray(rep[2]);
    }
  } else if (type === "infographic" && Array.isArray(item[14])) {
    const info = item[14] as unknown[];
    if (Array.isArray(info[2])) {
      for (const sec of info[2]) {
        if (!Array.isArray(sec)) continue;
        const img = Array.isArray(sec[1]) ? sec[1] : null;
        const url = img && isHttpUrl(img[0]) ? img[0].trim() : null;
        if (url && !mediaUrls.includes(url)) mediaUrls.push(url);
      }
      if (!mediaUrl && mediaUrls.length > 0) mediaUrl = mediaUrls[0] ?? null;
    }
  } else if (type === "slide_deck" && Array.isArray(item[16])) {
    const slides = item[16] as unknown[];
    const pdfUrl = isHttpUrl(slides[3]) ? slides[3].trim() : null;
    const altUrl = isHttpUrl(slides[4]) ? slides[4].trim() : null;
    if (pdfUrl) {
      if (!mediaUrl) mediaUrl = pdfUrl;
      if (!mediaUrls.includes(pdfUrl)) mediaUrls.push(pdfUrl);
    }
    if (altUrl) {
      if (!mediaUrl) mediaUrl = altUrl;
      if (!mediaUrls.includes(altUrl)) mediaUrls.push(altUrl);
    }
    if (Array.isArray(slides[2])) {
      for (const slide of slides[2]) {
        if (!Array.isArray(slide)) continue;
        const img = Array.isArray(slide[0]) ? slide[0] : null;
        const url = img && isHttpUrl(img[0]) ? img[0].trim() : null;
        if (url && !mediaUrls.includes(url)) mediaUrls.push(url);
      }
      if (!mediaUrl && mediaUrls.length > 0) mediaUrl = mediaUrls[0] ?? null;
    }
  } else if (
    (type === "quiz" || type === "flashcards" || type === "mind_map") &&
    Array.isArray(item[9])
  ) {
    const appNode = item[9] as unknown[];
    if (!content && typeof appNode[3] === "string" && appNode[3]) {
      content = appNode[3];
    }
  } else if (type === "data_table" && Array.isArray(item[18])) {
    if (!content) {
      content = JSON.stringify(item[18]);
    }
  }

  return { content, mediaUrl, mediaUrls };
}

export async function pollStudioStatusRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
): Promise<StudioArtifactInfo[]> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "StudioStatus",
    [[2], notebookId, 'NOT artifact.status = "ARTIFACT_STATUS_SUGGESTED"'],
    { sourcePath: `/notebook/${notebookId}` },
  );

  if (!Array.isArray(result) || result.length === 0) return [];
  const list = Array.isArray(result[0]) ? result[0] : result;

  const out: StudioArtifactInfo[] = [];
  for (const item of list) {
    if (!Array.isArray(item) || item.length < 5) continue;
    const artifactId = typeof item[0] === "string" ? item[0] : "";
    const title = typeof item[1] === "string" ? item[1] : "";
    const statusCode = item[4];
    const type = resolveStudioArtifactType(item);
    const extracted = extractStudioArtifactPayload(type, item);

    out.push({
      artifactId,
      title,
      type,
      status: studioStatusToString(statusCode),
      content: extracted.content,
      mediaUrl: extracted.mediaUrl,
      ...(extracted.mediaUrls.length > 0
        ? { mediaUrls: extracted.mediaUrls }
        : {}),
    });
  }
  return out;
}

export async function getArtifactContentRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  artifactId: string,
): Promise<{
  artifactId: string;
  type?: string;
  html: string | null;
  mindMapTree: string | null;
  content?: string | null;
  mediaUrl?: string | null;
  mediaUrls?: string[];
  raw?: unknown;
}> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "GetInteractiveHtml",
    [artifactId],
    { sourcePath: `/notebook/${notebookId}` },
  );
  const artifactRow =
    Array.isArray(result) && Array.isArray(result[0])
      ? (result[0] as unknown[])
      : null;
  const node = artifactRow ? artifactRow[9] : null;
  const type = artifactRow ? resolveStudioArtifactType(artifactRow) : undefined;
  const extracted = artifactRow && type
    ? extractStudioArtifactPayload(type, artifactRow)
    : { content: null, mediaUrl: null, mediaUrls: [] };

  if (Array.isArray(node)) {
    return {
      artifactId,
      ...(type ? { type } : {}),
      html: typeof node[0] === "string" ? node[0] : null,
      mindMapTree: typeof node[3] === "string" ? node[3] : null,
      ...(extracted.content ? { content: extracted.content } : {}),
      ...(extracted.mediaUrl ? { mediaUrl: extracted.mediaUrl } : {}),
      ...(extracted.mediaUrls.length > 0
        ? { mediaUrls: extracted.mediaUrls }
        : {}),
    };
  }
  if (extracted.content || extracted.mediaUrl || extracted.mediaUrls.length > 0) {
    return {
      artifactId,
      ...(type ? { type } : {}),
      html: null,
      mindMapTree: null,
      ...(extracted.content ? { content: extracted.content } : {}),
      ...(extracted.mediaUrl ? { mediaUrl: extracted.mediaUrl } : {}),
      ...(extracted.mediaUrls.length > 0
        ? { mediaUrls: extracted.mediaUrls }
        : {}),
    };
  }
  return { artifactId, html: null, mindMapTree: null, raw: result };
}

export async function renameArtifactRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  artifactId: string,
  newTitle: string,
): Promise<void> {
  await callNotebookRpc(
    http,
    wiz,
    schema,
    "RenameArtifact",
    [[artifactId, newTitle], [["title"]]],
    { sourcePath: `/notebook/${notebookId}` },
  );
}

export async function exportArtifactRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  artifactId: string,
  format: "docs" | "sheets" = "docs",
  title = "Export",
): Promise<unknown> {
  const code = WIRE_ENUMS.exportFormat[format] ?? 1;
  return callNotebookRpc(
    http,
    wiz,
    schema,
    "ExportArtifact",
    [null, artifactId, null, title, code],
    { sourcePath: `/notebook/${notebookId}` },
  );
}

export async function deleteStudioArtifactRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  artifactId: string,
): Promise<void> {
  await callNotebookRpc(
    http,
    wiz,
    schema,
    "StudioDelete",
    [[2], artifactId],
    { sourcePath: `/notebook/${notebookId}` },
  );
}

export async function generateMindMapRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  sourceIds: string[],
): Promise<{ mindMapJson: string | null; generationId: string | null }> {
  const result = await callNotebookRpc(http, wiz, schema, "GenerateMindMap", [
    sourceIds.map((id) => [[id]]),
    null,
    null,
    null,
    null,
    ["interactive_mindmap", [["[CONTEXT]", ""]], ""],
    null,
    [2, null, [1]],
  ]);
  const inner =
    Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
  if (Array.isArray(inner)) {
    return {
      mindMapJson: typeof inner[0] === "string" ? inner[0] : null,
      generationId:
        Array.isArray(inner[2]) && typeof inner[2][0] === "string"
          ? inner[2][0]
          : null,
    };
  }
  return { mindMapJson: null, generationId: null };
}

export async function saveMindMapRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  mindMapJson: string,
  sourceIds: string[],
  title = "Mind Map",
): Promise<{ mindMapId: string | null; title: string; mindMapJson: string | null }> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "CreateNote",
    [notebookId, mindMapJson, [2, null, null, 5, sourceIds.map((id) => [id])], null, title],
    { sourcePath: `/notebook/${notebookId}` },
  );
  const inner =
    Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
  if (Array.isArray(inner)) {
    return {
      mindMapId: typeof inner[0] === "string" ? inner[0] : null,
      title: typeof inner[4] === "string" ? inner[4] : title,
      mindMapJson: typeof inner[1] === "string" ? inner[1] : null,
    };
  }
  return { mindMapId: null, title, mindMapJson: null };
}

function parseRawNotes(result: unknown): Array<NoteRecord & { isMindMap: boolean }> {
  if (!Array.isArray(result)) return [];
  const isRowLike = (item: unknown) =>
    Array.isArray(item) &&
    item.length > 0 &&
    (typeof item[0] === "string" ||
      (item[0] === null &&
        Array.isArray(item[1]) &&
        typeof (item[1] as unknown[])[0] === "string"));

  const container = isRowLike(result[0])
    ? result
    : Array.isArray(result[0])
      ? (result[0] as unknown[])
      : [];

  const out: Array<NoteRecord & { isMindMap: boolean }> = [];
  for (const item of container) {
    if (!isRowLike(item)) continue;
    const arr = item as unknown[];
    const row =
      typeof arr[0] === "string"
        ? arr
        : [(arr[1] as unknown[])[0], arr[1], ...arr.slice(2)];
    const details = row[1];
    if (!Array.isArray(details)) continue;

    const content = typeof details[1] === "string" ? details[1] : null;
    const title = typeof details[4] === "string" ? details[4] : "Untitled";
    const meta2 = Array.isArray(details[2]) ? details[2] : null;
    const createdAt = meta2
      ? parseRpcTimestamp(meta2[2] ?? meta2)
      : null;

    let isMindMap = false;
    if (content) {
      const t = content.trim();
      isMindMap =
        t.startsWith("{") && (t.includes('"children"') || t.includes('"nodes"'));
    }

    out.push({
      id: String(row[0]),
      title,
      content,
      createdAt,
      isMindMap,
    });
  }
  return out;
}

export async function listNotesRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  includeMindMaps = false,
): Promise<NoteRecord[]> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "GetNotes",
    [notebookId],
    { sourcePath: `/notebook/${notebookId}` },
  );
  return parseRawNotes(result)
    .filter((n) => (includeMindMaps ? n.isMindMap : !n.isMindMap))
    .map(({ isMindMap: _ignore, ...rest }) => rest);
}

export async function createNoteRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  title: string,
  content = "",
): Promise<{ noteId: string; title: string; notebookId: string }> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "CreateNote",
    [notebookId, "", [1], null, title],
    { sourcePath: `/notebook/${notebookId}` },
  );

  let noteId: string | null = null;
  if (Array.isArray(result) && result.length > 0) {
    if (Array.isArray(result[0]) && typeof result[0][0] === "string") {
      noteId = result[0][0];
    } else if (typeof result[0] === "string") {
      noteId = result[0];
    }
  }
  if (!noteId) {
    throw new Error("CreateNote returned no usable note ID.");
  }

  await updateNoteRpc(http, wiz, schema, notebookId, noteId, content, title);
  return { noteId, title, notebookId };
}

export async function updateNoteRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  noteId: string,
  content: string,
  title: string,
): Promise<void> {
  await callNotebookRpc(
    http,
    wiz,
    schema,
    "UpdateNote",
    [notebookId, noteId, [[[content, title, [], 0]]]],
    { sourcePath: `/notebook/${notebookId}` },
  );
}

export async function deleteNoteOrMindMapRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  noteId: string,
): Promise<void> {
  const list = await callNotebookRpc(
    http,
    wiz,
    schema,
    "GetNotes",
    [notebookId],
    { sourcePath: `/notebook/${notebookId}` },
  );
  let timestamp: unknown = null;
  if (Array.isArray(list)) {
    const rows = Array.isArray(list[0]) ? (list[0] as unknown[]) : list;
    for (const entry of rows) {
      if (!Array.isArray(entry)) continue;
      const rowId =
        typeof entry[0] === "string"
          ? entry[0]
          : entry[0] === null &&
              Array.isArray(entry[1]) &&
              typeof (entry[1] as unknown[])[0] === "string"
            ? String((entry[1] as unknown[])[0])
            : null;
      if (rowId !== noteId) continue;
      const details = entry[1];
      if (Array.isArray(details) && Array.isArray(details[2]) && details[2][2]) {
        timestamp = details[2][2];
      }
      break;
    }
  }

  await callNotebookRpc(
    http,
    wiz,
    schema,
    "DeleteNote",
    [notebookId, null, [noteId], [2]],
    { sourcePath: `/notebook/${notebookId}` },
  );

  if (timestamp) {
    await callNotebookRpc(
      http,
      wiz,
      schema,
      "GetNotes",
      [notebookId, null, timestamp, [2]],
      { sourcePath: `/notebook/${notebookId}` },
    );
  }
}

export async function getShareStatusRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
): Promise<unknown> {
  return callNotebookRpc(
    http,
    wiz,
    schema,
    "GetShareStatus",
    [notebookId, [2]],
    { sourcePath: `/notebook/${notebookId}` },
  );
}

export async function setNotebookPublicRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  isPublic: boolean,
): Promise<{
  notebookId: string;
  access: "anyone_with_link" | "restricted";
  url: string;
  status: unknown;
}> {
  const access = isPublic
    ? WIRE_ENUMS.shareAccess.ANYONE_WITH_LINK
    : WIRE_ENUMS.shareAccess.RESTRICTED;
  await callNotebookRpc(
    http,
    wiz,
    schema,
    "ShareNotebook",
    [[[notebookId, null, [access], [access, ""]]], 1, null, [2]],
    { sourcePath: `/notebook/${notebookId}` },
  );
  return {
    notebookId,
    access: isPublic ? "anyone_with_link" : "restricted",
    url: `${NOTEBOOKLM_BASE_URL}/notebook/${notebookId}`,
    status: await getShareStatusRpc(http, wiz, schema, notebookId),
  };
}

export async function setNotebookUserPermissionRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  email: string,
  role: "editor" | "viewer" | "remove",
  notify = true,
  message = "",
): Promise<{
  notebookId: string;
  email: string;
  role: string;
  status: unknown;
}> {
  const isRemoval = role === "remove";
  const permission = isRemoval ? 4 : (WIRE_ENUMS.sharePermission[role] ?? 3);
  const messageBlock = isRemoval ? [0, ""] : [message ? 0 : 1, message];
  await callNotebookRpc(
    http,
    wiz,
    schema,
    "ShareNotebook",
    [
      [[notebookId, [[email, null, permission]], null, messageBlock]],
      isRemoval ? 0 : notify ? 1 : 0,
      null,
      [2],
    ],
    { sourcePath: `/notebook/${notebookId}` },
  );
  return {
    notebookId,
    email,
    role,
    status: await getShareStatusRpc(http, wiz, schema, notebookId),
  };
}

export const QUOTA_ACTION_NAMES: Record<number, string> = {
  1: "chat",
  3: "audio_overview",
  5: "sources_per_notebook",
  6: "video_overview",
  7: "report",
  10: "daily_limit",
  11: "deep_research",
  12: "infographic",
  13: "slide_deck",
  14: "slides_edit",
  15: "mind_map",
  17: "cinematics",
};

export async function searchNotebooksRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  query: string,
  options: {
    scopes?: number[];
    pageSize?: number;
    sessionId?: string;
  } = {},
): Promise<NotebookSearchResult> {
  const scopes =
    options.scopes && options.scopes.length > 0 ? options.scopes : [1];
  const pageSize = options.pageSize ?? 20;
  const sessionId = options.sessionId ?? randomUUID();

  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "BatchSearchNotebooks",
    [null, query, scopes.map((s) => [s, [pageSize]]), sessionId],
  );

  let groups: unknown[] = [];
  if (Array.isArray(result)) {
    if (typeof result[0] === "number") {
      groups = [result];
    } else if (Array.isArray(result[0])) {
      groups =
        typeof result[0][0] === "number"
          ? result
          : Array.isArray(result[0][0])
            ? (result[0] as unknown[])
            : result;
    } else {
      groups = result;
    }
  }

  const results: NotebookSearchResultItem[] = [];
  let totalCount = 0;

  for (const group of groups) {
    if (!Array.isArray(group)) continue;
    const scope = typeof group[0] === "number" ? group[0] : undefined;
    const pageBlock = Array.isArray(group[4]) ? group[4] : null;
    const rows =
      pageBlock && Array.isArray(pageBlock[0])
        ? (pageBlock[0] as unknown[])
        : [];
    const groupTotal =
      pageBlock && typeof pageBlock[1] === "number"
        ? pageBlock[1]
        : rows.length;
    totalCount += groupTotal;

    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const notebookId =
        typeof row[0] === "string"
          ? row[0]
          : Array.isArray(row[0]) && typeof row[0][0] === "string"
            ? row[0][0]
            : "";
      if (!notebookId) continue;

      const title =
        typeof row[1] === "string" && row[1]
          ? row[1]
          : Array.isArray(row[0]) && typeof row[0][1] === "string" && row[0][1]
            ? row[0][1]
            : "Untitled";
      const snippet =
        typeof row[2] === "string" && row[2] ? row[2] : undefined;

      results.push({
        notebookId,
        title,
        ...(snippet ? { snippet } : {}),
        ...(scope !== undefined ? { scope } : {}),
        matchType: "remote",
      });
    }
  }

  return {
    query,
    source: "remote",
    results,
    totalCount: totalCount || results.length,
    ...(results.length === 0 ? { raw: result } : {}),
  };
}

export async function getQuotaSummaryRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
): Promise<QuotaSummary> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "ListQuotaSummary",
    [templateBlock()],
  );

  if (!Array.isArray(result)) {
    return {
      tierCode: null,
      usageWindows: [],
      featureQuotas: [],
      raw: result,
    };
  }

  const tierCode = typeof result[0] === "number" ? result[0] : null;
  const usageWindows: QuotaUsageWindow[] = [];
  const rawWindows = Array.isArray(result[1]) ? (result[1] as unknown[]) : [];
  for (const row of rawWindows) {
    if (!Array.isArray(row)) continue;
    const windowCode = typeof row[4] === "number" ? row[4] : 0;
    const window: QuotaUsageWindow["window"] =
      windowCode === 1 ? "daily" : windowCode === 2 ? "monthly" : "unknown";
    const resetAt =
      parseRpcTimestamp(row[5]) ??
      (typeof row[5] === "number" && row[5] >= 1_000_000_000
        ? new Date(row[5] * 1000).toISOString()
        : null);
    usageWindows.push({
      windowCode,
      window,
      resetAt,
      usedPercent: typeof row[6] === "number" ? row[6] : null,
      remainingPercent: typeof row[7] === "number" ? row[7] : null,
    });
  }

  const featureQuotas: FeatureQuota[] = [];
  const rawFeatures = Array.isArray(result[3]) ? (result[3] as unknown[]) : [];
  for (const row of rawFeatures) {
    if (!Array.isArray(row)) continue;
    const actionCode = typeof row[0] === "number" ? row[0] : -1;
    if (actionCode < 0) continue;
    const action = QUOTA_ACTION_NAMES[actionCode] ?? `action_${actionCode}`;
    const resetWindowCode = typeof row[4] === "number" ? row[4] : undefined;
    const resetWindow =
      resetWindowCode === 1
        ? "daily"
        : resetWindowCode === 2
          ? "monthly"
          : resetWindowCode !== undefined
            ? String(resetWindowCode)
            : undefined;
    featureQuotas.push({
      actionCode,
      action,
      allowed: Boolean(row[1]),
      ...(typeof row[2] === "number" ? { limit: row[2] } : {}),
      ...(typeof row[3] === "number" || typeof row[3] === "string"
        ? { limitType: row[3] }
        : {}),
      ...(resetWindow !== undefined ? { resetWindow } : {}),
      ...(typeof row[5] === "number" ? { usedRatio: row[5] } : {}),
    });
  }

  return {
    tierCode,
    usageWindows,
    featureQuotas,
  };
}

export async function cancelResearchRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  taskId: string,
  notebookId?: string,
): Promise<{ cancelled: boolean; taskId: string; notebookId?: string }> {
  await callNotebookRpc(
    http,
    wiz,
    schema,
    "CancelDiscoverSourcesJob",
    [templateBlock(), null, taskId],
    notebookId ? { sourcePath: `/notebook/${notebookId}` } : {},
  );
  return {
    cancelled: true,
    taskId,
    ...(notebookId ? { notebookId } : {}),
  };
}

export async function cancelChatGenerationRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  generationId: string,
  notebookId?: string,
): Promise<{ cancelled: boolean; generationId: string }> {
  await callNotebookRpc(
    http,
    wiz,
    schema,
    "CancelGeneration",
    [null, generationId],
    notebookId ? { sourcePath: `/notebook/${notebookId}` } : {},
  );
  return {
    cancelled: true,
    generationId,
  };
}

export async function generateReportSuggestionsRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  sourceIds?: string[],
): Promise<{
  notebookId: string;
  suggestions: ReportSuggestion[];
  raw?: unknown;
}> {
  let ids = sourceIds;
  if (!ids || ids.length === 0) {
    const detail = await getNotebookRpc(http, wiz, schema, notebookId);
    ids = detail.sources.map((s) => s.id);
  }
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "GenerateReportSuggestions",
    [templateBlock(), notebookId, ids.map((id) => [id])],
    { sourcePath: `/notebook/${notebookId}` },
  );

  const rows: unknown[] =
    Array.isArray(result) && Array.isArray(result[0])
      ? Array.isArray(result[0][0])
        ? (result[0] as unknown[])
        : result
      : [];

  const suggestions: ReportSuggestion[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const title = typeof row[0] === "string" ? row[0] : "";
    const description = typeof row[1] === "string" ? row[1] : "";
    const prompt = typeof row[2] === "string" ? row[2] : "";
    const rowSourceIds = Array.isArray(row[3])
      ? (row[3] as unknown[])
          .map((x) =>
            typeof x === "string"
              ? x
              : Array.isArray(x) && typeof x[0] === "string"
                ? x[0]
                : "",
          )
          .filter(Boolean)
      : [];
    const audience =
      typeof row[4] === "string" && row[4] ? row[4] : undefined;
    const styleCode = typeof row[5] === "number" ? row[5] : undefined;
    if (title || description || prompt) {
      suggestions.push({
        title,
        description,
        prompt,
        sourceIds: rowSourceIds,
        ...(audience ? { audience } : {}),
        ...(styleCode !== undefined ? { styleCode } : {}),
      });
    }
  }

  return {
    notebookId,
    suggestions,
    ...(suggestions.length === 0 ? { raw: result } : {}),
  };
}

const ARTIFACT_CUSTOMIZATION_TYPE_CODES: Record<string, number> = {
  audio: 1,
  report: 2,
  video: 3,
  flashcards: 4,
  quiz: 4,
  infographic: 7,
  slide_deck: 8,
  data_table: 9,
};

export async function getArtifactCustomizationChoicesRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  artifactType: string | number,
): Promise<{
  artifactType: string;
  artifactTypeCode: number;
  choices: unknown;
}> {
  const artifactTypeCode =
    typeof artifactType === "number"
      ? artifactType
      : ARTIFACT_CUSTOMIZATION_TYPE_CODES[artifactType];
  if (artifactTypeCode === undefined || !Number.isFinite(artifactTypeCode)) {
    throw new Error(
      `Unsupported artifact type "${String(artifactType)}". Expected one of: ${Object.keys(ARTIFACT_CUSTOMIZATION_TYPE_CODES).join(", ")}, or a numeric type code.`,
    );
  }

  const choices = await callNotebookRpc(
    http,
    wiz,
    schema,
    "GetArtifactCustomizationChoices",
    [templateBlock(), null, artifactTypeCode],
  );

  return {
    artifactType: String(artifactType),
    artifactTypeCode,
    choices,
  };
}

export async function copyNotebookRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  notebookId: string,
  newTitle?: string,
): Promise<{ notebookId: string; title: string; sourceNotebookId: string }> {
  const result = await callNotebookRpc(
    http,
    wiz,
    schema,
    "CopyNotebook",
    [templateBlock(), notebookId, newTitle ?? null],
    { sourcePath: `/notebook/${notebookId}` },
  );

  const row =
    Array.isArray(result) &&
    Array.isArray(result[0]) &&
    typeof result[0][2] === "string"
      ? (result[0] as unknown[])
      : Array.isArray(result)
        ? result
        : null;

  const copiedId =
    row && typeof row[2] === "string" && row[2]
      ? row[2]
      : row && typeof row[0] === "string" && row[0] && row.length < 3
        ? row[0]
        : "";

  if (!copiedId) {
    throw new Error("CopyNotebook did not return a new notebook ID.");
  }

  const copiedTitle =
    row && typeof row[0] === "string" && row[0] && row[0] !== copiedId
      ? row[0]
      : (newTitle ?? "Copied Notebook");

  return {
    notebookId: copiedId,
    title: copiedTitle,
    sourceNotebookId: notebookId,
  };
}
