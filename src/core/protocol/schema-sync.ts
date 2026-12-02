import fs from "node:fs";
import path from "node:path";
import { getSchemaCachePath, getSchemaOverridesPath } from "../config/paths.js";
import { BrowserHttpClient } from "../transport/http-client.js";
import type { WizBootstrapData } from "./wiz-bootstrap.js";

export interface WizKeyMap {
  at: string;
  buildLabel: string;
  fSid: string;
  apiKey: string;
  serverToken: string;
  locale: string;
  gaiaId: string;
}

export interface NotebookSchemaOverrides {
  rpcids?: Record<string, string>;
  wizKeys?: Partial<WizKeyMap>;
  batchExecutePath?: string;
  queryPath?: string;
}

export interface NotebookSchema {
  buildLabel: string;
  syncedAt: string;
  source: "baseline" | "bundle-sync";
  rpcids: Record<string, string>;
  wizKeys?: WizKeyMap;
  batchExecutePath: string;
  queryPath: string;
}

export const BASELINE_WIZ_KEYS: WizKeyMap = {
  at: "SNlM0e",
  buildLabel: "cfb2h",
  fSid: "FdrFJe",
  apiKey: "d2zJAe",
  serverToken: "PI9WOb",
  locale: "TuX5cc",
  gaiaId: "S06Grb",
};

export const BASELINE_BATCH_EXECUTE_PATH = "/_/LabsTailwindUi/data/batchexecute";
export const BASELINE_QUERY_PATH =
  "/_/LabsTailwindUi/data/google.internal.labs.tailwind.orchestration.v1.LabsTailwindOrchestrationService/GenerateFreeFormStreamed";

/**
 * Verified baseline RPC IDs for NotebookLM (LabsTailwindUi).
 * SchemaRegistry caches build labels (`cfb2h`), syncs paths/WIZ keys from live
 * JS bundles when Google deploys updates, and supports `schema-overrides.json`.
 */
export const BASELINE_RPCIDS: Record<string, string> = {
  ListNotebooks: "wXbhsf",
  CreateNotebook: "CCqFvf",
  GetNotebook: "rLM1Ne",
  DeleteNotebook: "WWINqb",
  RenameNotebook: "s0tc2d",
  CopyNotebook: "te3DCe",
  SummarizeNotebook: "VfAZjd",
  SuggestPrompts: "otmP3b",
  GenerateReportSuggestions: "ciyUvf",
  GetArtifactCustomizationChoices: "sqTeoe",
  ListQuotaSummary: "EylDcb",
  BatchSearchNotebooks: "MNP1Q",

  AddSource: "izAoDd",
  AddTentativeSources: "o4cbdc",
  GetSource: "hizoJc",
  DeleteSource: "tGMBJ",
  SyncDriveSource: "FLmJqe",
  CheckSourceFreshness: "yR9Yof",
  UpdateSource: "b7Wfje",
  GetSourceGuide: "tr032e",

  Query: "Y0vGub",
  CancelGeneration: "XgrPMd",

  StartFastResearch: "Ljjv0c",
  StartDeepResearch: "QA9ei",
  PollResearch: "e3bVqc",
  ImportResearch: "LBwxtb",
  CancelDiscoverSourcesJob: "Zbrupe",

  StudioGenerate: "R7cb6c",
  StudioStatus: "gArtLc",
  StudioDelete: "V5N4be",
  GetInteractiveHtml: "v9rmvd",
  RenameArtifact: "rc3d8d",
  ExportArtifact: "Krh3pd",

  GenerateMindMap: "yyryJe",
  CreateNote: "CYK0Xb",
  UpdateNote: "cYAfTb",
  GetNotes: "cFji9",
  DeleteNote: "AH0mwd",

  GetLastConversationId: "hPTbtc",
  GetConversationTurns: "khqZz",
  DeleteChatHistory: "J7Gthc",

  ShareNotebook: "QDyure",
  GetShareStatus: "JFMDGd",
};

