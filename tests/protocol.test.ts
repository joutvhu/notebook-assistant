import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  addLocalFileSourceRpc,
  addLocalFileSourcesRpc,
  addTentativeSourcesRpc,
  addUrlSourcesRpc,
  AuthRequiredError,
  BASELINE_RPCIDS,
  type BrowserHttpClient,
  cancelChatGenerationRpc,
  cancelResearchRpc,
  copyNotebookRpc,
  createStudioArtifactRpc,
  deleteChatHistoryRpc,
  deleteNoteOrMindMapRpc,
  deleteStudioArtifactRpc,
  extractQueryPathFromBundle,
  extractRpcIdsFromBundle,
  extractSourceIdsFromNotebook,
  extractStudioArtifactPayload,
  extractWizKeysFromBundle,
  extractWrbFrResult,
  generateReportSuggestionsRpc,
  getArtifactCustomizationChoicesRpc,
  getChatHistoryRpc,
  getLastConversationIdRpc,
  getQuotaSummaryRpc,
  getSourceContentRpc,
  importResearchSourcesRpc,
  NotebookAssistantClient,
  NotebookRpcError,
  orderBundleUrls,
  parseBatchExecuteChunks,
  parseStreamingQueryResponse,
  parseWizGlobalDataFromHtml,
  pollStudioStatusRpc,
  queryNotebookRpc,
  resolveStudioArtifactType,
  resolveWizBootstrapFields,
  SchemaRegistry,
  searchNotebooksRpc,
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
    "https://www.gstatic.com/_/mss/boq-labs-tailwind/_/js/k=x/exm=_b/excm=_b/m=Ai5g0d",
    "https://www.gstatic.com/_/mss/boq-labs-tailwind/_/js/k=x/excm=_b/m=_b",
  ]);
  assert.ok(ordered[0]?.endsWith("m=_b"));
});

test("parseStreamingQueryResponse throws AuthRequiredError on 16 and NotebookRpcError on other codes", () => {
  const err8Raw = `)]}'\n${JSON.stringify([
    ["wrb.fr", null, null, null, null, [8], "generic"],
  ])}`;
  assert.throws(
    () => parseStreamingQueryResponse(err8Raw),
    (err: unknown) => err instanceof NotebookRpcError && err.code === 8,
  );

  const err16Raw = `)]}'\n${JSON.stringify([
    ["wrb.fr", null, null, null, null, [16], "generic"],
  ])}`;
  assert.throws(() => parseStreamingQueryResponse(err16Raw), AuthRequiredError);
});

