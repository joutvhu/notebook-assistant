import fs from "node:fs";
import path from "node:path";
import {
  AuthRequiredError,
  BrowserHttpClient,
  CookieStore,
  fetchWizBootstrap,
  getBrowserProfileDir,
  getDataDir,
  getNotebookRpc,
  listNotebooksRpc,
  refreshCookiesWithBrowserProfile,
  rotateGoogleCookies,
  SchemaRegistry,
} from "../../dist/index.js";
import { analyzeBundles, loadBundlesFromTarget } from "./bundle-analyzer.mjs";
import { cloneBrowserProfile } from "./cdp-helpers.mjs";
import { analyzeCaptureAndWriteReport } from "./har-analyzer.mjs";
import {
  ensureDir,
  LIVE_HOME_DIR,
  makeTimestampSlug,
  REPORTS_DIR,
  resolveProbeOutputPath,
  SNIPPETS_DIR,
  writeJsonUtf8,
} from "./paths.mjs";
import { redactObject } from "./redact.mjs";

function printHelp() {
  console.log(`notebook-assistant dev-probe doctor (development-only diagnostic tool)

Usage:
  node scripts/dev-probe/doctor.mjs <subcommand> [options]

Subcommands:
  bundle [target]     Inspect bundle extractor coverage against BASELINE_*.
                      [target] can be "live" (default), a .js file, a .har file,
                      or a cdp-recorder capture directory.
  har <path>          Analyze a .har file or cdp-recorder capture directory.
                      Parses bootstrap HTML, bundles, batchexecute,
                      GenerateFreeFormStreamed, and flags anomalies.
  live                Run a 5-layer read-only smoke check using isolated cookies
                      copied into tmp/dev-probe/live-home/:
                      cookies -> bootstrap -> bundleSync -> listNotebooks -> getNotebook

Options:
  --account <n>       Account index for live check (default: 0)
  --rotate            Force RotateCookies check during live smoke test
  --no-recover        Disable Tier 2 headless browser-profile refresh in live check
  --snippets          Always dump anchor snippets to tmp/dev-probe/snippets/
  --snippets-dir <d>  Custom snippet output directory (must be under tmp/dev-probe/)
  --out <file>        Custom JSON report path (must be under tmp/dev-probe/)
  --json              Print full JSON report to stdout
  -h, --help          Show this help
`);
}

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--snippets") {
      flags.snippets = true;
    } else if (arg === "--rotate") {
      flags.rotate = true;
    } else if (arg === "--no-recover") {
      flags.noRecover = true;
    } else if (arg === "--out" && argv[i + 1]) {
      flags.out = argv[++i];
    } else if (arg === "--snippets-dir" && argv[i + 1]) {
      flags.snippetsDir = argv[++i];
    } else if (arg === "--account" && argv[i + 1]) {
      flags.account = Number.parseInt(argv[++i], 10) || 0;
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function printBundleSummary(report) {
  const c = report.coverage;
  const fmt = (name, cmp) =>
    `  ${name.padEnd(20)} MATCHED=${cmp.counts.matched}  CHANGED=${cmp.counts.changed}  MISSED=${cmp.counts.missed}`;

  console.log(`Bundles analyzed: ${report.bundleCount}`);
  for (const b of report.bundles.slice(0, 10)) {
    const shortUrl =
      b.url.length > 120 ? `${b.url.slice(0, 60)}...${b.url.slice(-55)}` : b.url;
    console.log(
      `  - ${shortUrl} (${(b.sizeBytes / 1024).toFixed(1)} KB, rpcs=${b.rpcCount}, wizKeys=${b.wizKeyCount})`,
    );
  }
  console.log("");
  console.log("Extractor Coverage:");
  console.log(fmt("rpcids", c.rpcids));
  console.log(fmt("wizKeys", c.wizKeys));
  console.log(
    `  queryPath            status=${c.queryPath.status} (${c.queryPath.extracted ?? c.queryPath.value ?? c.queryPath.baseline})`,
  );

  const newRpcKeys = Object.keys(report.newlyDiscovered.rpcids);
  if (newRpcKeys.length > 0 || report.newlyDiscovered.services.length > 0) {
    console.log("");
    console.log("Newly Discovered (not in BASELINE_*):");
    if (newRpcKeys.length > 0) {
      console.log(
        `  RPCs (${newRpcKeys.length}): ${newRpcKeys.slice(0, 25).join(", ")}${newRpcKeys.length > 25 ? " ..." : ""}`,
      );
    }
    if (report.newlyDiscovered.services.length > 0) {
      console.log(
        `  Services (${report.newlyDiscovered.services.length}): ${report.newlyDiscovered.services.slice(0, 8).join(", ")}`,
      );
    }
  }

  if (report.missedCategories.length > 0) {
    console.log("");
    console.log(
      `MISSED categories (fell back to BASELINE_*): ${report.missedCategories.join(", ")}`,
    );
  }
  if (report.snippetFiles.length > 0) {
    console.log("");
    console.log("Anchor Snippets Written:");
    for (const s of report.snippetFiles) {
      console.log(
        `  - [${s.category}] (${s.snippetCount} snippets) -> ${s.path}`,
      );
    }
  }
}

async function cmdBundle(target, flags) {
  const ts = makeTimestampSlug();
  const loaded = await loadBundlesFromTarget(target);
  const snippetsDir = flags.snippetsDir
    ? resolveProbeOutputPath(flags.snippetsDir, SNIPPETS_DIR, "")
    : SNIPPETS_DIR;

  const analysis = analyzeBundles(loaded.bundles, {
    alwaysDumpSnippets: Boolean(flags.snippets),
    snippetsDir,
    timestampSlug: ts,
  });

  const report = redactObject({
    generatedAt: new Date().toISOString(),
    sourceType: loaded.sourceType,
    source: loaded.source,
    ...analysis,
  });

  const reportPath = resolveProbeOutputPath(
    flags.out,
    REPORTS_DIR,
    `bundle-${ts}.json`,
  );
  writeJsonUtf8(reportPath, report);

  if (flags.json) {
    console.log(JSON.stringify({ reportPath, ...report }, null, 2));
  } else {
    console.log(`Source: ${loaded.source} (${loaded.sourceType})`);
    printBundleSummary(report);
    console.log(`\nReport saved: ${reportPath}`);
  }
}

async function cmdHar(targetPath, flags) {
  if (!targetPath) {
    throw new Error(
      "Missing <path> for `har` subcommand. Example: doctor.mjs har notebook.google.com.har",
    );
  }
  const ts = makeTimestampSlug();
  const snippetsDir = flags.snippetsDir
    ? resolveProbeOutputPath(flags.snippetsDir, SNIPPETS_DIR, "")
    : SNIPPETS_DIR;

  const { report, reportPath } = analyzeCaptureAndWriteReport(targetPath, {
    outPath: flags.out,
    alwaysDumpSnippets: Boolean(flags.snippets),
    snippetsDir,
    timestampSlug: ts,
  });

  if (flags.json) {
    console.log(JSON.stringify({ reportPath, ...report }, null, 2));
    return;
  }

  const counts = report.summary.counts;
  console.log(`Analyzed ${report.sourceType}: ${report.sourcePath}`);
  console.log(
    `Entries=${report.summary.totalEntries} (app=${counts.appHtml}, js=${counts.jsBundles}, batchexecute=${counts.batchexecute}, query=${counts.query}, streamOther=${counts.streamOther})`,
  );

  if (report.bundleAnalysis) {
    console.log("");
    printBundleSummary(report.bundleAnalysis);
  }

  const rpcEntries = Object.entries(report.batchexecute?.rpcCounts ?? {});
  if (rpcEntries.length > 0) {
    console.log("");
    console.log(
      `BatchExecute RPCs (${report.batchexecute.entries.length} calls): ${rpcEntries.map(([k, v]) => `${k}(${v})`).join(", ")}`,
    );
  }

  console.log("");
  console.log(`Anomalies detected: ${report.anomalies.length}`);
  for (const a of report.anomalies.slice(0, 20)) {
    console.log(
      `  [!] ${a.code}${a.entryIndex !== undefined ? ` (entry #${a.entryIndex})` : ""}: ${a.detail}`,
    );
  }
  console.log(`\nSanitized report saved: ${reportPath}`);
}

function setupIsolatedLiveHome() {
  const realHome = getDataDir();
  const realProfileDir = getBrowserProfileDir();
  ensureDir(LIVE_HOME_DIR);
  for (const fname of [
    "cookies.enc.json",
    "master.key",
    "schema-overrides.json",
  ]) {
    const src = path.join(realHome, fname);
    const dst = path.join(LIVE_HOME_DIR, fname);
    if (fs.existsSync(src)) fs.copyFileSync(src, dst);
  }
  const isolatedProfileDir = path.join(LIVE_HOME_DIR, "browser-profile");
  const hasRealProfile = fs.existsSync(realProfileDir);
  if (hasRealProfile) {
    cloneBrowserProfile(realProfileDir, isolatedProfileDir);
  }
  process.env.NOTEBOOK_ASSISTANT_HOME = LIVE_HOME_DIR;
  return {
    sourceHome: realHome,
    isolatedHome: LIVE_HOME_DIR,
    hasClonedProfile: hasRealProfile,
    cookiesPath: path.join(LIVE_HOME_DIR, "cookies.enc.json"),
    keyPath: path.join(LIVE_HOME_DIR, "master.key"),
    schemaCachePath: path.join(LIVE_HOME_DIR, "schema-cache.json"),
    overridesPath: path.join(LIVE_HOME_DIR, "schema-overrides.json"),
  };
}

async function runLayer(name, fn) {
  const t0 = Date.now();
  try {
    const data = await fn();
    return { layer: name, ok: true, durationMs: Date.now() - t0, data };
  } catch (err) {
    return {
      layer: name,
      ok: false,
      durationMs: Date.now() - t0,
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    };
  }
}

async function cmdLive(flags) {
  const ts = makeTimestampSlug();
  const accountIndex = flags.account ?? 0;
  const iso = setupIsolatedLiveHome();

  const cookieStore = new CookieStore(iso.cookiesPath, iso.keyPath);
  const http = new BrowserHttpClient(cookieStore);
  const schemaRegistry = new SchemaRegistry(
    iso.schemaCachePath,
    iso.overridesPath,
  );

  const layers = [];
  let wiz = null;

  const cookieLayer = await runLayer("cookies", async () => {
    const summary = cookieStore.summarize();
    if (!summary.hasStore || (!summary.hasPsid && !summary.hasSid) || !summary.hasSapisid) {
      throw new Error(
        `Missing required cookies (${summary.missingRecommended.join(", ")}) in ${iso.sourceHome}`,
      );
    }
    const rotation = await rotateGoogleCookies(cookieStore, http, {
      ifDueOnly: !flags.rotate,
    });
    return {
      totalCookies: summary.totalCookies,
      hasPsid: summary.hasPsid,
      hasSid: summary.hasSid,
      hasPsidTs: summary.hasPsidTs,
      hasSapisid: summary.hasSapisid,
      rotation,
    };
  });
  layers.push(cookieLayer);

  if (cookieLayer.ok) {
    const bootstrapLayer = await runLayer("bootstrap", async () => {
      let recoveryTier = "none";
      try {
        wiz = await fetchWizBootstrap(http, accountIndex, {
          wizKeys: schemaRegistry.getWizKeys(),
          syncedBuildLabel: schemaRegistry.getSchema().buildLabel,
        });
      } catch (err) {
        if (!(err instanceof AuthRequiredError) || flags.noRecover) throw err;
        if (!flags.rotate) {
          await rotateGoogleCookies(cookieStore, http, {
            ifDueOnly: false,
          }).catch(() => null);
          try {
            wiz = await fetchWizBootstrap(http, accountIndex, {
              wizKeys: schemaRegistry.getWizKeys(),
              syncedBuildLabel: schemaRegistry.getSchema().buildLabel,
            });
            recoveryTier = "tier1_rotate";
          } catch (tier1Err) {
            if (!(tier1Err instanceof AuthRequiredError)) throw tier1Err;
          }
        }
        if (!wiz && iso.hasClonedProfile) {
          const refreshed = await refreshCookiesWithBrowserProfile({
            accountIndex,
          });
          if (refreshed && refreshed.length > 0) {
            await cookieStore.upsertManyLocked(refreshed);
            recoveryTier = "tier2_browser_profile";
            wiz = await fetchWizBootstrap(http, accountIndex, {
              wizKeys: schemaRegistry.getWizKeys(),
              syncedBuildLabel: schemaRegistry.getSchema().buildLabel,
            });
          } else {
            throw err;
          }
        } else if (!wiz) {
          throw err;
        }
      }

      return {
        buildLabel: wiz.buildLabel,
        locale: wiz.locale,
        bundleUrlCount: wiz.bundleUrls.length,
        hasAt: Boolean(wiz.at),
        hasFSid: Boolean(wiz.fSid),
        recoveryTier,
      };
    });
    layers.push(bootstrapLayer);
  }

  if (wiz) {
    const syncLayer = await runLayer("bundleSync", async () => {
      const schema = await schemaRegistry.syncForBootstrap(http, wiz, {
        force: true,
      });
      return {
        source: schema.source,
        buildLabel: schema.buildLabel,
        rpcCount: Object.keys(schema.rpcids).length,
        queryPath: schema.queryPath,
      };
    });
    layers.push(syncLayer);

    if (syncLayer.ok) {
      let firstId = null;
      const listLayer = await runLayer("listNotebooks", async () => {
        const list = await listNotebooksRpc(http, wiz, schemaRegistry);
        firstId = list[0]?.id ?? null;
        return { count: list.length, firstTitle: list[0]?.title ?? null };
      });
      layers.push(listLayer);

      if (firstId) {
        const getLayer = await runLayer("getNotebook", async () => {
          const detail = await getNotebookRpc(
            http,
            wiz,
            schemaRegistry,
            firstId,
          );
          return {
            id: detail.id,
            title: detail.title,
            sourceCount: detail.sourceCount,
          };
        });
        layers.push(getLayer);
      }
    }
  }

  const allOk = layers.every((l) => l.ok);
  const report = redactObject({
    generatedAt: new Date().toISOString(),
    accountIndex,
    isolatedHome: iso.isolatedHome,
    ok: allOk,
    layers,
  });

  const reportPath = resolveProbeOutputPath(
    flags.out,
    REPORTS_DIR,
    `live-${ts}.json`,
  );
  writeJsonUtf8(reportPath, report);

  if (flags.json) {
    console.log(JSON.stringify({ reportPath, ...report }, null, 2));
  } else {
    console.log(`Isolated live-home: ${iso.isolatedHome}`);
    for (const l of layers) {
      console.log(
        `  [${l.ok ? "PASS" : "FAIL"}] ${l.layer.padEnd(18)} (${l.durationMs}ms)${l.ok ? "" : ` — ${l.error}`}`,
      );
    }
    console.log(`\nReport saved: ${reportPath}`);
  }

  if (!allOk) process.exitCode = 1;
}

async function main() {
  const { positionals, flags } = parseCliArgs(process.argv.slice(2));
  const sub = positionals[0];
  if (!sub || flags.help) {
    printHelp();
    return;
  }
  if (sub === "bundle") {
    await cmdBundle(positionals[1] ?? "live", flags);
  } else if (sub === "har") {
    await cmdHar(positionals[1], flags);
  } else if (sub === "live") {
    await cmdLive(flags);
  } else {
    throw new Error(`Unknown subcommand: ${sub}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