export const WIRE_ENUMS = {
  audioFormat: {
    deep_dive: 1,
    brief: 2,
    critique: 3,
    debate: 4,
  } as Record<string, number>,
  audioLength: {
    short: 1,
    default: 2,
    long: 3,
  } as Record<string, number>,
  videoStyle: {
    auto: 1,
    classic: 2,
    whiteboard: 3,
    heritage: 4,
    paper_craft: 5,
    watercolor: 6,
    anime: 7,
    retro_print: 8,
    kawaii: 9,
  } as Record<string, number>,
  infographicOrientation: {
    landscape: 1,
    portrait: 2,
    square: 3,
  } as Record<string, number>,
  quizQuantity: {
    fewer: 1,
    standard: 2,
    more: 3,
  } as Record<string, number>,
  quizDifficulty: {
    easy: 1,
    medium: 2,
    hard: 3,
  } as Record<string, number>,
  studioVariant: {
    FLASHCARDS: 1,
    QUIZ: 2,
    INTERACTIVE_MIND_MAP: 4,
  },
  exportFormat: {
    docs: 1,
    sheets: 2,
  } as Record<string, number>,
  chatGoal: {
    default: 1,
    custom: 2,
    learning_guide: 3,
  } as Record<string, number>,
  chatResponseLength: {
    default: 1,
    longer: 4,
    shorter: 5,
  } as Record<string, number>,
  shareAccess: {
    RESTRICTED: 0,
    ANYONE_WITH_LINK: 1,
  },
  sharePermission: {
    editor: 2,
    viewer: 3,
    remove: 4,
  } as Record<string, number>,
};

function isLikelyWizKey(k: string | undefined): k is string {
  return Boolean(k && /^[A-Za-z0-9_]{4,16}$/.test(k));
}

export function extractWizKeysFromBundle(jsText: string): Partial<WizKeyMap> {
  const out: Partial<WizKeyMap> = {};

  const cfgMatch = jsText.match(
    /\.configure\([a-zA-Z0-9_$.]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\)\),[a-zA-Z0-9_$.]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\)\)\)/,
  );
  if (
    cfgMatch &&
    isLikelyWizKey(cfgMatch[1]) &&
    isLikelyWizKey(cfgMatch[2]) &&
    cfgMatch[1] !== cfgMatch[2]
  ) {
    out.at = cfgMatch[1];
    out.gaiaId = cfgMatch[2];
  }

  const blMatch = jsText.match(
    /_\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\),""\);return function\(\)\{return [a-z]\}/,
  );
  if (blMatch && isLikelyWizKey(blMatch[1])) {
    out.buildLabel = blMatch[1];
  }

  const fSidMatch = jsText.match(
    /constructor\(\)\{var a=[a-zA-Z0-9_$.]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\)\);super\(\);this\.[a-zA-Z0-9_$]+=a\}[a-zA-Z0-9_$]+\(a\)\{this\.[a-zA-Z0-9_$]+&&a\.setParam\("f\.sid",/,
  );
  if (fSidMatch && isLikelyWizKey(fSidMatch[1])) {
    out.fSid = fSidMatch[1];
  }

  const localeMatch = jsText.match(
    /get languageCode\(\)\{return _\.[a-zA-Z0-9_$]+\(_\.[a-zA-Z0-9_$]+\("([A-Za-z0-9_]+)"\),"en"\)\}/,
  );
  if (localeMatch && isLikelyWizKey(localeMatch[1])) {
    out.locale = localeMatch[1];
  }

  return out;
}

export function extractQueryPathFromBundle(
  jsText: string,
  appPrefix = "/_/LabsTailwindUi",
): string | null {
  const fullMatch = jsText.match(
    /(\/_\/LabsTailwindUi\/data\/[^"'\s`]*LabsTailwindOrchestrationService\/GenerateFreeFormStreamed)/,
  );
  if (fullMatch) return fullMatch[1];

  const svcMatch = jsText.match(
    /"\/?(google\.internal\.labs\.tailwind\.orchestration\.[^"]+\/GenerateFreeFormStreamed)"/,
  );
  if (svcMatch) {
    return `${appPrefix.replace(/\/$/, "")}/data/${svcMatch[1]}`;
  }
  return null;
}

