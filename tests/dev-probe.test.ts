import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { analyzeBundles } from "../scripts/dev-probe/bundle-analyzer.mjs";
import { diffUiTrees } from "../scripts/dev-probe/cdp-helpers.mjs";
import { analyzeCapture } from "../scripts/dev-probe/har-analyzer.mjs";
import { resolveProbeOutputPath, TMP_PROBE_ROOT } from "../scripts/dev-probe/paths.mjs";
import { redactObject, redactString } from "../scripts/dev-probe/redact.mjs";

test("dev-probe redactString and redactObject mask cookies, SAPISIDHASH, and WIZ tokens", () => {
  const raw =
    'Authorization: SAPISIDHASH 1700000000_abcdef0123456789\nCookie: SID=secret123; OSID=osid456\nat=csrf-secret-xyz&SNlM0e="csrf-secret-xyz"';
  const masked = redactString(raw, ["csrf-secret-xyz"]);
  assert.equal(masked.includes("abcdef0123456789"), false);
  assert.equal(masked.includes("secret123"), false);
  assert.equal(masked.includes("osid456"), false);
  assert.equal(masked.includes("csrf-secret-xyz"), false);

  const obj = redactObject({
    headers: [{ name: "Cookie", value: "SID=abc; SAPISID=def" }],
    url: "https://notebook.google.com/_/LabsTailwindUi/data/batchexecute?at=my-secret-at",
  });
  assert.match(obj.headers[0].value, /\[REDACTED_COOKIE\]/);
  assert.equal(obj.url.includes("my-secret-at"), false);
});

test("dev-probe resolveProbeOutputPath enforces writes inside tmp/dev-probe/", () => {
  const ok = resolveProbeOutputPath(
    "tmp/dev-probe/reports/test.json",
    TMP_PROBE_ROOT,
    "default.json",
  );
  assert.ok(ok.startsWith(TMP_PROBE_ROOT));

  assert.throws(() =>
    resolveProbeOutputPath(
      path.join(os.tmpdir(), "outside.json"),
      TMP_PROBE_ROOT,
      "default.json",
    ),
  );
});

test("dev-probe analyzeBundles and analyzeCapture detect RPCs and wrb.fr errors", () => {
  const sampleJs = `
    gNa(a).configure(im(_.ve("SNlM0e")),im(_.ve("S06Grb")));
    Lga=function(){var a=_.ue(_.ve("cfb2h"),"");return function(){return a}};
    var iNa=class extends Rn{constructor(){var a=im(_.ve("FdrFJe"));super();this.ua=a}ma(a){this.ua&&a.setParam("f.sid",this.ua)}};
    var Koc={Eb:"wXbhsf",Hb:_.RA?"/LabsTailwindOrchestrationService.ListRecentlyViewedProjects":void 0};
    var svc="/google.internal.labs.tailwind.orchestration.v1.LabsTailwindOrchestrationService/GenerateFreeFormStreamed";
  `;
  const bundleReport = analyzeBundles(
    [{ url: "https://www.gstatic.com/_/mss/m=_b", text: sampleJs }],
    { writeSnippets: false },
  );
  assert.equal(bundleReport.coverage.rpcids.counts.matched >= 1, true);
  assert.equal(bundleReport.coverage.queryPath.status, "MATCHED");

  const captureReport = analyzeCapture(
    {
      sourceType: "capture-dir",
      sourcePath: os.tmpdir(),
      entries: [
        {
          index: 0,
          method: "POST",
          url: "https://notebook.google.com/_/LabsTailwindUi/data/batchexecute?rpcids=wXbhsf",
          category: "batchexecute",
          status: 200,
          mimeType: "text/plain",
          requestHeaders: [],
          responseHeaders: [],
          requestBody: `f.req=${encodeURIComponent(JSON.stringify([[["wXbhsf", "[]", null, "generic"]]]))}`,
          responseBody: `)]}'\n${JSON.stringify([["wrb.fr", "wXbhsf", null, null, null, [16], "generic"]])}`,
        },
      ],
    },
    {},
  );
  const anomalies = captureReport.anomalies as Array<{ code: string }>;
  assert.ok(anomalies.some((a) => a.code === "BATCHEXECUTE_WRB_ERROR"));
});

test("dev-probe diffUiTrees summarizes UI control additions and removals", () => {
  const diff = diffUiTrees(
    { notebookControls: [{ ariaLabel: "New notebook", text: "New" }] },
    {
      notebookControls: [
        { ariaLabel: "New notebook", text: "Create" },
        { ariaLabel: "Settings", text: "Settings" },
      ],
    },
  );
  assert.equal(diff.summary.totalAdded, 1);
  assert.equal(diff.summary.totalChanged, 1);
  assert.equal(diff.summary.hasChanges, true);
  assert.equal(fs.existsSync("scripts/dev-probe/doctor.mjs"), true);
});
