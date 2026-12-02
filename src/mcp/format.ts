import type { NotebookAssistantStatus } from "../core/client.js";
import type {
  NotebookDetail,
  NotebookSearchResult,
  NotebookSummary,
  QueryResult,
} from "../core/protocol/notebook-rpc.js";

export function formatMcpStatus(
  status: NotebookAssistantStatus,
): Record<string, unknown> {
  return {
    authenticated: status.authenticated,
    accountIndex: status.accountIndex,
    buildLabel: status.buildLabel ?? null,
    locale: status.locale ?? null,
    cookies: {
      hasStore: status.cookies.hasStore,
      totalCookies: status.cookies.totalCookies,
      hasPsid: status.cookies.hasPsid,
      hasSid: status.cookies.hasSid,
      hasPsidTs: status.cookies.hasPsidTs,
      hasSapisid: status.cookies.hasSapisid,
      missingRecommended: status.cookies.missingRecommended,
    },
    schema: status.schema
      ? {
          buildLabel: status.schema.buildLabel,
          source: status.schema.source,
          rpcCount: Object.keys(status.schema.rpcids).length,
          syncedAt: status.schema.syncedAt,
        }
      : null,
    ...(status.quota ? { quota: status.quota } : {}),
    ...(status.rotation ? { rotation: status.rotation } : {}),
    ...(status.error ? { error: status.error } : {}),
  };
}

export function formatMcpNotebooksList(
  notebooks: Array<NotebookSummary & { alias?: string }>,
): Record<string, unknown> {
  return {
    count: notebooks.length,
    notebooks: notebooks.map((nb) => ({
      id: nb.id,
      ...(nb.alias ? { alias: nb.alias } : {}),
      title: nb.title,
      sourceCount: nb.sourceCount,
      sources: nb.sources,
      isOwned: nb.isOwned,
      isShared: nb.isShared,
      modifiedAt: nb.modifiedAt,
    })),
  };
}

export function formatMcpNotebookDetail(
  detail: NotebookDetail & { alias?: string },
): Record<string, unknown> {
  return {
    id: detail.id,
    ...(detail.alias ? { alias: detail.alias } : {}),
    title: detail.title,
    sourceCount: detail.sourceCount,
    sources: detail.sources,
    isOwned: detail.isOwned,
    isShared: detail.isShared,
    createdAt: detail.createdAt,
    modifiedAt: detail.modifiedAt,
  };
}

export function formatMcpQueryResult(res: QueryResult): Record<string, unknown> {
  return {
    notebookId: res.notebookId,
    conversationId: res.conversationId,
    sourceCount: res.sourceIdsUsed.length,
    sourceIdsUsed: res.sourceIdsUsed,
    answer: res.answer,
    ...(res.thinking ? { thinking: res.thinking } : {}),
    ...(res.citations ? { citations: res.citations } : {}),
    ...(res.citationMarkers ? { citationMarkers: res.citationMarkers } : {}),
    ...(res.referencedSourceIds
      ? { referencedSourceIds: res.referencedSourceIds }
      : {}),
  };
}

export function formatMcpSearchResults(
  searchResult: NotebookSearchResult,
): Record<string, unknown> {
  return {
    query: searchResult.query,
    source: searchResult.source,
    count: searchResult.results.length,
    totalCount: searchResult.totalCount,
    results: searchResult.results.map((item) => ({
      notebookId: item.notebookId,
      ...(item.alias ? { alias: item.alias } : {}),
      title: item.title,
      ...(item.snippet ? { snippet: item.snippet } : {}),
      ...(item.scope !== undefined ? { scope: item.scope } : {}),
      ...(item.sourceId ? { sourceId: item.sourceId } : {}),
      ...(item.sourceTitle ? { sourceTitle: item.sourceTitle } : {}),
      ...(item.matchType ? { matchType: item.matchType } : {}),
    })),
  };
}
