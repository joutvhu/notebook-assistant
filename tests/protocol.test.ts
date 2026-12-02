import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AuthRequiredError,
  extractSourceIdsFromNotebook,
  extractWrbFrResult,
  NotebookRpcError,
  parseBatchExecuteChunks,
  parseStreamingQueryResponse,
  parseWizGlobalDataFromHtml,
  resolveWizBootstrapFields,
  SchemaRegistry,
} from "../dist/index.js";

test("parseWizGlobalDataFromHtml and resolveWizBootstrapFields extract NotebookLM tokens", () => {
  const html = `
    <html><head><script>
      window.WIZ_global_data = {
        "SNlM0e": "csrf-token-abc",
        "cfb2h": "boq_labs-tailwind-frontend_20260716.01_p0",
        "FdrFJe": "123456789",
        "TuX5cc": "vi"
      };
    </script></head></html>
  `;
  const wiz = parseWizGlobalDataFromHtml(html);
  assert.ok(wiz);
  const resolved = resolveWizBootstrapFields(wiz, []);
  assert.equal(resolved.at, "csrf-token-abc");
  assert.equal(
    resolved.buildLabel,
    "boq_labs-tailwind-frontend_20260716.01_p0",
  );
  assert.equal(resolved.fSid, "123456789");
  assert.equal(resolved.locale, "vi");
});

test("parseBatchExecuteChunks and extractWrbFrResult parse wrb.fr payloads and errors", () => {
  const raw = [
    ")]}'",
    "42",
    JSON.stringify([["wrb.fr", "wXbhsf", JSON.stringify([["Title", [], "nb-1"]]), null, null, null, "generic"]]),
  ].join("\n");

  const chunks = parseBatchExecuteChunks(raw);
  const res = extractWrbFrResult(chunks, "wXbhsf") as unknown[];
  assert.ok(Array.isArray(res));
  assert.equal((res[0] as unknown[])[2], "nb-1");

  const authErrRaw = `)]}'\n${JSON.stringify([
    ["wrb.fr", "wXbhsf", null, null, null, [16], "generic"],
  ])}`;
  assert.throws(
    () => extractWrbFrResult(parseBatchExecuteChunks(authErrRaw), "wXbhsf"),
    AuthRequiredError,
  );

  const rpcErrRaw = `)]}'\n${JSON.stringify([
    ["wrb.fr", "CCqFvf", null, null, null, [3], "generic"],
  ])}`;
  assert.throws(
    () => extractWrbFrResult(parseBatchExecuteChunks(rpcErrRaw), "CCqFvf"),
    NotebookRpcError,
  );
});

test("parseStreamingQueryResponse separates thinking trace from final answer", () => {
  const chunk1 = JSON.stringify([
    [
      "wrb.fr",
      null,
      JSON.stringify([["Thinking about sources...", null, null, null, [0]]]),
    ],
  ]);
  const chunk2 = JSON.stringify([
    [
      "wrb.fr",
      null,
      JSON.stringify([
        ["Final grounded answer with citation [1].", null, null, null, [1]],
      ]),
    ],
  ]);
  const raw = `)]}'\n100\n${chunk1}\n120\n${chunk2}`;
  const parsed = parseStreamingQueryResponse(raw);
  assert.equal(parsed.answer, "Final grounded answer with citation [1].");
  assert.equal(parsed.thinking, "Thinking about sources...");
});

test("extractSourceIdsFromNotebook handles nested notebook payload", () => {
  const payload = [
    [
      "My Notebook",
      [
        [["src-1"], "Doc 1"],
        [["src-2"], "Doc 2"],
      ],
      "nb-1",
    ],
  ];
  assert.deepEqual(extractSourceIdsFromNotebook(payload), ["src-1", "src-2"]);
});

test("SchemaRegistry applies schema-overrides.json over baseline RPCs", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-schema-test-"));
  try {
    const cachePath = path.join(tmpDir, "schema-cache.json");
    const overridesPath = path.join(tmpDir, "schema-overrides.json");
    fs.writeFileSync(
      overridesPath,
      JSON.stringify({ rpcids: { ListNotebooks: "customRpc1" } }),
      "utf8",
    );
    const reg = new SchemaRegistry(cachePath, overridesPath);
    assert.equal(reg.getRpcId("ListNotebooks"), "customRpc1");
    assert.equal(reg.getRpcId("CreateNotebook"), "CCqFvf");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
