import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "../../dist/index.js";
import { isSubPath } from "./paths.mjs";

const SKIP_FILE_NAMES = new Set([
  "SingletonLock",
  "SingletonCookie",
  "SingletonSocket",
  "Lockfile",
  "LOCK",
  "parent.lock",
]);

const SKIP_DIR_NAMES = new Set([
  "Cache",
  "Code Cache",
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "Crashpad",
  "Service Worker",
  "BrowserMetrics",
]);

export function cloneBrowserProfile(srcDir, destDir, options = {}) {
  const resolvedDest = path.resolve(destDir);
  const resolvedSrc = srcDir ? path.resolve(srcDir) : "";
  const realDataDir = path.resolve(getDataDir());

  if (isSubPath(realDataDir, resolvedDest)) {
    throw new Error(
      `Refusing to clone profile into production data dir "${realDataDir}". Use tmp/dev-probe/ instead.`,
    );
  }
  if (resolvedSrc && resolvedSrc === resolvedDest) {
    throw new Error(
      "Source and destination profile directories must be distinct.",
    );
  }

  if (options.clean !== false && fs.existsSync(resolvedDest)) {
    fs.rmSync(resolvedDest, { recursive: true, force: true });
  }
  fs.mkdirSync(resolvedDest, { recursive: true });

  if (!resolvedSrc || !fs.existsSync(resolvedSrc)) {
    return {
      cloned: false,
      createdEmpty: true,
      sourceDir: resolvedSrc || null,
      destDir: resolvedDest,
      copiedFiles: 0,
      skippedEntries: 0,
    };
  }

  let copiedFiles = 0;
  let skippedEntries = 0;

  const copyWalk = (curSrc, curDest) => {
    let entries;
    try {
      entries = fs.readdirSync(curSrc, { withFileTypes: true });
    } catch {
      skippedEntries += 1;
      return;
    }

    for (const entry of entries) {
      const name = entry.name;
      if (SKIP_FILE_NAMES.has(name) || name.endsWith(".lock")) {
        skippedEntries += 1;
        continue;
      }
      const sPath = path.join(curSrc, name);
      const dPath = path.join(curDest, name);

      if (entry.isDirectory()) {
        if (SKIP_DIR_NAMES.has(name)) {
          skippedEntries += 1;
          continue;
        }
        fs.mkdirSync(dPath, { recursive: true });
        copyWalk(sPath, dPath);
      } else if (entry.isFile()) {
        try {
          fs.copyFileSync(sPath, dPath);
          copiedFiles += 1;
        } catch {
          skippedEntries += 1;
        }
      }
    }
  };

  copyWalk(resolvedSrc, resolvedDest);

  return {
    cloned: true,
    createdEmpty: false,
    sourceDir: resolvedSrc,
    destDir: resolvedDest,
    copiedFiles,
    skippedEntries,
  };
}

