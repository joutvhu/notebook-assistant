import fs from "node:fs";
import path from "node:path";
import {
  BrowserLoginOptions,
  loginWithBrowser,
  refreshCookiesWithBrowserProfile,
} from "./auth/cdp-browser.js";
import {
  CookieStore,
  parseCookieImport,
  StoredCookie,
} from "./auth/cookie-store.js";
import {
  rotateGoogleCookies,
  RotateResult,
  shouldProactivelyRotate,
} from "./auth/rotate.js";
import {
  BrowserProfileMeta,
  getBrowserProfileDir,
  getCookiesPath,
  getDataDir,
  getDefaultBrowserProfile,
  getDownloadsDir,
  getNotebooksStorePath,
} from "./config/paths.js";
import {
  ArtifactDownloadResult,
  downloadNotebookMediaUrl,
  inferExtensionFromMime,
  writeTextArtifactFile,
} from "./media/media-download.js";
import { ProtocolDriftError } from "./protocol/batchexecute.js";
import {
  addDriveSourceRpc,
  addLocalFileSourceRpc,
  addLocalFileSourcesRpc,
  addTextSourceRpc,
  addUrlSourceRpc,
  addUrlSourcesRpc,
  cancelChatGenerationRpc,
  cancelResearchRpc,
  checkSourceFreshnessRpc,
  configureChatRpc,
  copyNotebookRpc,
  createNoteRpc,
  createNotebookRpc,
  createStudioArtifactRpc,
  deleteChatHistoryRpc,
  deleteNoteOrMindMapRpc,
  deleteNotebookRpc,
  deleteSourceRpc,
  deleteStudioArtifactRpc,
  exportArtifactRpc,
  generateMindMapRpc,
  generateReportSuggestionsRpc,
  getArtifactContentRpc,
  getArtifactCustomizationChoicesRpc,
  getChatHistoryRpc,
  getLastConversationIdRpc,
  getNotebookRpc,
  getQuotaSummaryRpc,
  getShareStatusRpc,
  getSourceContentRpc,
  getSourceGuideRpc,
  importResearchSourcesRpc,
  listNotebooksRpc,
  listNotesRpc,
  NotebookDetail,
  NotebookSearchResult,
  NotebookSearchResultItem,
  NotebookSourceSummary,
  NotebookSummary,
  NoteRecord,
  pollResearchRpc,
  pollStudioStatusRpc,
  queryNotebookRpc,
  QueryResult,
  QuotaSummary,
  renameArtifactRpc,
  renameNotebookRpc,
  renameSourceRpc,
  ResearchDiscoveredSource,
  ResearchPollResult,
  saveMindMapRpc,
  searchNotebooksRpc,
  setNotebookPublicRpc,
  setNotebookUserPermissionRpc,
  startResearchRpc,
  StudioArtifactInfo,
  suggestPromptsRpc,
  summarizeNotebookRpc,
  syncDriveSourceRpc,
  updateNoteRpc,
} from "./protocol/notebook-rpc.js";
import { NotebookSchema, SchemaRegistry } from "./protocol/schema-sync.js";
import {
  AuthRequiredError,
  fetchWizBootstrap,
  WizBootstrapData,
} from "./protocol/wiz-bootstrap.js";
import { LocalNotebookStore } from "./sessions/local-store.js";
import { BrowserHttpClient } from "./transport/http-client.js";