const BUNDLE_METHOD_TO_RPC_KEY: Record<string, string> = {
  ListRecentlyViewedProjects: "ListNotebooks",
  CreateProject: "CreateNotebook",
  GetProject: "GetNotebook",
  DeleteProjects: "DeleteNotebook",
  MutateProject: "RenameNotebook",
  CopyProject: "CopyNotebook",
  GenerateNotebookGuide: "SummarizeNotebook",
  GeneratePromptSuggestions: "SuggestPrompts",
  GenerateReportSuggestions: "GenerateReportSuggestions",
  GetArtifactCustomizationChoices: "GetArtifactCustomizationChoices",
  ListQuotaSummary: "ListQuotaSummary",
  BatchSearchNotebooks: "BatchSearchNotebooks",
  AddSources: "AddSource",
  LoadSource: "GetSource",
  DeleteSources: "DeleteSource",
  RefreshSource: "SyncDriveSource",
  CheckSourceFreshness: "CheckSourceFreshness",
  MutateSource: "UpdateSource",
  GenerateDocumentGuides: "GetSourceGuide",
  CancelGeneration: "CancelGeneration",
  DiscoverSourcesManifold: "StartFastResearch",
  DiscoverSourcesAsync: "StartDeepResearch",
  ListDiscoverSourcesJob: "PollResearch",
  FinishDiscoverSourcesRun: "ImportResearch",
  CancelDiscoverSourcesJob: "CancelDiscoverSourcesJob",
  CreateArtifact: "StudioGenerate",
  ListArtifacts: "StudioStatus",
  DeleteArtifact: "StudioDelete",
  GetArtifact: "GetInteractiveHtml",
  UpdateArtifact: "RenameArtifact",
  ExportToDrive: "ExportArtifact",
  ActOnSources: "GenerateMindMap",
  CreateNote: "CreateNote",
  MutateNote: "UpdateNote",
  GetNotes: "GetNotes",
  DeleteNotes: "DeleteNote",
  ListChatSessions: "GetLastConversationId",
  ListChatTurns: "GetConversationTurns",
  DeleteChatTurns: "DeleteChatHistory",
  ShareProject: "ShareNotebook",
  GetProjectDetails: "GetShareStatus",
};

export function extractRpcIdsFromBundle(jsText: string): Record<string, string> {
  const out: Record<string, string> = {};
  const anchorRegex =
    /\/(?:LabsTailwind(?:Orchestration|Sharing)|Discovery)Service\.([A-Za-z0-9_]+)/g;
  for (const match of jsText.matchAll(anchorRegex)) {
    const method = match[1];
    if (!method) continue;
    const idx = match.index ?? -1;
    if (idx === -1) continue;
    const windowStart = Math.max(0, idx - 180);
    const before = jsText.slice(windowStart, idx);
    const objStart = before.lastIndexOf("{");
    if (objStart === -1) continue;
    const snippet = jsText.slice(
      windowStart + objStart,
      Math.min(jsText.length, idx + 80),
    );
    const rpcMatch = snippet.match(
      /[a-zA-Z0-9_$]+:"([A-Za-z0-9_]{5,8})",[a-zA-Z0-9_$]+:/,
    );
    if (rpcMatch?.[1]) {
      const mappedKey = BUNDLE_METHOD_TO_RPC_KEY[method] ?? method;
      out[mappedKey] = rpcMatch[1];
    }
  }
  return out;
}

export function orderBundleUrls(bundleUrls: string[]): string[] {
  // Prioritize `m=_b`, which contains LabsTailwindOrchestrationService RPC descriptors.
  // Match `m=_b` as a standalone segment so `exm=_b` / `excm=_b` on secondary bundles do not score 0.
  const isMainBundle = (u: string) => /(?:^|[/?,&])m=_b(?:$|[/?&])/.test(u);
  return [...bundleUrls].sort((a, b) => {
    const aScore = isMainBundle(a) ? 0 : a.includes("LabsTailwindUi") ? 1 : 2;
    const bScore = isMainBundle(b) ? 0 : b.includes("LabsTailwindUi") ? 1 : 2;
    return aScore - bScore;
  });
}

