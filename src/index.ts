#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "./cli/index.js";

export * from "./core/auth/cookie-store.js";
export * from "./core/auth/cdp-browser.js";
export * from "./core/auth/rotate.js";
export * from "./core/auth/sapisid.js";
export * from "./core/client.js";
export * from "./core/config/paths.js";
export * from "./core/media/media-download.js";
export * from "./core/protocol/batchexecute.js";
export * from "./core/protocol/notebook-rpc.js";
export * from "./core/protocol/schema-sync.js";
export * from "./core/protocol/wiz-bootstrap.js";
export * from "./core/sessions/local-store.js";
export * from "./core/transport/http-client.js";
export * from "./core/transport/lock.js";
export * from "./mcp/format.js";
export * from "./mcp/server.js";
export * from "./cli/index.js";

function isMainEntry(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  const selfPath = fileURLToPath(import.meta.url);
  try {
    return fs.realpathSync(entryArg) === fs.realpathSync(selfPath);
  } catch {
    return path.resolve(entryArg) === path.resolve(selfPath);
  }
}

if (isMainEntry()) {
  runCli().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