export function shouldCaptureResponseBody(url, mimeType = "") {
  if (typeof url !== "string") return false;
  if (
    url.includes("/_/LabsTailwindUi/data/batchexecute") ||
    url.includes("GenerateFreeFormStreamed") ||
    url.includes("LabsTailwindOrchestrationService") ||
    url.includes("LabsNotebookService") ||
    url.includes("AgentSessionService") ||
    /^https:\/\/notebook(?:lm)?\.google\.com\/(?:notebook\/|\?|$|#)/i.test(url)
  ) {
    return true;
  }
  if (url.includes("/_/js/")) return true;
  if (mimeType.includes("json") && url.includes("notebook.google.com")) {
    return true;
  }
  return false;
}

function controlKey(item) {
  if (item.testId) return `tid:${item.testId}`;
  if (item.ariaLabel) return `aria:${item.role || item.tag}:${item.ariaLabel}`;
  return `txt:${item.role || item.tag}:${(item.text || "").slice(0, 80)}`;
}

function normalizeControlList(list) {
  return Array.isArray(list) ? list : [];
}

export function diffUiTrees(prevTree, nextTree) {
  const categories = [
    "notebookControls",
    "sourceControls",
    "studioControls",
    "inputControls",
  ];

  const byCategory = {};
  let totalAdded = 0;
  let totalRemoved = 0;
  let totalChanged = 0;

  for (const cat of categories) {
    const prevList = normalizeControlList(prevTree?.[cat]);
    const nextList = normalizeControlList(nextTree?.[cat]);

    const prevMap = new Map();
    for (const item of prevList) prevMap.set(controlKey(item), item);
    const nextMap = new Map();
    for (const item of nextList) nextMap.set(controlKey(item), item);

    const added = [];
    const removed = [];
    const changed = [];
    let unchangedCount = 0;

    for (const [k, nextItem] of nextMap) {
      const prevItem = prevMap.get(k);
      if (!prevItem) {
        added.push(nextItem);
      } else {
        const diffs = {};
        if ((prevItem.text || "") !== (nextItem.text || "")) {
          diffs.text = { from: prevItem.text || "", to: nextItem.text || "" };
        }
        if ((prevItem.ariaLabel || "") !== (nextItem.ariaLabel || "")) {
          diffs.ariaLabel = {
            from: prevItem.ariaLabel || "",
            to: nextItem.ariaLabel || "",
          };
        }
        if (Boolean(prevItem.disabled) !== Boolean(nextItem.disabled)) {
          diffs.disabled = {
            from: Boolean(prevItem.disabled),
            to: Boolean(nextItem.disabled),
          };
        }
        if (Boolean(prevItem.selected) !== Boolean(nextItem.selected)) {
          diffs.selected = {
            from: Boolean(prevItem.selected),
            to: Boolean(nextItem.selected),
          };
        }
        if (Object.keys(diffs).length > 0) {
          changed.push({ key: k, item: nextItem, diffs });
        } else {
          unchangedCount += 1;
        }
      }
    }

    for (const [k, prevItem] of prevMap) {
      if (!nextMap.has(k)) removed.push(prevItem);
    }

    totalAdded += added.length;
    totalRemoved += removed.length;
    totalChanged += changed.length;

    byCategory[cat] = { added, removed, changed, unchangedCount };
  }

  return {
    summary: {
      totalAdded,
      totalRemoved,
      totalChanged,
      hasChanges: totalAdded > 0 || totalRemoved > 0 || totalChanged > 0,
    },
    categories: byCategory,
  };
}

export function buildDomInspectExpression() {
  return `(() => {
    const isVisible = (el) => {
      if (!el || !(el instanceof Element)) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const serialize = (el) => ({
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || undefined,
      ariaLabel: el.getAttribute('aria-label') || undefined,
      testId: el.getAttribute('data-testid') || el.getAttribute('data-test-id') || undefined,
      text: (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 120),
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      selected: el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true',
    });

    const buttons = Array.from(document.querySelectorAll('button, [role="button"], [role="menuitem"], [role="checkbox"], a[href*="/notebook/"]')).filter(isVisible);
    const inputs = Array.from(document.querySelectorAll('textarea, input, [contenteditable="true"]')).filter(isVisible);

    const notebookControls = [];
    const sourceControls = [];
    const studioControls = [];
    const inputControls = inputs.map(serialize);

    for (const el of buttons) {
      const s = serialize(el);
      const label = (s.ariaLabel || s.text || '').toLowerCase();
      if (label.includes('source') || label.includes('nguồn') || el.getAttribute('role') === 'checkbox') {
        sourceControls.push(s);
      } else if (label.includes('audio') || label.includes('video') || label.includes('mind map') || label.includes('studio') || label.includes('quiz') || label.includes('flashcard') || label.includes('report')) {
        studioControls.push(s);
      } else {
        notebookControls.push(s);
      }
    }

    return {
      url: location.href,
      title: document.title,
      capturedAt: new Date().toISOString(),
      counts: {
        notebookControls: notebookControls.length,
        sourceControls: sourceControls.length,
        studioControls: studioControls.length,
        inputControls: inputControls.length,
      },
      notebookControls,
      sourceControls,
      studioControls,
      inputControls,
    };
  })()`;
}