test("extractStudioArtifactPayload and pollStudioStatusRpc parse audio, video, slide_deck, infographic, and report layouts", async () => {
  const audioPayload = extractStudioArtifactPayload("audio", [
    "a1",
    "Podcast",
    1,
    null,
    3,
    null,
    [
      null,
      null,
      "https://lh3.googleusercontent.com/audio-fallback",
      null,
      null,
      [
        ["https://lh3.googleusercontent.com/audio-stream", 1, "audio/mp4"],
        ["https://lh3.googleusercontent.com/audio-dl.m4a", 4, "audio/mp4"],
      ],
    ],
  ]);
  assert.equal(audioPayload.mediaUrl, "https://lh3.googleusercontent.com/audio-dl.m4a");
  assert.equal(audioPayload.mediaUrls.length, 3);

  const videoPayload = extractStudioArtifactPayload("video", [
    "v1",
    "Video",
    3,
    null,
    3,
    null,
    null,
    null,
    [
      null,
      "https://lh3.googleusercontent.com/video-un.mp4",
      null,
      null,
      [["https://lh3.googleusercontent.com/video-dl.mp4", 4, "video/mp4"]],
    ],
  ]);
  assert.equal(videoPayload.mediaUrl, "https://lh3.googleusercontent.com/video-dl.mp4");

  const slidePayload = extractStudioArtifactPayload("slide_deck", [
    "s1",
    "Slides",
    8,
    null,
    3,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    [
      null,
      null,
      [[["https://lh3.googleusercontent.com/slide1.png"]]],
      "https://lh3.googleusercontent.com/slides.pdf",
      "https://lh3.googleusercontent.com/slides.pptx",
    ],
  ]);
  assert.equal(slidePayload.mediaUrl, "https://lh3.googleusercontent.com/slides.pdf");
  assert.equal(slidePayload.mediaUrls.length, 3);

  const infoPayload = extractStudioArtifactPayload("infographic", [
    "i1",
    "Infographic",
    7,
    null,
    3,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    [null, null, [[null, ["https://lh3.googleusercontent.com/infographic.png"]]]],
  ]);
  assert.equal(infoPayload.mediaUrl, "https://lh3.googleusercontent.com/infographic.png");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-studio-status-"));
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
    const mockHttp = {
      async request() {
        const rows = [
          [
            "v1",
            "Video Overview",
            3,
            null,
            3,
            null,
            null,
            null,
            [null, null, null, null, [["https://lh3.googleusercontent.com/video.mp4", 4]]],
          ],
        ];
        const payload = `)]}'\n${JSON.stringify([
          ["wrb.fr", "gArtLc", JSON.stringify([rows]), null, null, null, "generic"],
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
    const list = await pollStudioStatusRpc(mockHttp, wiz, schema, "nb-1");
    assert.equal(list[0]?.type, "video");
    assert.equal(list[0]?.mediaUrl, "https://lh3.googleusercontent.com/video.mp4");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("queryNotebookRpc encodes noteIds and note:<id> entries using field 4", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-query-note-"));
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
    const mockHttp = {
      async request(_url: string, init?: { body?: string }) {
        capturedBody = init?.body ?? "";
        const chunk = JSON.stringify([
          ["wrb.fr", null, JSON.stringify([["Answer.", null, null, null, [1]]])],
        ]);
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () => `)]}'\n${chunk}`,
          bytes: async () => new Uint8Array(),
          dispose: () => {},
        };
      },
    } as unknown as BrowserHttpClient;

    const res = await queryNotebookRpc(mockHttp, wiz, schema, "nb-1", "Compare", {
      sourceIds: ["src-1", "note:n-1"],
      noteIds: ["n-2"],
      conversationId: "cid-1",
    });
    const fReqRaw = new URLSearchParams(capturedBody).get("f.req") ?? "";
    const fReq = JSON.parse(fReqRaw) as [null, string];
    const params = JSON.parse(fReq[1]) as unknown[];
    assert.deepEqual(params[0], [
      [["src-1"]],
      [null, null, null, ["n-1", 2]],
      [null, null, null, ["n-2", 2]],
    ]);
    assert.equal(params[4], "cid-1");
    assert.equal(params[7], "nb-1");
    assert.deepEqual(res.sourceIdsUsed, ["src-1", "note:n-1", "note:n-2"]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("addLocalFileSourceRpc uses AddTentativeSources + Scotty for images/PDFs and addTextSourceRpc for code", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-upload-test-"));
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

    const imgPath = path.join(tmpDir, "diagram.png");
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const tsPath = path.join(tmpDir, "snippet.ts");
    fs.writeFileSync(tsPath, "export const x = 1;\n", "utf8");

    const calls: Array<{ url: string; headers?: Record<string, string>; body?: unknown }> = [];
    const mockHttp = {
      async request(url: string, init?: { headers?: Record<string, string>; body?: unknown }) {
        calls.push({ url, headers: init?.headers, body: init?.body });
        if (url.includes("rpcids=o4cbdc")) {
          const payload = `)]}'\n${JSON.stringify([
            ["wrb.fr", "o4cbdc", JSON.stringify([null, null, [[[["src-img-1"], "diagram.png"]]]]), null, null, null, "generic"],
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
        }
        if (url.includes("/upload/_/")) {
          return {
            status: 200,
            ok: true,
            headers: new Headers({ "x-goog-upload-url": "https://notebook.google.com/upload/_/?upload_id=up-1" }),
            body: null,
            text: async () => "",
            bytes: async () => new Uint8Array(),
            dispose: () => {},
          };
        }
        if (url.includes("upload_id=up-1")) {
          return {
            status: 200,
            ok: true,
            headers: new Headers(),
            body: null,
            text: async () => "ok",
            bytes: async () => new Uint8Array(),
            dispose: () => {},
          };
        }
        const payload = `)]}'\n${JSON.stringify([
          ["wrb.fr", "izAoDd", JSON.stringify([[[["src-ts-1"], "snippet.ts"]]]), null, null, null, "generic"],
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

    const imgId = await addLocalFileSourceRpc(mockHttp, wiz, schema, "nb-1", imgPath);
    assert.equal(imgId, "src-img-1");
    assert.equal(calls[0]?.url.includes("rpcids=o4cbdc"), true);
    assert.equal(calls[1]?.headers?.["x-goog-upload-command"], "start");
    assert.equal(calls[2]?.headers?.["x-goog-upload-command"], "upload, finalize");

    const tsId = await addLocalFileSourceRpc(mockHttp, wiz, schema, "nb-1", tsPath);
    assert.equal(tsId, "src-ts-1");
    assert.equal(calls[3]?.url.includes("rpcids=izAoDd"), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("getSourceContentRpc and deleteNoteOrMindMapRpc parse LoadSource and nested GetNotes rows", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-source-note-"));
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
    const seenBodies: string[] = [];
    const mockHttp = {
      async request(url: string, init?: { body?: string }) {
        seenBodies.push(init?.body ?? "");
        if (url.includes("rpcids=hizoJc")) {
          const payload = `)]}'\n${JSON.stringify([
            [
              "wrb.fr",
              "hizoJc",
              JSON.stringify([[["src-1"], "Doc Title"], ["Header", "Full source body."]]),
              null,
              null,
              null,
              "generic",
            ],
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
        }
        if (url.includes("rpcids=cFji9") && seenBodies.length <= 2) {
          const nestedRow = [null, ["note-1", "body", [1, null, [1700000000]], null, "Note"]];
          const payload = `)]}'\n${JSON.stringify([
            ["wrb.fr", "cFji9", JSON.stringify([[nestedRow]]), null, null, null, "generic"],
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
        }
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () =>
            `)]}'\n${JSON.stringify([["wrb.fr", "AH0mwd", "null", null, null, null, "generic"]])}`,
          bytes: async () => new Uint8Array(),
          dispose: () => {},
        };
      },
    } as unknown as BrowserHttpClient;

    const src = await getSourceContentRpc(mockHttp, wiz, schema, "src-1", "nb-1");
    assert.equal(src.title, "Doc Title");
    assert.equal(src.header, "Header");
    assert.equal(src.content, "Full source body.");

    await deleteNoteOrMindMapRpc(mockHttp, wiz, schema, "nb-1", "note-1");
    assert.equal(seenBodies.length, 4);
    const lastFReq = new URLSearchParams(seenBodies[3]!).get("f.req") ?? "";
    assert.ok(lastFReq.includes("1700000000"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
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

test("extractRpcIdsFromBundle extracts DiscoveryService and CopyProject -> CopyNotebook", () => {
  assert.equal(BASELINE_RPCIDS.ListQuotaSummary, "EylDcb");
  assert.equal(BASELINE_RPCIDS.CancelDiscoverSourcesJob, "Zbrupe");
  assert.equal(BASELINE_RPCIDS.CancelGeneration, "XgrPMd");
  assert.equal(BASELINE_RPCIDS.GenerateReportSuggestions, "ciyUvf");
  assert.equal(BASELINE_RPCIDS.GetArtifactCustomizationChoices, "sqTeoe");
  assert.equal(BASELINE_RPCIDS.CopyNotebook, "te3DCe");
  assert.equal(BASELINE_RPCIDS.BatchSearchNotebooks, "MNP1Q");

  const sampleJs = `
    var a1={Eb:"MNP1Q",Hb:_.RA?"/DiscoveryService.BatchSearchNotebooks":void 0};
    var a2={Eb:"te3DCe",Hb:_.RA?"/LabsTailwindOrchestrationService.CopyProject":void 0};
    var a3={Eb:"EylDcb",Hb:_.RA?"/LabsTailwindOrchestrationService.ListQuotaSummary":void 0};
    var a4={Eb:"Zbrupe",Hb:_.RA?"/LabsTailwindOrchestrationService.CancelDiscoverSourcesJob":void 0};
    var a5={Eb:"XgrPMd",Hb:_.RA?"/LabsTailwindOrchestrationService.CancelGeneration":void 0};
    var a6={Eb:"ciyUvf",Hb:_.RA?"/LabsTailwindOrchestrationService.GenerateReportSuggestions":void 0};
    var a7={Eb:"sqTeoe",Hb:_.RA?"/LabsTailwindOrchestrationService.GetArtifactCustomizationChoices":void 0};
  `;
  const rpcs = extractRpcIdsFromBundle(sampleJs);
  assert.equal(rpcs.BatchSearchNotebooks, "MNP1Q");
  assert.equal(rpcs.CopyNotebook, "te3DCe");
  assert.equal(rpcs.ListQuotaSummary, "EylDcb");
  assert.equal(rpcs.CancelDiscoverSourcesJob, "Zbrupe");
  assert.equal(rpcs.CancelGeneration, "XgrPMd");
  assert.equal(rpcs.GenerateReportSuggestions, "ciyUvf");
  assert.equal(rpcs.GetArtifactCustomizationChoices, "sqTeoe");
});

test("parseStreamingQueryResponse extracts Ms citations, k5a markers, and g5a source IDs", () => {
  const inner = [
    ["Grounded answer [1][2].", null, null, null, [1]],
    [
      [
        "Quoted source snippet",
        null,
        null,
        [[null, 0, 15]],
        null,
        [[["src-1"], "rev-1"]],
        ["obj-1"],
      ],
      [
        "Web snippet",
        null,
        null,
        [[null, 16, 20]],
        null,
        [null, ["https://example.com/doc", "Example Doc"]],
        ["obj-2"],
      ],
      [
        "Knowledge snippet",
        null,
        null,
        null,
        null,
        [null, null, [2, "ko-99"]],
        ["obj-3"],
      ],
    ],
    [
      [[null, 16, 19], ["obj-1"]],
      [[null, 19, 22], ["obj-2", "obj-3"]],
    ],
    [["src-1", "src-2"]],
  ];
  const raw = `)]}'\n${JSON.stringify([
    ["wrb.fr", null, JSON.stringify(inner)],
  ])}`;
  const parsed = parseStreamingQueryResponse(raw);
  assert.equal(parsed.answer, "Grounded answer [1][2].");
  assert.equal(parsed.citations?.length, 3);
  assert.deepEqual(parsed.citations?.[0], {
    index: 1,
    text: "Quoted source snippet",
    ranges: [{ startIndex: 0, endIndex: 15 }],
    sourceId: "src-1",
    objectId: "obj-1",
  });
  assert.equal(parsed.citations?.[1]?.url, "https://example.com/doc");
  assert.equal(parsed.citations?.[1]?.title, "Example Doc");
  assert.equal(parsed.citations?.[2]?.originType, 2);
  assert.equal(parsed.citations?.[2]?.originId, "ko-99");
  assert.deepEqual(parsed.citationMarkers, [
    { startIndex: 16, endIndex: 19, citationIds: ["obj-1"] },
    { startIndex: 19, endIndex: 22, citationIds: ["obj-2", "obj-3"] },
  ]);
  assert.deepEqual(parsed.referencedSourceIds, ["src-1", "src-2"]);
});

test("addUrlSourcesRpc, addLocalFileSourcesRpc, and addTentativeSourcesRpc batch and handle n3a failures", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-bulk-src-"));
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

    const img1 = path.join(tmpDir, "a.png");
    const img2 = path.join(tmpDir, "b.jpg");
    const txt1 = path.join(tmpDir, "notes.md");
    const txt2 = path.join(tmpDir, "code.ts");
    fs.writeFileSync(img1, Buffer.from([1, 2, 3]));
    fs.writeFileSync(img2, Buffer.from([4, 5, 6]));
    fs.writeFileSync(txt1, "# Heading\nBody", "utf8");
    fs.writeFileSync(txt2, "export const a = 1;", "utf8");

    const calls: Array<{ url: string; body?: string }> = [];
    let uploadIdx = 0;
    const mockHttp = {
      async request(url: string, init?: { body?: unknown }) {
        calls.push({ url, body: typeof init?.body === "string" ? init.body : undefined });
        if (url.includes("rpcids=izAoDd")) {
          const fReq = new URLSearchParams(String(init?.body ?? "")).get("f.req") ?? "";
          if (fReq.includes("https://example.com/1")) {
            return {
              status: 200,
              ok: true,
              headers: new Headers(),
              body: null,
              text: async () =>
                `)]}'\n${JSON.stringify([
                  [
                    "wrb.fr",
                    "izAoDd",
                    JSON.stringify([
                      [
                        [["u-1"], "Page 1"],
                        [["u-2"], "YouTube 2"],
                      ],
                    ]),
                    null,
                    null,
                    null,
                    "generic",
                  ],
                ])}`,
              bytes: async () => new Uint8Array(),
              dispose: () => {},
            };
          }
          return {
            status: 200,
            ok: true,
            headers: new Headers(),
            body: null,
            text: async () =>
              `)]}'\n${JSON.stringify([
                [
                  "wrb.fr",
                  "izAoDd",
                  JSON.stringify([
                    [
                      [["t-1"], "notes.md"],
                      [["t-2"], "code.ts"],
                    ],
                  ]),
                  null,
                  null,
                  null,
                  "generic",
                ],
              ])}`,
            bytes: async () => new Uint8Array(),
            dispose: () => {},
          };
        }
        if (url.includes("rpcids=o4cbdc")) {
          return {
            status: 200,
            ok: true,
            headers: new Headers(),
            body: null,
            text: async () =>
              `)]}'\n${JSON.stringify([
                [
                  "wrb.fr",
                  "o4cbdc",
                  JSON.stringify([
                    null,
                    null,
                    [
                      [[["n-1"], "a.png"]],
                      [[["n-2"], "b.jpg"]],
                    ],
                  ]),
                  null,
                  null,
                  null,
                  "generic",
                ],
              ])}`,
            bytes: async () => new Uint8Array(),
            dispose: () => {},
          };
        }
        if (url.includes("/upload/_/")) {
          uploadIdx += 1;
          return {
            status: 200,
            ok: true,
            headers: new Headers({
              "x-goog-upload-url": `https://notebook.google.com/upload/_/?upload_id=up-${uploadIdx}`,
            }),
            body: null,
            text: async () => "",
            bytes: async () => new Uint8Array(),
            dispose: () => {},
          };
        }
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () => "ok",
          bytes: async () => new Uint8Array(),
          dispose: () => {},
        };
      },
    } as unknown as BrowserHttpClient;

    const urlAdded = await addUrlSourcesRpc(mockHttp, wiz, schema, "nb-1", [
      "https://example.com/1",
      "https://youtu.be/abc",
    ]);
    assert.deepEqual(urlAdded, [
      { id: "u-1", title: "Page 1" },
      { id: "u-2", title: "YouTube 2" },
    ]);

    const filesAdded = await addLocalFileSourcesRpc(mockHttp, wiz, schema, "nb-1", [
      img1,
      txt1,
      img2,
      txt2,
    ]);
    assert.deepEqual(filesAdded, [
      { id: "n-1", title: "a.png" },
      { id: "n-2", title: "b.jpg" },
      { id: "t-1", title: "notes.md" },
      { id: "t-2", title: "code.ts" },
    ]);
    assert.equal(
      calls.filter((c) => c.url.includes("rpcids=o4cbdc")).length,
      1,
    );
    assert.equal(
      calls.filter((c) => c.url.includes("rpcids=izAoDd")).length,
      2,
    );

    const failTentativeHttp = {
      async request() {
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () =>
            `)]}'\n${JSON.stringify([
              [
                "wrb.fr",
                "o4cbdc",
                JSON.stringify([null, null, [[null, ["bad.png", "UNSUPPORTED_TYPE"]]]]),
                null,
                null,
                null,
                "generic",
              ],
            ])}`,
          bytes: async () => new Uint8Array(),
          dispose: () => {},
        };
      },
    } as unknown as BrowserHttpClient;
    await assert.rejects(
      () =>
        addTentativeSourcesRpc(failTentativeHttp, wiz, schema, "nb-1", [
          { name: "bad.png", wireSourceType: 13 },
        ]),
      /AddTentativeSources failed:.*bad\.png.*UNSUPPORTED_TYPE/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("getQuotaSummaryRpc, cancelResearchRpc, cancelChatGenerationRpc, report suggestions, customization choices, and copyNotebookRpc", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-new-rpcs-"));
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

    const seen: Array<{ rpc: string; params: unknown }> = [];
    const mockHttp = {
      async request(url: string, init?: { body?: string }) {
        const rpcid = new URL(url).searchParams.get("rpcids") ?? "";
        const fReq = new URLSearchParams(init?.body ?? "").get("f.req") ?? "[]";
        const parsedReq = JSON.parse(fReq) as Array<Array<[string, string]>>;
        const params = JSON.parse(parsedReq[0]![0]![1]);
        seen.push({ rpc: rpcid, params });

        let respPayload: unknown = null;
        if (rpcid === "EylDcb") {
          respPayload = [
            2,
            [[null, null, null, null, 1, [1700000000], 25, 75]],
            null,
            [
              [1, true, 50, 1, 1, 0.25],
              [11, false, 3, 2, 2, 1],
            ],
          ];
        } else if (rpcid === "ciyUvf") {
          respPayload = [
            [
              [
                "Executive Brief",
                "Key takeaways",
                "Write an executive brief",
                [["src-1"], "src-2"],
                "Executives",
                3,
              ],
            ],
          ];
        } else if (rpcid === "sqTeoe") {
          respPayload = [[["Deep Dive", 1], ["Brief", 2]]];
        } else if (rpcid === "te3DCe") {
          respPayload = ["Copied Notebook", [], "nb-copy-1"];
        }

        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () =>
            `)]}'\n${JSON.stringify([
              ["wrb.fr", rpcid, JSON.stringify(respPayload), null, null, null, "generic"],
            ])}`,
          bytes: async () => new Uint8Array(),
          dispose: () => {},
        };
      },
    } as unknown as BrowserHttpClient;

    const quota = await getQuotaSummaryRpc(mockHttp, wiz, schema);
    assert.equal(quota.tierCode, 2);
    assert.equal(quota.usageWindows[0]?.window, "daily");
    assert.equal(quota.usageWindows[0]?.usedPercent, 25);
    assert.equal(quota.usageWindows[0]?.remainingPercent, 75);
    assert.equal(quota.featureQuotas[0]?.action, "chat");
    assert.equal(quota.featureQuotas[0]?.allowed, true);
    assert.equal(quota.featureQuotas[1]?.action, "deep_research");
    assert.equal(quota.featureQuotas[1]?.allowed, false);

    const resCancel = await cancelResearchRpc(mockHttp, wiz, schema, "task-9", "nb-1");
    assert.equal(resCancel.cancelled, true);
    assert.equal((seen.at(-1)?.params as unknown[])[2], "task-9");

    const chatCancel = await cancelChatGenerationRpc(mockHttp, wiz, schema, "gen-42", "nb-1");
    assert.equal(chatCancel.cancelled, true);
    assert.deepEqual(seen.at(-1)?.params, [null, "gen-42"]);

    const suggestions = await generateReportSuggestionsRpc(mockHttp, wiz, schema, "nb-1", [
      "src-1",
      "src-2",
    ]);
    assert.equal(suggestions.suggestions.length, 1);
    assert.equal(suggestions.suggestions[0]?.title, "Executive Brief");
    assert.deepEqual(suggestions.suggestions[0]?.sourceIds, ["src-1", "src-2"]);
    assert.equal(suggestions.suggestions[0]?.audience, "Executives");
    assert.equal(suggestions.suggestions[0]?.styleCode, 3);

    const choices = await getArtifactCustomizationChoicesRpc(mockHttp, wiz, schema, "audio");
    assert.equal(choices.artifactTypeCode, 1);
    assert.ok(Array.isArray(choices.choices));

    const copied = await copyNotebookRpc(mockHttp, wiz, schema, "nb-1", "Copied Notebook");
    assert.equal(copied.notebookId, "nb-copy-1");
    assert.equal(copied.title, "Copied Notebook");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("createStudioArtifactRpc encodes noteIds via ked and tailored report options; importResearchSourcesRpc handles resultType 5 summary", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-studio-import-"));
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

    const captured: Record<string, unknown> = {};
    const mockHttp = {
      async request(url: string, init?: { body?: string }) {
        const rpcid = new URL(url).searchParams.get("rpcids") ?? "";
        const fReq = new URLSearchParams(init?.body ?? "").get("f.req") ?? "[]";
        const parsedReq = JSON.parse(fReq) as Array<Array<[string, string]>>;
        captured[rpcid] = JSON.parse(parsedReq[0]![0]![1]);

        const payload =
          rpcid === "R7cb6c"
            ? [["art-1", "Briefing Doc", 2, null, 2]]
            : [[[["src-sum"], "Deep Research Summary"]]];
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () =>
            `)]}'\n${JSON.stringify([
              ["wrb.fr", rpcid, JSON.stringify(payload), null, null, null, "generic"],
            ])}`,
          bytes: async () => new Uint8Array(),
          dispose: () => {},
        };
      },
    } as unknown as BrowserHttpClient;

    await createStudioArtifactRpc(mockHttp, wiz, schema, {
      notebookId: "nb-1",
      type: "report",
      sourceIds: ["src-1", "note:n-1"],
      noteIds: ["n-2"],
      focusPrompt: "Focus on architecture",
      reportType: "Study Guide",
      reportDescription: "Comprehensive guide",
      language: "en",
    });

    const studioParams = captured.R7cb6c as unknown[];
    const spec = studioParams[2] as unknown[];
    assert.deepEqual(spec[3], [
      [["src-1"]],
      [null, null, null, null, null, null, ["n-1", 2]],
      [null, null, null, null, null, null, ["n-2", 2]],
    ]);
    assert.deepEqual(spec[6], [
      null,
      [
        "Study Guide",
        "Comprehensive guide",
        "Focus on architecture",
        [["src-1"]],
        "en",
      ],
    ]);

    const imported = await importResearchSourcesRpc(
      mockHttp,
      wiz,
      schema,
      "nb-1",
      "task-5",
      [
        {
          index: 0,
          url: "",
          title: "Deep Summary",
          description: "Summary body",
          resultType: 5,
        },
      ],
      { includeSummary: true },
    );
    assert.deepEqual(imported, [{ id: "src-sum", title: "Deep Research Summary" }]);
    const importParams = captured.LBwxtb as unknown[];
    assert.deepEqual(importParams[4], [
      [null, ["Deep Summary", "Summary body"], null, 2, null, null, null, null, null, null, 2],
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("searchNotebooksRpc, NotebookAssistantClient.searchNotebooks fallback, and multi-image downloadStudioArtifact", async () => {
  const prevHome = process.env.NOTEBOOK_ASSISTANT_HOME;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-client-new-"));
  process.env.NOTEBOOK_ASSISTANT_HOME = tmpDir;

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

    const remoteHttp = {
      async request() {
        const resp = [
          [
            1,
            null,
            null,
            null,
            [[["nb-99", "AI Systems", "Matched snippet"]], 1, null],
          ],
        ];
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          body: null,
          text: async () =>
            `)]}'\n${JSON.stringify([
              ["wrb.fr", "MNP1Q", JSON.stringify(resp), null, null, null, "generic"],
            ])}`,
          bytes: async () => new Uint8Array(),
          dispose: () => {},
        };
      },
    } as unknown as BrowserHttpClient;

    const remoteSearch = await searchNotebooksRpc(remoteHttp, wiz, schema, "AI");
    assert.equal(remoteSearch.source, "remote");
    assert.equal(remoteSearch.results[0]?.notebookId, "nb-99");
    assert.equal(remoteSearch.results[0]?.title, "AI Systems");
    assert.equal(remoteSearch.results[0]?.snippet, "Matched snippet");

    const client = new NotebookAssistantClient();
    client.importCookies("SAPISID=sapi123; __Secure-1PSID=psid123");
    await client.localNotebooks.upsert({
      notebookId: "nb-2",
      title: "Backend Notes",
      alias: "search-alias",
    });

    (client.http as unknown as { request: BrowserHttpClient["request"] }).request =
      async (url: string) => {
        if (url === "https://notebook.google.com/") {
          return {
            status: 200,
            ok: true,
            headers: new Headers(),
            body: null,
            text: async () =>
              `<script>window.WIZ_global_data={"SNlM0e":"at-1","cfb2h":"bl-1","FdrFJe":"1","TuX5cc":"en"};</script>`,
            bytes: async () => new Uint8Array(),
            dispose: () => {},
          };
        }
        if (url.includes("rpcids=MNP1Q")) {
          return {
            status: 200,
            ok: true,
            headers: new Headers(),
            body: null,
            text: async () =>
              `)]}'\n${JSON.stringify([
                ["wrb.fr", "MNP1Q", null, null, null, [3], "generic"],
              ])}`,
            bytes: async () => new Uint8Array(),
            dispose: () => {},
          };
        }
        if (url.includes("rpcids=wXbhsf")) {
          const nbs = [
            [
              ["Architecture", [[["src-1"], "API Spec"]], "nb-1"],
              ["Backend Notes", [[["src-2"], "Distributed Lock"]], "nb-2"],
            ],
          ];
          return {
            status: 200,
            ok: true,
            headers: new Headers(),
            body: null,
            text: async () =>
              `)]}'\n${JSON.stringify([
                ["wrb.fr", "wXbhsf", JSON.stringify(nbs), null, null, null, "generic"],
              ])}`,
            bytes: async () => new Uint8Array(),
            dispose: () => {},
          };
        }
        if (url.startsWith("https://lh3.googleusercontent.com/slide")) {
          return {
            status: 200,
            ok: true,
            headers: new Headers({ "content-type": "image/png" }),
            body: null,
            text: async () => "",
            bytes: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
            dispose: () => {},
          };
        }
        throw new Error(`Unexpected URL in mock: ${url}`);
      };

    const fallbackBySource = await client.searchNotebooks("Distributed Lock");
    assert.equal(fallbackBySource.source, "local_fallback");
    assert.equal(fallbackBySource.results.length, 1);
    assert.equal(fallbackBySource.results[0]?.notebookId, "nb-2");
    assert.equal(fallbackBySource.results[0]?.matchType, "source");
    assert.equal(fallbackBySource.results[0]?.alias, "search-alias");

    const fallbackByAlias = await client.searchNotebooks("search-alias");
    assert.equal(fallbackByAlias.results[0]?.matchType, "alias");

    const outDir = path.join(tmpDir, "dl");
    const dl = await client.downloadStudioArtifact("nb-1", "art-slides-1", {
      outputDir: outDir,
      allImages: true,
      artifact: {
        artifactId: "art-slides-1",
        title: "Deck",
        type: "slide_deck",
        status: "completed",
        content: null,
        mediaUrl: "https://lh3.googleusercontent.com/slide1",
        mediaUrls: [
          "https://lh3.googleusercontent.com/slide1",
          "https://lh3.googleusercontent.com/slide2",
        ],
      },
    });
    assert.equal(dl.localPaths?.length, 2);
    assert.equal(dl.localPath, dl.localPaths?.[0]);
    assert.equal(dl.byteSize, 8);
    assert.equal(dl.mimeType, "image/png");
    assert.equal(fs.existsSync(dl.localPaths![0]!), true);
    assert.equal(fs.existsSync(dl.localPaths![1]!), true);
  } finally {
    if (prevHome === undefined) {
      delete process.env.NOTEBOOK_ASSISTANT_HOME;
    } else {
      process.env.NOTEBOOK_ASSISTANT_HOME = prevHome;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("chat history RPCs use templateBlock and NotebookAssistantClient.query reuses server chat session", async () => {
  const prevHome = process.env.NOTEBOOK_ASSISTANT_HOME;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-chat-history-"));
  process.env.NOTEBOOK_ASSISTANT_HOME = tmpDir;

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

    const capturedRpc: Record<string, unknown[]> = {};
    const mockHttp = {
      async request(url: string, init?: { body?: string }) {
        const fReqRaw = new URLSearchParams(init?.body ?? "").get("f.req") ?? "";
        const parsed = JSON.parse(fReqRaw) as unknown[];
        const rpcMatch = url.match(/rpcids=([^&]+)/);
        if (rpcMatch) {
          const rpcId = decodeURIComponent(rpcMatch[1]!);
          const outer = parsed as Array<Array<[string, string]>>;
          const rpcParams = JSON.parse(outer[0]![0]![1]) as unknown[];
          capturedRpc[rpcId] = rpcParams;
          const payload =
            rpcId === BASELINE_RPCIDS.GetLastConversationId
              ? [[["sess-server-1"]]]
              : rpcId === BASELINE_RPCIDS.GetConversationTurns
                ? [[["turn-1"]]]
                : null;
          return {
            status: 200,
            ok: true,
            headers: new Headers(),
            body: null,
            text: async () =>
              `)]}'\n${JSON.stringify([
                ["wrb.fr", rpcId, JSON.stringify(payload), null, null, null, "generic"],
              ])}`,
            bytes: async () => new Uint8Array(),
            dispose: () => {},
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    } as unknown as BrowserHttpClient;

    const cid = await getLastConversationIdRpc(mockHttp, wiz, schema, "nb-1");
    assert.equal(cid, "sess-server-1");
    assert.equal((capturedRpc[BASELINE_RPCIDS.GetLastConversationId]![0] as unknown[])[0], 2);
    assert.equal(capturedRpc[BASELINE_RPCIDS.GetLastConversationId]![2], "nb-1");
    assert.equal(capturedRpc[BASELINE_RPCIDS.GetLastConversationId]![3], 20);

    const history = await getChatHistoryRpc(mockHttp, wiz, schema, "nb-1", 15);
    assert.equal(history.conversationId, "sess-server-1");
    assert.deepEqual(history.turns, [[["turn-1"]]]);
    assert.equal((capturedRpc[BASELINE_RPCIDS.GetConversationTurns]![0] as unknown[])[0], 2);
    assert.equal(capturedRpc[BASELINE_RPCIDS.GetConversationTurns]![3], "sess-server-1");
    assert.equal(capturedRpc[BASELINE_RPCIDS.GetConversationTurns]![4], 15);

    const del = await deleteChatHistoryRpc(mockHttp, wiz, schema, "nb-1");
    assert.deepEqual(del, { deleted: true, conversationId: "sess-server-1" });
    assert.equal((capturedRpc[BASELINE_RPCIDS.DeleteChatHistory]![0] as unknown[])[0], 2);
    assert.equal(capturedRpc[BASELINE_RPCIDS.DeleteChatHistory]![1], "sess-server-1");
    assert.equal(capturedRpc[BASELINE_RPCIDS.DeleteChatHistory]![3], true);

    const client = new NotebookAssistantClient();
    client.importCookies("SAPISID=sapi123; __Secure-1PSID=psid123");
    let capturedQueryParams: unknown[] = [];
    (client.http as unknown as { request: BrowserHttpClient["request"] }).request =
      async (url: string, init?: { body?: string }) => {
        if (url === "https://notebook.google.com/") {
          return {
            status: 200,
            ok: true,
            headers: new Headers(),
            body: null,
            text: async () =>
              `<script>window.WIZ_global_data={"SNlM0e":"at-1","cfb2h":"bl-1","FdrFJe":"1","TuX5cc":"en"};</script>`,
            bytes: async () => new Uint8Array(),
            dispose: () => {},
          };
        }
        if (url.includes(`rpcids=${BASELINE_RPCIDS.GetLastConversationId}`)) {
          return {
            status: 200,
            ok: true,
            headers: new Headers(),
            body: null,
            text: async () =>
              `)]}'\n${JSON.stringify([
                [
                  "wrb.fr",
                  BASELINE_RPCIDS.GetLastConversationId,
                  JSON.stringify([[["sess-server-1"]]]),
                  null,
                  null,
                  null,
                  "generic",
                ],
              ])}`,
            bytes: async () => new Uint8Array(),
            dispose: () => {},
          };
        }
        if (url.includes("GenerateFreeFormStreamed")) {
          const fReqRaw = new URLSearchParams(init?.body ?? "").get("f.req") ?? "";
          const outer = JSON.parse(fReqRaw) as [null, string];
          capturedQueryParams = JSON.parse(outer[1]) as unknown[];
          const chunk = JSON.stringify([
            ["wrb.fr", null, JSON.stringify([["Note answer.", null, null, null, [1]]])],
          ]);
          return {
            status: 200,
            ok: true,
            headers: new Headers(),
            body: null,
            text: async () => `)]}'\n${chunk}`,
            bytes: async () => new Uint8Array(),
            dispose: () => {},
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      };

    const res = await client.query("nb-1", "Read my note", {
      noteIds: ["note-9"],
    });
    assert.equal(res.conversationId, "sess-server-1");
    assert.deepEqual(capturedQueryParams[0], [[null, null, null, ["note-9", 2]]]);
    assert.equal(capturedQueryParams[4], "sess-server-1");
    assert.equal(capturedQueryParams[7], "nb-1");
  } finally {
    if (prevHome === undefined) {
      delete process.env.NOTEBOOK_ASSISTANT_HOME;
    } else {
      process.env.NOTEBOOK_ASSISTANT_HOME = prevHome;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