export function readSchemaOverrides(
  overridesPath = getSchemaOverridesPath(),
): NotebookSchemaOverrides | null {
  try {
    if (!fs.existsSync(overridesPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(overridesPath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as NotebookSchemaOverrides;
  } catch {
    return null;
  }
}

function readCachedSchema(cachePath = getSchemaCachePath()): NotebookSchema | null {
  try {
    if (!fs.existsSync(cachePath)) return null;
    const parsed = JSON.parse(
      fs.readFileSync(cachePath, "utf8"),
    ) as NotebookSchema;
    if (parsed && parsed.buildLabel && parsed.rpcids) return parsed;
    return null;
  } catch {
    return null;
  }
}

function writeCachedSchema(
  schema: NotebookSchema,
  cachePath = getSchemaCachePath(),
): void {
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  const tmp = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(schema, null, 2), "utf8");
  fs.renameSync(tmp, cachePath);
}

export class SchemaRegistry {
  private current: NotebookSchema;

  constructor(
    private readonly cachePath = getSchemaCachePath(),
    private readonly overridesPath = getSchemaOverridesPath(),
  ) {
    this.current = readCachedSchema(cachePath) ?? {
      buildLabel: "",
      syncedAt: new Date(0).toISOString(),
      source: "baseline",
      rpcids: { ...BASELINE_RPCIDS },
      wizKeys: { ...BASELINE_WIZ_KEYS },
      batchExecutePath: BASELINE_BATCH_EXECUTE_PATH,
      queryPath: BASELINE_QUERY_PATH,
    };
  }

  private getOverrides(): NotebookSchemaOverrides | null {
    return readSchemaOverrides(this.overridesPath);
  }

  getSchema(): NotebookSchema {
    return this.current;
  }

  getWizKeys(): WizKeyMap {
    const ov = this.getOverrides()?.wizKeys;
    return {
      ...BASELINE_WIZ_KEYS,
      ...this.current.wizKeys,
      ...ov,
    };
  }

  getBatchExecutePath(): string {
    return (
      this.getOverrides()?.batchExecutePath ||
      this.current.batchExecutePath ||
      BASELINE_BATCH_EXECUTE_PATH
    );
  }

  getQueryPath(): string {
    return (
      this.getOverrides()?.queryPath ||
      this.current.queryPath ||
      BASELINE_QUERY_PATH
    );
  }

  getRpcId(methodName: keyof typeof BASELINE_RPCIDS | string): string {
    const ov = this.getOverrides()?.rpcids;
    const id =
      ov?.[methodName] ??
      this.current.rpcids[methodName] ??
      BASELINE_RPCIDS[methodName];
    if (!id) {
      throw new Error(
        `Unknown RPC method "${methodName}". Run \`notebook-assistant sync-schema\` to update RPC IDs.`,
      );
    }
    return id;
  }

  async syncForBootstrap(
    http: BrowserHttpClient,
    wiz: WizBootstrapData,
    options: { force?: boolean } = {},
  ): Promise<NotebookSchema> {
    if (
      !options.force &&
      this.current.source === "bundle-sync" &&
      this.current.buildLabel === wiz.buildLabel &&
      this.current.wizKeys?.at
    ) {
      return this.current;
    }

    const mergedRpcIds: Record<string, string> = { ...BASELINE_RPCIDS };
    const mergedWizKeys: WizKeyMap = { ...BASELINE_WIZ_KEYS };
    const appPrefix =
      typeof wiz.raw.Im6cmf === "string" && wiz.raw.Im6cmf.startsWith("/_/")
        ? wiz.raw.Im6cmf
        : "/_/LabsTailwindUi";
    const batchExecutePath = `${appPrefix.replace(/\/$/, "")}/data/batchexecute`;
    let queryPath = `${appPrefix.replace(/\/$/, "")}/data/google.internal.labs.tailwind.orchestration.v1.LabsTailwindOrchestrationService/GenerateFreeFormStreamed`;
    let foundBundleData = false;

    for (const url of orderBundleUrls(wiz.bundleUrls).slice(0, 2)) {
      try {
        const res = await http.request(url, {
          method: "GET",
          headers: { accept: "*/*" },
          timeoutMs: 30_000,
        });
        if (!res.ok) continue;
        const js = await res.text();
        const extractedWiz = extractWizKeysFromBundle(js);
        if (Object.keys(extractedWiz).length > 0) {
          Object.assign(mergedWizKeys, extractedWiz);
          foundBundleData = true;
        }
        const extractedQp = extractQueryPathFromBundle(js, appPrefix);
        if (extractedQp) {
          queryPath = extractedQp;
          foundBundleData = true;
        }
        const extractedRpc = extractRpcIdsFromBundle(js);
        if (Object.keys(extractedRpc).length > 0) {
          Object.assign(mergedRpcIds, extractedRpc);
          foundBundleData = true;
        }
      } catch {
        // continue to next bundle url
      }
    }

    this.current = {
      buildLabel: wiz.buildLabel,
      syncedAt: new Date().toISOString(),
      source: foundBundleData ? "bundle-sync" : "baseline",
      rpcids: mergedRpcIds,
      wizKeys: mergedWizKeys,
      batchExecutePath,
      queryPath,
    };
    writeCachedSchema(this.current, this.cachePath);
    return this.current;
  }
}
