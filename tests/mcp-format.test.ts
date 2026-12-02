import assert from "node:assert/strict";
import test from "node:test";
import {
  formatMcpNotebookDetail,
  formatMcpNotebooksList,
  formatMcpQueryResult,
  formatMcpStatus,
  getDefaultBrowserProfile,
} from "../dist/index.js";

test("MCP formatters normalize status, notebook list, detail, and query outputs", () => {
  const statusOut = formatMcpStatus({
    dataDir: "/tmp/nb",
    browserProfile: getDefaultBrowserProfile(),
    cookies: {
      hasStore: true,
      totalCookies: 4,
      cookieNames: ["SAPISID", "__Secure-1PSID"],
      hasPsid: true,
      hasSid: true,
      hasPsidTs: true,
      hasSapisid: true,
      missingRecommended: [],
    },
    authenticated: true,
    accountIndex: 0,
    buildLabel: "boq_labs-tailwind-frontend_20260716.01_p0",
    locale: "en",
  });
  assert.equal(statusOut.authenticated, true);
  assert.equal(statusOut.buildLabel, "boq_labs-tailwind-frontend_20260716.01_p0");

  const listOut = formatMcpNotebooksList([
    {
      id: "nb-1",
      alias: "arch",
      title: "Architecture",
      sourceCount: 1,
      sources: [{ id: "src-1", title: "Spec" }],
      isOwned: true,
      isShared: false,
      createdAt: null,
      modifiedAt: "2026-07-16T00:00:00.000Z",
    },
  ]);
  assert.equal(listOut.count, 1);

  const detailOut = formatMcpNotebookDetail({
    id: "nb-1",
    alias: "arch",
    title: "Architecture",
    sourceCount: 1,
    sources: [{ id: "src-1", title: "Spec" }],
    isOwned: true,
    isShared: false,
    createdAt: null,
    modifiedAt: null,
    raw: [],
  });
  assert.equal("raw" in detailOut, false);
  assert.equal(detailOut.alias, "arch");

  const queryOut = formatMcpQueryResult({
    notebookId: "nb-1",
    conversationId: "conv-1",
    answer: "Answer [1]",
    thinking: "Step 1",
    sourceIdsUsed: ["src-1"],
  });
  assert.equal(queryOut.sourceCount, 1);
  assert.equal(queryOut.answer, "Answer [1]");
  assert.equal(queryOut.thinking, "Step 1");
});
