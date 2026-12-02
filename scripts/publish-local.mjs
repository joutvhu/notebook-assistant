import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

function runNpm(args, options = {}) {
  const npmExecPath = process.env.npm_execpath;
  const stdio = options.capture ? ["ignore", "pipe", "inherit"] : "inherit";

  let result;
  if (npmExecPath && fs.existsSync(npmExecPath)) {
    result = spawnSync(process.execPath, [npmExecPath, ...args], {
      cwd: ROOT_DIR,
      encoding: "utf8",
      stdio,
    });
  } else if (process.platform === "win32") {
    const quotedArgs = args.map((arg) =>
      /[\s"&<>|^]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg,
    );
    result = spawnSync(
      "cmd.exe",
      ["/d", "/s", "/c", `npm ${quotedArgs.join(" ")}`],
      {
        cwd: ROOT_DIR,
        encoding: "utf8",
        stdio,
      },
    );
  } else {
    result = spawnSync("npm", args, {
      cwd: ROOT_DIR,
      encoding: "utf8",
      stdio,
    });
  }

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0 && !options.allowFailure) {
    process.exit(result.status ?? 1);
  }
  return result;
}

function readPackageJson() {
  return JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"),
  );
}

function cleanBuild() {
  const distDir = path.join(ROOT_DIR, "dist");
  console.log("Cleaning dist/...");
  fs.rmSync(distDir, { recursive: true, force: true });
  console.log("Building project...");
  runNpm(["run", "build"]);
}

function packTo(destDir) {
  const res = runNpm(["pack", "--json", "--pack-destination", destDir], {
    capture: true,
  });
  const parsed = JSON.parse(res.stdout.trim());
  const info = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!info || !info.filename) {
    throw new Error("Failed to parse `npm pack --json` output.");
  }
  return {
    ...info,
    tarballPath: path.join(destDir, info.filename),
  };
}

function getGlobalRoot() {
  const res = runNpm(["root", "-g"], { capture: true });
  return res.stdout.trim();
}

function findRunningPackagePids(pkgName) {
  if (process.platform !== "win32") return [];
  try {
    const escapedName = pkgName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const psCommand = [
      "Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\"",
      `| Where-Object { $_.CommandLine -match '${escapedName}' -and $_.CommandLine -notmatch 'publish-local\\.mjs' }`,
      "| Select-Object -ExpandProperty ProcessId",
    ].join(" ");
    const res = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psCommand],
      { encoding: "utf8", timeout: 5000 },
    );
    if (res.status !== 0 || !res.stdout) return [];
    return res.stdout
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
  } catch {
    return [];
  }
}

function cleanupLeftoverTempDirs(globalRoot, pkgName) {
  const lockedDirs = [];
  if (!globalRoot || !fs.existsSync(globalRoot)) return lockedDirs;
  const prefix = `.${pkgName}-`;
  for (const entry of fs.readdirSync(globalRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const dirPath = path.join(globalRoot, entry.name);
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
    } catch {
      lockedDirs.push(dirPath);
    }
  }
  return lockedDirs;
}

function reportPostActionNotices(pkgName, exitStatus) {
  const globalRoot = getGlobalRoot();
  const lockedDirs = cleanupLeftoverTempDirs(globalRoot, pkgName);
  const runningPids = findRunningPackagePids(pkgName);
  const pidInfo =
    runningPids.length > 0 ? ` (PIDs: ${runningPids.join(", ")})` : "";

  if (exitStatus !== 0) {
    console.error(`\nError: install failed (exit code ${exitStatus}).`);
    if (runningPids.length > 0 || lockedDirs.length > 0) {
      console.error(
        `Why: Running \`${pkgName}\` process(es)${pidInfo} may be locking native files (e.g. impit-node.*.node) on Windows.`,
      );
    }
    process.exit(exitStatus);
  }

  if (lockedDirs.length > 0 || runningPids.length > 0) {
    console.log(
      `\nNote: Running \`${pkgName}\` process(es) detected${pidInfo}. Restart your IDE / MCP client(s) to load the updated version.`,
    );
  }
}

const packOnly = process.argv.includes("--pack-only");
const pkg = readPackageJson();

if (packOnly) {
  cleanBuild();
  const info = packTo(ROOT_DIR);
  console.log(`\nPacked: ${info.tarballPath}`);
  console.log(`Test globally with: npm install -g "${info.tarballPath}"`);
} else {
  cleanBuild();
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "notebook-assistant-pack-"),
  );
  try {
    const info = packTo(tmpDir);
    console.log(
      `Installing ${pkg.name}@${pkg.version} globally from ${info.filename}...`,
    );
    const installRes = runNpm(["install", "-g", info.tarballPath], {
      allowFailure: true,
    });
    reportPostActionNotices(pkg.name, installRes.status ?? 1);
    console.log(`Published ${pkg.name}@${pkg.version} globally.`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
