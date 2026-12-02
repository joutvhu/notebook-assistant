import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AuthRequiredError,
  type BrowserHttpClient,
  deleteStudioArtifactRpc,
  extractQueryPathFromBundle,
  extractRpcIdsFromBundle,
  extractSourceIdsFromNotebook,
  extractWizKeysFromBundle,
  extractWrbFrResult,
  importResearchSourcesRpc,
  NotebookRpcError,
  orderBundleUrls,
  parseBatchExecuteChunks,
  parseStreamingQueryResponse,
  parseWizGlobalDataFromHtml,
  resolveStudioArtifactType,
  resolveWizBootstrapFields,
  SchemaRegistry,
  type WizBootstrapData,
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

test("bundle extractors parse live LabsTailwindUi JS bundle format", () => {
  const sampleJs = `
    gNa(a).configure(im(_.ve("SNlM0e")),im(_.ve("S06Grb")));
    Lga=function(){var a=_.ue(_.ve("cfb2h"),"");return function(){return a}};
    var iNa=class extends Rn{constructor(){var a=im(_.ve("FdrFJe"));super();this.ua=a}ma(a){this.ua&&a.setParam("f.sid",this.ua)}};
    var Koc={Eb:"wXbhsf",Hb:_.RA?"/LabsTailwindOrchestrationService.ListRecentlyViewedProjects":void 0};
    var wFd={Eb:"QDyure",Hb:_.RA?"/LabsTailwindSharingService.ShareProject":void 0};
    var svc="/google.internal.labs.tailwind.orchestration.v1.LabsTailwindOrchestrationService/GenerateFreeFormStreamed";
  `;
  const wizKeys = extractWizKeysFromBundle(sampleJs);
  assert.equal(wizKeys.at, "SNlM0e");
  assert.equal(wizKeys.gaiaId, "S06Grb");
  assert.equal(wizKeys.buildLabel, "cfb2h");
  assert.equal(wizKeys.fSid, "FdrFJe");

  const rpcs = extractRpcIdsFromBundle(sampleJs);
  assert.equal(rpcs.ListNotebooks, "wXbhsf");
  assert.equal(rpcs.ShareNotebook, "QDyure");

  assert.equal(
    extractQueryPathFromBundle(sampleJs),
    "/_/LabsTailwindUi/data/google.internal.labs.tailwind.orchestration.v1.LabsTailwindOrchestrationService/GenerateFreeFormStreamed",
  );

  const ordered = orderBundleUrls([
    "https://www.gstatic.com/_/mss/boq-labs-tailwind/_/js/k=x/m=Ai5g0d",
    "https://www.gstatic.com/_/mss/boq-labs-tailwind/_/js/k=x/m=_b",
  ]);
  assert.ok(ordered[0]?.endsWith("m=_b"));
});

test("resolveStudioArtifactType distinguishes flashcards, quiz, and mind_map under type code 4", () => {
  assert.equal(resolveStudioArtifactType(["a", "Audio", 1, null, 3]), "audio");
  assert.equal(resolveStudioArtifactType(["r", "Report", 2, null, 3]), "report");
  assert.equal(
    resolveStudioArtifactType(["f", "Cards", 4, null, 3, null, null, null, null, ["", [1]]]),
    "flashcards",
  );
  assert.equal(
    resolveStudioArtifactType(["q", "Quiz", 4, null, 3, null, null, null, null, ["", [2]]]),
    "quiz",
  );
  assert.equal(
    resolveStudioArtifactType(["m", "Mind Map", 4, null, 3, null, null, null, null, ["", [4]]]),
    "mind_map",
  );
});

test("deleteStudioArtifactRpc sends [[2], artifactId] and importResearchSourcesRpc clarifies error code 9", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-rpc-unit-"));
  try {
    const schema = new SchemaRegistry(
      path.join(tmpDir, "schema-cache.json"),
      path.join(tmpDir, "schema-overrides.json"),
    );
    const wiz: WizBootstrapData = {
      at: "at-token",
      buildLabel: "boq_labs-tailwind-frontend_20261130.15_p0",
      fSid: "123",
      apiKey: "",
      serverToken: "",
      locale: "en",
      accountIndex: 0,
      bundleUrls: [],
      raw: {},
    };

    let capturedBody = "";
    const okHttp = {
      async request(_url: string, init?: { body?: string }) {
        capturedBody = init?.body ?? "";
        const payload = `)]}'\n${JSON.stringify([
          ["wrb.fr", "V5N4be", "null", null, null, null, "generic"],
        ])}`;
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () => payload,
          bytes: async () => new Uint8Array(),
          dispose: () => {},
        };
      },
    } as unknown as BrowserHttpClient;

    await deleteStudioArtifactRpc(okHttp, wiz, schema, "nb-1", "art-99");
    const fReqRaw = new URLSearchParams(capturedBody).get("f.req") ?? "";
    const fReq = JSON.parse(fReqRaw) as Array<Array<[string, string]>>;
    assert.equal(fReq[0]?.[0]?.[0], "V5N4be");
    assert.deepEqual(JSON.parse(fReq[0]![0]![1]), [[2], "art-99"]);

    const err9Http = {
      async request() {
        const payload = `)]}'\n${JSON.stringify([
          ["wrb.fr", "LBwxtb", null, null, null, [9], "generic"],
        ])}`;
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () => payload,
          bytes: async () => new Uint8Array(),
          dispose: () => {},
        };
      },
    } as unknown as BrowserHttpClient;

    await assert.rejects(
      () =>
        importResearchSourcesRpc(err9Http, wiz, schema, "nb-1", "task-1", [
          {
            index: 0,
            url: "https://example.com/blocked",
            title: "Blocked",
            description: "",
            resultType: 1,
          },
        ]),
      (err: unknown) =>
        err instanceof NotebookRpcError &&
        err.code === 9 &&
        /task-1/.test(err.message) &&
        /unreachable\/blocked/i.test(err.message),
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
