import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  formatMcpNotebookDetail,
  formatMcpNotebooksList,
  formatMcpQueryResult,
  formatMcpStatus,
  getDefaultBrowserProfile,
  inferExtensionFromMime,
  writeTextArtifactFile,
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