const CACHE_TTL_MS = 15 * 60 * 1000;

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((r) => setTimeout(r, ms));
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error("Aborted"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error("Aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export interface ProgressEvent {
  stage: string;
  message: string;
  elapsedMs: number;
}

export interface NotebookAssistantStatus {
  dataDir: string;
  browserProfile: BrowserProfileMeta;
  cookies: ReturnType<CookieStore["summarize"]>;
  authenticated: boolean;
  accountIndex: number;
  buildLabel?: string;
  locale?: string;
  schema?: NotebookSchema;
  quota?: QuotaSummary;
  rotation?: RotateResult;
  error?: string;
}

export class NotebookAssistantClient {
  readonly cookieStore: CookieStore;
  readonly http: BrowserHttpClient;
  readonly schemaRegistry: SchemaRegistry;
  readonly localNotebooks: LocalNotebookStore;

  private wizCache: WizBootstrapData | null = null;
  private wizCachedAt = 0;
  private proactiveRotatePromise: Promise<void> | null = null;
  private browserRefreshPromise: Promise<boolean> | null = null;

  constructor(private readonly accountIndex = 0) {
    this.cookieStore = new CookieStore();
    this.http = new BrowserHttpClient(this.cookieStore);
    this.schemaRegistry = new SchemaRegistry();
    this.localNotebooks = new LocalNotebookStore(
      getNotebooksStorePath(accountIndex),
      accountIndex > 0 ? `notebooks-store-u${accountIndex}` : "notebooks-store",
    );
  }

  resolveNotebookId(notebookOrAlias: string): string {
    return this.localNotebooks.resolveNotebookId(notebookOrAlias);
  }

  private invalidateCaches(): void {
    this.wizCache = null;
    this.wizCachedAt = 0;
  }

  private async proactiveRotateOnce(): Promise<void> {
    if (this.proactiveRotatePromise) return this.proactiveRotatePromise;
    this.proactiveRotatePromise = rotateGoogleCookies(
      this.cookieStore,
      this.http,
      { ifDueOnly: true },
    )
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        this.proactiveRotatePromise = null;
      });
    return this.proactiveRotatePromise;
  }

  private async tryBrowserProfileRefresh(
    mtimeBefore: number,
  ): Promise<boolean> {
    if (this.browserRefreshPromise) return this.browserRefreshPromise;
    this.browserRefreshPromise = (async () => {
      this.cookieStore.reload();
      if (this.cookieStore.getFileMtimeMs() > mtimeBefore) {
        return true;
      }
      const cookies = await refreshCookiesWithBrowserProfile({
        accountIndex: this.accountIndex,
      });
      if (!cookies || cookies.length === 0) return false;
      await this.cookieStore.upsertManyLocked(cookies);
      this.invalidateCaches();
      return true;
    })().finally(() => {
      this.browserRefreshPromise = null;
    });
    return this.browserRefreshPromise;
  }

  private async ensureBootstrap(force = false): Promise<WizBootstrapData> {
    if (!force && shouldProactivelyRotate(this.cookieStore)) {
      await this.proactiveRotateOnce();
    }
    if (
      this.wizCache &&
      !force &&
      Date.now() - this.wizCachedAt < CACHE_TTL_MS
    ) {
      return this.wizCache;
    }
    const summary = this.cookieStore.summarize();
    if ((!summary.hasPsid && !summary.hasSid) || !summary.hasSapisid) {
      throw new AuthRequiredError(
        `Missing Google session cookies (${summary.missingRecommended.join(", ")}). Run \`notebook-assistant auth login\` or \`auth import\`.`,
      );
    }
    const wiz = await fetchWizBootstrap(this.http, this.accountIndex, {
      wizKeys: this.schemaRegistry.getWizKeys(),
      syncedBuildLabel: this.schemaRegistry.getSchema().buildLabel,
    });
    this.wizCache = wiz;
    this.wizCachedAt = Date.now();
    await this.schemaRegistry.syncForBootstrap(this.http, wiz);
    return wiz;
  }

  private async withAutoRecovery<T>(
    fn: (wiz: WizBootstrapData) => Promise<T>,
    options: { idempotent?: boolean } = {},
  ): Promise<T> {
    const idempotent = options.idempotent ?? true;
    try {
      const wiz = await this.ensureBootstrap();
      return await fn(wiz);
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        const summary = this.cookieStore.summarize();
        if ((!summary.hasPsid && !summary.hasSid) || !summary.hasSapisid) {
          throw err;
        }

        // Tier 1: pure-HTTP RotateCookies
        let wizAfterRotate: WizBootstrapData | null = null;
        try {
          await rotateGoogleCookies(this.cookieStore, this.http);
          wizAfterRotate = await this.ensureBootstrap(true);
        } catch (rotateErr) {
          if (!(rotateErr instanceof AuthRequiredError)) {
            const retryMsg =
              rotateErr instanceof Error ? rotateErr.message : String(rotateErr);
            throw new AuthRequiredError(
              `${err.message} (auto-recovery failed: ${retryMsg})`,
            );
          }
        }

        if (wizAfterRotate) {
          try {
            return await fn(wizAfterRotate);
          } catch (fnErr) {
            if (!(fnErr instanceof AuthRequiredError)) throw fnErr;
          }
        }

        // Tier 2: silent headless browser-profile refresh
        const mtimeAfterRotate = this.cookieStore.getFileMtimeMs();
        try {
          const refreshed =
            await this.tryBrowserProfileRefresh(mtimeAfterRotate);
          if (refreshed) {
            const wiz = await this.ensureBootstrap(true);
            return await fn(wiz);
          }
        } catch (browserErr) {
          if (browserErr instanceof AuthRequiredError) throw browserErr;
          const retryMsg =
            browserErr instanceof Error
              ? browserErr.message
              : String(browserErr);
          throw new AuthRequiredError(
            `${err.message} (browser-profile refresh failed: ${retryMsg})`,
          );
        }

        throw err;
      }

      if (err instanceof ProtocolDriftError) {
        this.invalidateCaches();
        const wiz = await this.ensureBootstrap(true);
        await this.schemaRegistry.syncForBootstrap(this.http, wiz, {
          force: true,
        });
        if (idempotent) {
          return await fn(wiz);
        }
      }

      throw err;
    }
  }

  async login(
    options: BrowserLoginOptions = {},
  ): Promise<ReturnType<CookieStore["summarize"]>> {
    const cookies = await loginWithBrowser({
      accountIndex: options.accountIndex ?? this.accountIndex,
      browser: options.browser,
      timeoutMs: options.timeoutMs,
      onStatus: options.onStatus,
    });
    this.cookieStore.replaceAll(cookies);
    this.invalidateCaches();
    return this.cookieStore.summarize();
  }

  importCookies(rawInput: string): ReturnType<CookieStore["summarize"]> {
    const parsed: StoredCookie[] = parseCookieImport(rawInput);
    if (parsed.length === 0) {
      throw new Error("No valid cookies found in input.");
    }
    this.cookieStore.upsertMany(parsed);
    this.cookieStore.save();
    this.invalidateCaches();
    return this.cookieStore.summarize();
  }

  logout(
    options: {
      keepProfile?: boolean;
      notebooks?: boolean;
      all?: boolean;
    } = {},
  ): {
    clearedCookies: boolean;
    clearedBrowserProfile: boolean;
    clearedNotebooksStore: boolean;
  } {
    const clearedCookies = fs.existsSync(getCookiesPath());
    this.cookieStore.clear();
    this.invalidateCaches();

    let clearedBrowserProfile = false;
    if (options.all || !options.keepProfile) {
      const profileDir = getBrowserProfileDir();
      if (fs.existsSync(profileDir)) {
        fs.rmSync(profileDir, { recursive: true, force: true });
        clearedBrowserProfile = true;
      }
    }

    let clearedNotebooksStore = false;
    if (options.all || options.notebooks) {
      const storePath = getNotebooksStorePath(this.accountIndex);
      if (fs.existsSync(storePath)) {
        fs.unlinkSync(storePath);
        clearedNotebooksStore = true;
      }
    }

    return {
      clearedCookies,
      clearedBrowserProfile,
      clearedNotebooksStore,
    };
  }

  async rotateCookies(): Promise<RotateResult> {
    const res = await rotateGoogleCookies(this.cookieStore, this.http);
    this.invalidateCaches();
    return res;
  }

  async syncSchema(force = true): Promise<NotebookSchema> {
    const wiz = await this.ensureBootstrap(true);
    return this.schemaRegistry.syncForBootstrap(this.http, wiz, { force });
  }

  async status(
    options: { testRotate?: boolean; includeQuota?: boolean } = {},
  ): Promise<NotebookAssistantStatus> {
    const browserProfile = getDefaultBrowserProfile();
    const cookies = this.cookieStore.summarize();
    const base: NotebookAssistantStatus = {
      dataDir: getDataDir(),
      browserProfile,
      cookies,
      authenticated: false,
      accountIndex: this.accountIndex,
    };

    if ((!cookies.hasPsid && !cookies.hasSid) || !cookies.hasSapisid) {
      base.error = `Missing required cookies: ${cookies.missingRecommended.join(", ")}`;
      return base;
    }

    try {
      let rotation: RotateResult | undefined;
      let wiz: WizBootstrapData;
      if (options.testRotate) {
        rotation = await this.rotateCookies();
        wiz = await this.ensureBootstrap(true);
      } else {
        this.invalidateCaches();
        wiz = await this.withAutoRecovery(async (w) => w);
      }
      let quota: QuotaSummary | undefined;
      if (options.includeQuota) {
        try {
          quota = await this.getQuota();
        } catch (err) {
          if (err instanceof AuthRequiredError) throw err;
        }
      }
      return {
        ...base,
        cookies: this.cookieStore.summarize(),
        authenticated: true,
        buildLabel: wiz.buildLabel,
        locale: wiz.locale,
        schema: this.schemaRegistry.getSchema(),
        ...(quota ? { quota } : {}),
        rotation,
      };
    } catch (err) {
      base.cookies = this.cookieStore.summarize();
      base.error = err instanceof Error ? err.message : String(err);
      return base;
    }
  }

  async getQuota(): Promise<QuotaSummary> {
    return this.withAutoRecovery((w) =>
      getQuotaSummaryRpc(this.http, w, this.schemaRegistry),
    );
  }

  // --- Notebooks ---

  async listNotebooks(): Promise<
    Array<NotebookSummary & { alias?: string }>
  > {
    const remote = await this.withAutoRecovery((w) =>
      listNotebooksRpc(this.http, w, this.schemaRegistry),
    );
    const locals = this.localNotebooks.list();
    const aliasMap = new Map(
      locals
        .filter((l) => l.alias)
        .map((l) => [l.notebookId, l.alias as string]),
    );
    return remote.map((nb) => ({
      ...nb,
      ...(aliasMap.has(nb.id) ? { alias: aliasMap.get(nb.id) } : {}),
    }));
  }

  async searchNotebooks(
    query: string,
    options: {
      scopes?: number[];
      pageSize?: number;
      sessionId?: string;
    } = {},
  ): Promise<NotebookSearchResult> {
    let remote: NotebookSearchResult | null = null;
    try {
      remote = await this.withAutoRecovery((w) =>
        searchNotebooksRpc(this.http, w, this.schemaRegistry, query, options),
      );
    } catch (err) {
      if (err instanceof AuthRequiredError) throw err;
    }

    if (remote && remote.results.length > 0) {
      const locals = this.localNotebooks.list();
      const aliasMap = new Map(
        locals
          .filter((l) => l.alias)
          .map((l) => [l.notebookId, l.alias as string]),
      );
      const enriched = remote.results.map((item) => ({
        ...item,
        ...(aliasMap.has(item.notebookId)
          ? { alias: aliasMap.get(item.notebookId) }
          : {}),
      }));
      return { ...remote, results: enriched };
    }

    const notebooks = await this.listNotebooks();
    const q = query.trim().toLowerCase();
    const results: NotebookSearchResultItem[] = [];
    for (const nb of notebooks) {
      const titleMatch = !q || nb.title.toLowerCase().includes(q);
      const aliasMatch = Boolean(q && nb.alias?.toLowerCase().includes(q));
      const matchedSource = q
        ? nb.sources.find((s) => s.title.toLowerCase().includes(q))
        : undefined;
      if (titleMatch || aliasMatch || matchedSource) {
        results.push({
          notebookId: nb.id,
          title: nb.title,
          ...(nb.alias ? { alias: nb.alias } : {}),
          ...(matchedSource
            ? { sourceId: matchedSource.id, sourceTitle: matchedSource.title }
            : {}),
          matchType: aliasMatch
            ? "alias"
            : titleMatch
              ? "title"
              : "source",
        });
      }
    }
    return {
      query,
      source: "local_fallback",
      results,
      totalCount: results.length,
    };
  }

  async getNotebook(notebookOrAlias: string): Promise<NotebookDetail & { alias?: string }> {
    const id = this.resolveNotebookId(notebookOrAlias);
    const detail = await this.withAutoRecovery((w) =>
      getNotebookRpc(this.http, w, this.schemaRegistry, id),
    );
    const local = this.localNotebooks.get(id);
    return {
      ...detail,
      ...(local?.alias ? { alias: local.alias } : {}),
    };
  }

  async createNotebook(
    title: string,
    alias?: string,
  ): Promise<{ notebookId: string; title: string; alias?: string }> {
    const notebookId = await this.withAutoRecovery(
      (w) => createNotebookRpc(this.http, w, this.schemaRegistry, title),
      { idempotent: false },
    );
    const rec = await this.localNotebooks.upsert({
      notebookId,
      title,
      alias,
    });
    return {
      notebookId,
      title,
      ...(rec.alias ? { alias: rec.alias } : {}),
    };
  }

  async renameNotebook(notebookOrAlias: string, newTitle: string): Promise<void> {
    const id = this.resolveNotebookId(notebookOrAlias);
    await this.withAutoRecovery((w) =>
      renameNotebookRpc(this.http, w, this.schemaRegistry, id, newTitle),
    );
    await this.localNotebooks.upsert({ notebookId: id, title: newTitle });
  }

  async copyNotebook(
    notebookOrAlias: string,
    newTitle?: string,
    alias?: string,
  ): Promise<{
    notebookId: string;
    title: string;
    sourceNotebookId: string;
    alias?: string;
  }> {
    const id = this.resolveNotebookId(notebookOrAlias);
    const copied = await this.withAutoRecovery(
      (w) => copyNotebookRpc(this.http, w, this.schemaRegistry, id, newTitle),
      { idempotent: false },
    );
    const rec = await this.localNotebooks.upsert({
      notebookId: copied.notebookId,
      title: copied.title,
      alias,
    });
    return {
      notebookId: copied.notebookId,
      title: copied.title,
      sourceNotebookId: id,
      ...(rec.alias ? { alias: rec.alias } : {}),
    };
  }

  async setNotebookAlias(
    notebookOrAlias: string,
    alias: string,
  ): Promise<{ notebookId: string; alias: string }> {
    const id = this.resolveNotebookId(notebookOrAlias);
    const rec = await this.localNotebooks.upsert({ notebookId: id, alias });
    return { notebookId: rec.notebookId, alias: rec.alias ?? alias };
  }

  async deleteNotebook(notebookOrAlias: string): Promise<void> {
    const id = this.resolveNotebookId(notebookOrAlias);
    await this.withAutoRecovery((w) =>
      deleteNotebookRpc(this.http, w, this.schemaRegistry, id),
    );
    await this.localNotebooks.remove(id);
  }

  async summarizeNotebook(notebookOrAlias: string) {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery((w) =>
      summarizeNotebookRpc(this.http, w, this.schemaRegistry, id),
    );
  }

  async suggestPrompts(
    notebookOrAlias: string,
    options: {
      sourceIds?: string[];
      surface?: "chat" | "quiz" | "flashcards";
      query?: string;
    } = {},
  ) {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery((w) =>
      suggestPromptsRpc(
        this.http,
        w,
        this.schemaRegistry,
        id,
        options.sourceIds,
        options.surface,
        options.query,
      ),
    );
  }

  async generateReportSuggestions(
    notebookOrAlias: string,
    sourceIds?: string[],
  ) {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery((w) =>
      generateReportSuggestionsRpc(
        this.http,
        w,
        this.schemaRegistry,
        id,
        sourceIds,
      ),
    );
  }

  async getArtifactCustomizationChoices(artifactType: string | number) {
    return this.withAutoRecovery((w) =>
      getArtifactCustomizationChoicesRpc(
        this.http,
        w,
        this.schemaRegistry,
        artifactType,
      ),
    );
  }

  // --- Sources ---

  async addUrlSource(
    notebookOrAlias: string,
    url: string,
  ): Promise<{ notebookId: string; sourceId: string }> {
    const id = this.resolveNotebookId(notebookOrAlias);
    const sourceId = await this.withAutoRecovery(
      (w) => addUrlSourceRpc(this.http, w, this.schemaRegistry, id, url),
      { idempotent: false },
    );
    return { notebookId: id, sourceId };
  }

  async addUrlSources(
    notebookOrAlias: string,
    urls: string[],
  ): Promise<{ notebookId: string; sources: NotebookSourceSummary[] }> {
    const id = this.resolveNotebookId(notebookOrAlias);
    const sources = await this.withAutoRecovery(
      (w) => addUrlSourcesRpc(this.http, w, this.schemaRegistry, id, urls),
      { idempotent: false },
    );
    return { notebookId: id, sources };
  }

  async addTextSource(
    notebookOrAlias: string,
    title: string,
    content: string,
  ): Promise<{ notebookId: string; sourceId: string }> {
    const id = this.resolveNotebookId(notebookOrAlias);
    const sourceId = await this.withAutoRecovery(
      (w) =>
        addTextSourceRpc(this.http, w, this.schemaRegistry, id, title, content),
      { idempotent: false },
    );
    return { notebookId: id, sourceId };
  }

  async addLocalFileSource(
    notebookOrAlias: string,
    filePath: string,
  ): Promise<{ notebookId: string; sourceId: string }> {
    const id = this.resolveNotebookId(notebookOrAlias);
    const sourceId = await this.withAutoRecovery(
      (w) =>
        addLocalFileSourceRpc(this.http, w, this.schemaRegistry, id, filePath),
      { idempotent: false },
    );
    return { notebookId: id, sourceId };
  }

  async addLocalFileSources(
    notebookOrAlias: string,
    filePaths: string[],
  ): Promise<{ notebookId: string; sources: NotebookSourceSummary[] }> {
    const id = this.resolveNotebookId(notebookOrAlias);
    const sources = await this.withAutoRecovery(
      (w) =>
        addLocalFileSourcesRpc(this.http, w, this.schemaRegistry, id, filePaths),
      { idempotent: false },
    );
    return { notebookId: id, sources };
  }

  async addDriveSource(
    notebookOrAlias: string,
    documentId: string,
    title?: string,
    docType?: "doc" | "slides" | "sheets" | "pdf",
  ): Promise<{ notebookId: string; sourceId: string }> {
    const id = this.resolveNotebookId(notebookOrAlias);
    const sourceId = await this.withAutoRecovery(
      (w) =>
        addDriveSourceRpc(
          this.http,
          w,
          this.schemaRegistry,
          id,
          documentId,
          title,
          docType,
        ),
      { idempotent: false },
    );
    return { notebookId: id, sourceId };
  }

  async renameSource(sourceId: string, newTitle: string): Promise<void> {
    await this.withAutoRecovery((w) =>
      renameSourceRpc(this.http, w, this.schemaRegistry, sourceId, newTitle),
    );
  }

  async deleteSource(sourceId: string): Promise<void> {
    await this.withAutoRecovery((w) =>
      deleteSourceRpc(this.http, w, this.schemaRegistry, sourceId),
    );
  }

  async getSourceGuide(sourceId: string) {
    return this.withAutoRecovery((w) =>
      getSourceGuideRpc(this.http, w, this.schemaRegistry, sourceId),
    );
  }

  async getSourceContent(sourceId: string, notebookOrAlias?: string) {
    const notebookId = notebookOrAlias
      ? this.resolveNotebookId(notebookOrAlias)
      : undefined;
    return this.withAutoRecovery((w) =>
      getSourceContentRpc(
        this.http,
        w,
        this.schemaRegistry,
        sourceId,
        notebookId,
      ),
    );
  }

  async checkSourceFreshness(sourceId: string) {
    return this.withAutoRecovery((w) =>
      checkSourceFreshnessRpc(this.http, w, this.schemaRegistry, sourceId),
    );
  }

  async syncDriveSource(sourceId: string) {
    return this.withAutoRecovery((w) =>
      syncDriveSourceRpc(this.http, w, this.schemaRegistry, sourceId),
    );
  }

  // --- Query & Chat ---

  async query(
    notebookOrAlias: string,
    queryText: string,
    options: {
      sourceIds?: string[];
      noteIds?: string[];
      conversationId?: string;
      continueLast?: boolean;
      includeThinking?: boolean;
      timeoutMs?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<QueryResult> {
    const id = this.resolveNotebookId(notebookOrAlias);
    let cid = options.conversationId;
    if (!cid) {
      const local = options.continueLast
        ? this.localNotebooks.get(id)
        : undefined;
      cid =
        local?.lastConversationId ??
        (await this.withAutoRecovery((w) =>
          getLastConversationIdRpc(this.http, w, this.schemaRegistry, id),
        )) ??
        undefined;
    }

    const res = await this.withAutoRecovery(
      (w) =>
        queryNotebookRpc(this.http, w, this.schemaRegistry, id, queryText, {
          sourceIds: options.sourceIds,
          noteIds: options.noteIds,
          conversationId: cid,
          includeThinking: options.includeThinking,
          timeoutMs: options.timeoutMs,
          signal: options.signal,
        }),
      { idempotent: false },
    );

    await this.localNotebooks.upsert({
      notebookId: id,
      lastConversationId: res.conversationId,
      incrementQuery: true,
    });
    return res;
  }

  async configureChat(
    notebookOrAlias: string,
    options: {
      goal?: "default" | "learning_guide" | "custom";
      customPrompt?: string;
      responseLength?: "default" | "longer" | "shorter";
    },
  ): Promise<void> {
    const id = this.resolveNotebookId(notebookOrAlias);
    await this.withAutoRecovery((w) =>
      configureChatRpc(this.http, w, this.schemaRegistry, id, options),
    );
  }

  async getChatHistory(notebookOrAlias: string, limit = 50) {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery((w) =>
      getChatHistoryRpc(this.http, w, this.schemaRegistry, id, limit),
    );
  }

  async deleteChatHistory(notebookOrAlias: string) {
    const id = this.resolveNotebookId(notebookOrAlias);
    const res = await this.withAutoRecovery((w) =>
      deleteChatHistoryRpc(this.http, w, this.schemaRegistry, id),
    );
    await this.localNotebooks.upsert({
      notebookId: id,
      lastConversationId: null,
    });
    return res;
  }

  async cancelChatGeneration(
    generationId: string,
    notebookOrAlias?: string,
  ): Promise<{ cancelled: boolean; generationId: string }> {
    const id = notebookOrAlias
      ? this.resolveNotebookId(notebookOrAlias)
      : undefined;
    return this.withAutoRecovery(
      (w) =>
        cancelChatGenerationRpc(
          this.http,
          w,
          this.schemaRegistry,
          generationId,
          id,
        ),
      { idempotent: false },
    );
  }

  // --- Research ---

  async startResearch(
    notebookOrAlias: string,
    query: string,
    options: {
      source?: "web" | "drive";
      mode?: "fast" | "deep";
      wait?: boolean;
      autoImport?: boolean;
      includeSummary?: boolean;
      timeoutMs?: number;
      signal?: AbortSignal;
      onProgress?: (ev: ProgressEvent) => void;
    } = {},
  ) {
    const id = this.resolveNotebookId(notebookOrAlias);
    const startedAt = Date.now();
    const mode = options.mode ?? "fast";
    const source = options.source ?? "web";

    const started = await this.withAutoRecovery(
      (w) =>
        startResearchRpc(this.http, w, this.schemaRegistry, id, query, source, mode),
      { idempotent: false },
    );

    if (!options.wait) {
      return started;
    }

    const timeoutMs =
      options.timeoutMs ?? (mode === "deep" ? 420_000 : 120_000);
    const deadline = startedAt + timeoutMs;

    while (Date.now() < deadline) {
      options.onProgress?.({
        stage: "polling",
        message: `Polling ${mode} research for notebook ${id}...`,
        elapsedMs: Date.now() - startedAt,
      });
      await sleepWithAbort(3_000, options.signal);

      const polled = await this.pollResearch(id);
      if (polled.status === "completed") {
        if (options.autoImport && polled.taskId && polled.sources.length > 0) {
          const imported = await this.importResearchSources(
            id,
            polled.taskId,
            polled.sources,
            {
              includeSummary: options.includeSummary,
              summaryText: polled.summary,
            },
          );
          return { ...polled, imported };
        }
        return polled;
      }
    }

    return {
      ...started,
      status: "in_progress",
      message: "Research is still running; call poll later.",
    };
  }

  async pollResearch(notebookOrAlias: string): Promise<ResearchPollResult> {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery((w) =>
      pollResearchRpc(this.http, w, this.schemaRegistry, id),
    );
  }

  async cancelResearch(
    notebookOrAlias: string,
    taskId?: string,
  ): Promise<{
    cancelled: boolean;
    notebookId: string;
    taskId: string | null;
    message?: string;
  }> {
    const id = this.resolveNotebookId(notebookOrAlias);
    let resolvedTaskId = taskId;
    if (!resolvedTaskId) {
      const polled = await this.pollResearch(id);
      if (!polled.taskId || polled.status === "no_research") {
        return {
          cancelled: false,
          notebookId: id,
          taskId: null,
          message: polled.message ?? "No active research found",
        };
      }
      if (polled.status === "completed") {
        return {
          cancelled: false,
          notebookId: id,
          taskId: polled.taskId,
          message: "Research job is already completed.",
        };
      }
      resolvedTaskId = polled.taskId;
    }

    await this.withAutoRecovery(
      (w) =>
        cancelResearchRpc(
          this.http,
          w,
          this.schemaRegistry,
          resolvedTaskId!,
          id,
        ),
      { idempotent: false },
    );
    return {
      cancelled: true,
      notebookId: id,
      taskId: resolvedTaskId,
    };
  }

  async importResearchSources(
    notebookOrAlias: string,
    taskId: string,
    sources: ResearchDiscoveredSource[],
    options: { includeSummary?: boolean; summaryText?: string } = {},
  ): Promise<NotebookSourceSummary[]> {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery(
      (w) =>
        importResearchSourcesRpc(
          this.http,
          w,
          this.schemaRegistry,
          id,
          taskId,
          sources,
          options,
        ),
      { idempotent: false },
    );
  }

  // --- Studio & Mind Maps ---

  async createStudioArtifact(input: {
    notebook: string;
    type:
      | "audio"
      | "video"
      | "report"
      | "flashcards"
      | "quiz"
      | "infographic"
      | "slide_deck"
      | "data_table"
      | "mind_map";
    sourceIds?: string[];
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
    title?: string;
    saveMindMap?: boolean;
    saveMedia?: boolean;
    allImages?: boolean;
    outputDir?: string;
    outputPath?: string;
    wait?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
    onProgress?: (ev: ProgressEvent) => void;
  }) {
    const id = this.resolveNotebookId(input.notebook);
    let sourceIds = input.sourceIds;
    if (
      (!sourceIds || sourceIds.length === 0) &&
      (!input.noteIds || input.noteIds.length === 0)
    ) {
      const detail = await this.getNotebook(id);
      sourceIds = detail.sources.map((s) => s.id);
    } else if (!sourceIds) {
      sourceIds = [];
    }

    if (input.type === "mind_map") {
      const plainSourceIds = sourceIds.filter((s) => !s.startsWith("note:"));
      const gen = await this.withAutoRecovery(
        (w) =>
          generateMindMapRpc(this.http, w, this.schemaRegistry, plainSourceIds),
        { idempotent: false },
      );
      let saved:
        | { mindMapId: string | null; title: string; mindMapJson: string | null }
        | undefined;
      if (input.saveMindMap !== false && gen.mindMapJson) {
        saved = await this.withAutoRecovery(
          (w) =>
            saveMindMapRpc(
              this.http,
              w,
              this.schemaRegistry,
              id,
              gen.mindMapJson!,
              plainSourceIds,
              input.title ?? "Mind Map",
            ),
          { idempotent: false },
        );
      }
      let download: ArtifactDownloadResult | undefined;
      if (
        (input.saveMedia || input.outputPath || input.outputDir) &&
        gen.mindMapJson
      ) {
        const destPath =
          input.outputPath ??
          path.join(
            input.outputDir ?? getDownloadsDir(),
            `${id}-mind-map-${Date.now()}.json`,
          );
        download = await writeTextArtifactFile(
          destPath,
          gen.mindMapJson,
          "application/json",
        );
      }
      return {
        type: "mind_map",
        status: "completed",
        ...gen,
        ...(saved ?? {}),
        ...(download ? { localPath: download.localPath, download } : {}),
      };
    }

    const startedAt = Date.now();
    const created = await this.withAutoRecovery(
      (w) =>
        createStudioArtifactRpc(this.http, w, this.schemaRegistry, {
          ...input,
          notebookId: id,
          type: input.type as Exclude<typeof input.type, "mind_map">,
          sourceIds: sourceIds!,
          noteIds: input.noteIds,
          reportType: input.reportType,
          reportDescription: input.reportDescription,
        }),
      { idempotent: false },
    );

    if (!input.wait || !created.artifactId) {
      return created;
    }

    const timeoutMs = input.timeoutMs ?? 420_000;
    const deadline = startedAt + timeoutMs;

    while (Date.now() < deadline) {
      input.onProgress?.({
        stage: "polling",
        message: `Waiting for ${input.type} artifact ${created.artifactId}...`,
        elapsedMs: Date.now() - startedAt,
      });
      await sleepWithAbort(4_000, input.signal);

      const list = await this.pollStudioStatus(id);
      const found = list.find((a) => a.artifactId === created.artifactId);
      if (found && (found.status === "completed" || found.status === "failed")) {
        if (
          found.status === "completed" &&
          (input.saveMedia || input.outputPath || input.outputDir)
        ) {
          try {
            const download = await this.downloadStudioArtifact(
              id,
              found.artifactId,
              {
                outputDir: input.outputDir,
                outputPath: input.outputPath,
                allImages: input.allImages,
                artifact: found,
              },
            );
            return {
              ...found,
              localPath: download.localPath,
              ...(download.localPaths ? { localPaths: download.localPaths } : {}),
              download,
            };
          } catch (dlErr) {
            return {
              ...found,
              downloadError:
                dlErr instanceof Error ? dlErr.message : String(dlErr),
            };
          }
        }
        return found;
      }
    }

    return created;
  }

  async downloadStudioArtifact(
    notebookOrAlias: string,
    artifactId: string,
    options: {
      outputDir?: string;
      outputPath?: string;
      allImages?: boolean;
      artifact?: StudioArtifactInfo;
      timeoutMs?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<ArtifactDownloadResult> {
    const id = this.resolveNotebookId(notebookOrAlias);
    const artifact =
      options.artifact ??
      (await this.pollStudioStatus(id)).find((a) => a.artifactId === artifactId);

    if (!artifact) {
      throw new Error(
        `Artifact "${artifactId}" not found in notebook "${id}".`,
      );
    }

    const safeName = (artifact.title || artifact.type || artifactId)
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
      .replace(/\s+/g, "-")
      .slice(0, 64);

    const resolveMediaDownloadUrl = (rawUrl: string): string => {
      if (this.accountIndex <= 0) return rawUrl;
      try {
        const u = new URL(rawUrl);
        if (!u.searchParams.has("authuser")) {
          u.searchParams.set("authuser", String(this.accountIndex));
        }
        return u.toString();
      } catch {
        return rawUrl;
      }
    };

    const downloadAllMediaUrls = async (
      urls: string[],
    ): Promise<ArtifactDownloadResult> => {
      const downloads: ArtifactDownloadResult[] = [];
      const parsedOut = options.outputPath
        ? path.parse(path.resolve(options.outputPath))
        : null;
      const baseDir = parsedOut
        ? parsedOut.dir
        : (options.outputDir ?? getDownloadsDir());
      const baseStem = parsedOut
        ? parsedOut.name
        : `${safeName}-${artifactId.slice(0, 8)}`;
      const explicitExt = parsedOut?.ext ?? "";

      for (let i = 0; i < urls.length; i++) {
        const idxStr = String(i + 1).padStart(2, "0");
        const dest = path.join(baseDir, `${baseStem}-${idxStr}${explicitExt}`);
        const dl = await this.withAutoRecovery(
          () =>
            downloadNotebookMediaUrl(
              this.http,
              resolveMediaDownloadUrl(urls[i]!),
              dest,
              {
                artifactType: artifact.type,
                timeoutMs: options.timeoutMs,
                signal: options.signal,
              },
            ),
          { idempotent: true },
        );
        downloads.push(dl);
      }

      const first = downloads[0]!;
      return {
        localPath: first.localPath,
        byteSize: downloads.reduce((sum, d) => sum + d.byteSize, 0),
        mimeType: first.mimeType,
        localPaths: downloads.map((d) => d.localPath),
        downloads,
      };
    };

    if (options.allImages && artifact.mediaUrls && artifact.mediaUrls.length > 1) {
      return downloadAllMediaUrls(artifact.mediaUrls);
    }

    if (artifact.mediaUrl) {
      const dest =
        options.outputPath ??
        path.join(
          options.outputDir ?? getDownloadsDir(),
          `${safeName}-${artifactId.slice(0, 8)}`,
        );
      return this.withAutoRecovery(
        () =>
          downloadNotebookMediaUrl(
            this.http,
            resolveMediaDownloadUrl(artifact.mediaUrl!),
            dest,
            {
              artifactType: artifact.type,
              timeoutMs: options.timeoutMs,
              signal: options.signal,
            },
          ),
        { idempotent: true },
      );
    }

    if (artifact.content) {
      const ext = inferExtensionFromMime("text/markdown", artifact.type);
      const dest =
        options.outputPath ??
        path.join(
          options.outputDir ?? getDownloadsDir(),
          `${safeName}-${artifactId.slice(0, 8)}${ext}`,
        );
      return writeTextArtifactFile(dest, artifact.content, "text/markdown");
    }

    const interactive = await this.getArtifactContent(id, artifactId);
    if (
      options.allImages &&
      interactive.mediaUrls &&
      interactive.mediaUrls.length > 1
    ) {
      return downloadAllMediaUrls(interactive.mediaUrls);
    }
    if (interactive.mediaUrl) {
      const dest =
        options.outputPath ??
        path.join(
          options.outputDir ?? getDownloadsDir(),
          `${safeName}-${artifactId.slice(0, 8)}`,
        );
      return this.withAutoRecovery(
        () =>
          downloadNotebookMediaUrl(
            this.http,
            resolveMediaDownloadUrl(interactive.mediaUrl!),
            dest,
            {
              artifactType: artifact.type,
              timeoutMs: options.timeoutMs,
              signal: options.signal,
            },
          ),
        { idempotent: true },
      );
    }
    if (interactive.content) {
      const ext = inferExtensionFromMime("text/markdown", artifact.type);
      const dest =
        options.outputPath ??
        path.join(
          options.outputDir ?? getDownloadsDir(),
          `${safeName}-${artifactId.slice(0, 8)}${ext}`,
        );
      return writeTextArtifactFile(dest, interactive.content, "text/markdown");
    }
    if (interactive.html) {
      const dest =
        options.outputPath ??
        path.join(
          options.outputDir ?? getDownloadsDir(),
          `${safeName}-${artifactId.slice(0, 8)}.html`,
        );
      return writeTextArtifactFile(dest, interactive.html, "text/html");
    }
    if (interactive.mindMapTree) {
      const dest =
        options.outputPath ??
        path.join(
          options.outputDir ?? getDownloadsDir(),
          `${safeName}-${artifactId.slice(0, 8)}.json`,
        );
      return writeTextArtifactFile(
        dest,
        interactive.mindMapTree,
        "application/json",
      );
    }

    throw new Error(
      `Artifact "${artifactId}" (${artifact.type}, status=${artifact.status}) has no downloadable mediaUrl or content yet.`,
    );
  }

  async pollStudioStatus(notebookOrAlias: string): Promise<StudioArtifactInfo[]> {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery((w) =>
      pollStudioStatusRpc(this.http, w, this.schemaRegistry, id),
    );
  }

  async getArtifactContent(notebookOrAlias: string, artifactId: string) {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery((w) =>
      getArtifactContentRpc(this.http, w, this.schemaRegistry, id, artifactId),
    );
  }

  async renameArtifact(
    notebookOrAlias: string,
    artifactId: string,
    newTitle: string,
  ): Promise<void> {
    const id = this.resolveNotebookId(notebookOrAlias);
    await this.withAutoRecovery((w) =>
      renameArtifactRpc(
        this.http,
        w,
        this.schemaRegistry,
        id,
        artifactId,
        newTitle,
      ),
    );
  }

  async exportArtifact(
    notebookOrAlias: string,
    artifactId: string,
    format: "docs" | "sheets" = "docs",
    title = "Export",
  ) {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery((w) =>
      exportArtifactRpc(
        this.http,
        w,
        this.schemaRegistry,
        id,
        artifactId,
        format,
        title,
      ),
    );
  }

  async deleteStudioArtifact(
    notebookOrAlias: string,
    artifactId: string,
  ): Promise<void> {
    const id = this.resolveNotebookId(notebookOrAlias);
    await this.withAutoRecovery((w) =>
      deleteStudioArtifactRpc(this.http, w, this.schemaRegistry, id, artifactId),
    );
  }

  // --- Notes & Mind Maps ---

  async listNotes(notebookOrAlias: string): Promise<NoteRecord[]> {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery((w) =>
      listNotesRpc(this.http, w, this.schemaRegistry, id, false),
    );
  }

  async listMindMaps(notebookOrAlias: string): Promise<NoteRecord[]> {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery(async (w) => {
      const [noteMindMaps, studioArtifacts] = await Promise.all([
        listNotesRpc(this.http, w, this.schemaRegistry, id, true),
        pollStudioStatusRpc(this.http, w, this.schemaRegistry, id).catch(
          () => [] as StudioArtifactInfo[],
        ),
      ]);
      const byId = new Map<string, NoteRecord>();
      for (const n of noteMindMaps) {
        byId.set(n.id, n);
      }
      for (const a of studioArtifacts) {
        if (a.type === "mind_map" && a.artifactId && !byId.has(a.artifactId)) {
          byId.set(a.artifactId, {
            id: a.artifactId,
            title: a.title || "Mind Map",
            content: a.content,
            createdAt: null,
          });
        }
      }
      return [...byId.values()];
    });
  }

  async createNote(notebookOrAlias: string, title: string, content = "") {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery(
      (w) => createNoteRpc(this.http, w, this.schemaRegistry, id, title, content),
      { idempotent: false },
    );
  }

  async updateNote(
    notebookOrAlias: string,
    noteId: string,
    content: string,
    title?: string,
  ): Promise<void> {
    const id = this.resolveNotebookId(notebookOrAlias);
    let resolvedTitle = title;
    if (!resolvedTitle) {
      const notes = await this.listNotes(id);
      resolvedTitle = notes.find((n) => n.id === noteId)?.title ?? "Untitled";
    }
    await this.withAutoRecovery((w) =>
      updateNoteRpc(
        this.http,
        w,
        this.schemaRegistry,
        id,
        noteId,
        content,
        resolvedTitle!,
      ),
    );
  }

  async deleteNoteOrMindMap(
    notebookOrAlias: string,
    noteId: string,
  ): Promise<void> {
    const id = this.resolveNotebookId(notebookOrAlias);
    await this.withAutoRecovery(async (w) => {
      const studioArtifacts = await pollStudioStatusRpc(
        this.http,
        w,
        this.schemaRegistry,
        id,
      ).catch(() => [] as StudioArtifactInfo[]);
      const isStudioMindMap = studioArtifacts.some(
        (a) => a.artifactId === noteId && a.type === "mind_map",
      );
      if (isStudioMindMap) {
        await deleteStudioArtifactRpc(
          this.http,
          w,
          this.schemaRegistry,
          id,
          noteId,
        );
        return;
      }
      await deleteNoteOrMindMapRpc(this.http, w, this.schemaRegistry, id, noteId);
    });
  }

  // --- Sharing ---

  async getShareStatus(notebookOrAlias: string) {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery((w) =>
      getShareStatusRpc(this.http, w, this.schemaRegistry, id),
    );
  }

  async setNotebookPublic(notebookOrAlias: string, isPublic: boolean) {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery((w) =>
      setNotebookPublicRpc(this.http, w, this.schemaRegistry, id, isPublic),
    );
  }

  async setNotebookUserPermission(
    notebookOrAlias: string,
    email: string,
    role: "editor" | "viewer" | "remove",
    notify = true,
    message = "",
  ) {
    const id = this.resolveNotebookId(notebookOrAlias);
    return this.withAutoRecovery((w) =>
      setNotebookUserPermissionRpc(
        this.http,
        w,
        this.schemaRegistry,
        id,
        email,
        role,
        notify,
        message,
      ),
    );
  }
}
