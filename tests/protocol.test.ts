import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  addLocalFileSourceRpc,
  AuthRequiredError,
  type BrowserHttpClient,
  deleteNoteOrMindMapRpc,
  deleteStudioArtifactRpc,
  extractQueryPathFromBundle,
  extractRpcIdsFromBundle,
  extractSourceIdsFromNotebook,
  extractStudioArtifactPayload,
  extractWizKeysFromBundle,
  extractWrbFrResult,
  getSourceContentRpc,
  importResearchSourcesRpc,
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
    const params = JSON.parse(fReq[1]) as [unknown[], string];
    assert.deepEqual(params[0], [
      [["src-1"]],
      [null, null, null, ["n-1"]],
      [null, null, null, ["n-2"]],
    ]);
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
