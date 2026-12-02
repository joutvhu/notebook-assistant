import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  formatMcpNotebookDetail,
  formatMcpNotebooksList,
  formatMcpQueryResult,
  formatMcpSearchResults,
  formatMcpStatus,
  getDefaultBrowserProfile,
  inferExtensionFromMime,
  writeTextArtifactFile,
} from "../dist/index.js";

test("MCP formatters normalize status, notebook list, detail, query, and search outputs", () => {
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
    quota: {
      tierCode: 2,
      usageWindows: [
        {
          windowCode: 1,
          window: "daily",
          resetAt: "2026-07-17T00:00:00.000Z",
          usedPercent: 25,
          remainingPercent: 75,
        },
      ],
      featureQuotas: [
        {
          actionCode: 1,
          action: "chat",
          allowed: true,
          limit: 50,
          resetWindow: "daily",
        },
      ],
    },
  });
  assert.equal(statusOut.authenticated, true);
  assert.equal(statusOut.buildLabel, "boq_labs-tailwind-frontend_20260716.01_p0");
  assert.deepEqual((statusOut.quota as { tierCode: number }).tierCode, 2);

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
    citations: [
      {
        index: 0,
        text: "Quoted passage",
        ranges: [{ startIndex: 0, endIndex: 14 }],
        sourceId: "src-1",
        objectId: "obj-1",
      },
    ],
    citationMarkers: [{ startIndex: 7, endIndex: 10, citationIds: ["obj-1"] }],
    referencedSourceIds: ["src-1"],
  });
  assert.equal(queryOut.sourceCount, 1);
  assert.equal(queryOut.answer, "Answer [1]");
  assert.equal(queryOut.thinking, "Step 1");
  assert.equal((queryOut.citations as Array<{ sourceId?: string }>)[0]?.sourceId, "src-1");
  assert.equal((queryOut.citationMarkers as Array<{ citationIds: string[] }>)[0]?.citationIds[0], "obj-1");
  assert.deepEqual(queryOut.referencedSourceIds, ["src-1"]);

  const searchOut = formatMcpSearchResults({
    query: "architecture",
    source: "remote",
    totalCount: 1,
    results: [
      {
        notebookId: "nb-1",
        alias: "arch",
        title: "Architecture",
        snippet: "Matched snippet",
        scope: 1,
        matchType: "remote",
      },
    ],
    raw: { ignored: true },
  });
  assert.equal("raw" in searchOut, false);
  assert.equal(searchOut.query, "architecture");
  assert.equal(searchOut.source, "remote");
  assert.equal(searchOut.count, 1);
  assert.equal(searchOut.totalCount, 1);
  assert.equal((searchOut.results as Array<{ alias?: string }>)[0]?.alias, "arch");
});

test("inferExtensionFromMime and writeTextArtifactFile handle studio artifacts", async () => {
  assert.equal(inferExtensionFromMime("audio/mp4", "audio"), ".m4a");
  assert.equal(inferExtensionFromMime("application/octet-stream", "video"), ".mp4");
  assert.equal(inferExtensionFromMime("text/html", "quiz"), ".html");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-media-test-"));
  try {
    const out = await writeTextArtifactFile(
      path.join(tmpDir, "nested", "report.md"),
      "# Report",
      "text/markdown",
    );
    assert.equal(out.mimeType, "text/markdown");
    assert.equal(fs.readFileSync(out.localPath, "utf8"), "# Report");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
