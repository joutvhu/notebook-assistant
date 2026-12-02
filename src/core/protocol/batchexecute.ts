import { BrowserHttpClient } from "../transport/http-client.js";
import { SchemaRegistry } from "./schema-sync.js";
import { AuthRequiredError, WizBootstrapData } from "./wiz-bootstrap.js";

export const NOTEBOOKLM_BASE_URL = "https://notebooklm.google.com";

export class ProtocolDriftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolDriftError";
  }
}

export class NotebookRpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "NotebookRpcError";
  }
}

export function stripAntiXssiPrefix(raw: string): string {
  if (raw.startsWith(")]}'\r\n")) return raw.slice(6);
  if (raw.startsWith(")]}'\n")) return raw.slice(5);
  if (raw.startsWith(")]}'")) return raw.slice(4);
  return raw;
}

/**
 * Parses Google `batchexecute` (`rt=c`) length-prefixed JSON chunk responses.
 */
export function parseBatchExecuteChunks(rawText: string): unknown[] {
  const clean = stripAntiXssiPrefix(rawText);
  const lines = clean.split(/\r?\n/);
  const chunks: unknown[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]?.trim() ?? "";
    if (!line) {
      i += 1;
      continue;
    }

    if (/^\d+$/.test(line)) {
      i += 1;
      if (i < lines.length) {
        const payloadLine = lines[i]?.trim();
        if (payloadLine) {
          try {
            chunks.push(JSON.parse(payloadLine));
          } catch {
            // ignore non-JSON chunk
          }
        }
      }
      i += 1;
    } else {
      try {
        chunks.push(JSON.parse(line));
      } catch {
        // ignore non-JSON line
      }
      i += 1;
    }
  }

  return chunks;
}

export function extractWrbFrResult(
  chunks: unknown[],
  rpcId: string,
): unknown {
  for (const chunk of chunks) {
    if (!Array.isArray(chunk)) continue;
    for (const item of chunk) {
      if (!Array.isArray(item) || item.length < 3) continue;
      if (item[0] !== "wrb.fr" || item[1] !== rpcId) continue;

      const errArr = item[5];
      if (Array.isArray(errArr) && errArr.length > 0) {
        const code =
          typeof errArr[0] === "number"
            ? errArr[0]
            : typeof errArr[0] === "string" && /^\d+$/.test(errArr[0])
              ? Number(errArr[0])
              : undefined;
        if (code === 16) {
          throw new AuthRequiredError(
            "NotebookLM RPC error 16: Google session authentication expired.",
          );
        }
        if (code !== undefined) {
          throw new NotebookRpcError(
            code,
            `NotebookLM RPC ${rpcId} failed with error code ${code}`,
          );
        }
      }

      const resultStr = item[2];
      if (typeof resultStr === "string") {
        try {
          return JSON.parse(resultStr);
        } catch {
          return resultStr;
        }
      }
      return resultStr;
    }
  }
  return null;
}

export function buildBatchExecuteBody(
  rpcId: string,
  params: unknown[],
  atToken?: string,
): string {
  const fReq = JSON.stringify([[[rpcId, JSON.stringify(params), null, "generic"]]]);
  const parts = [`f.req=${encodeURIComponent(fReq)}`];
  if (atToken) {
    parts.push(`at=${encodeURIComponent(atToken)}`);
  }
  return `${parts.join("&")}&`;
}

export function buildBatchExecuteUrl(
  schema: SchemaRegistry,
  wiz: WizBootstrapData,
  rpcId: string,
  sourcePath = "/",
): string {
  const params = new URLSearchParams({
    rpcids: rpcId,
    "source-path": sourcePath,
    bl: wiz.buildLabel,
    hl: wiz.locale || "en",
    rt: "c",
  });
  if (wiz.fSid) {
    params.set("f.sid", wiz.fSid);
  }
  if (wiz.accountIndex > 0) {
    params.set("authuser", String(wiz.accountIndex));
  }
  return `${NOTEBOOKLM_BASE_URL}${schema.getBatchExecutePath()}?${params.toString()}`;
}

export async function callNotebookRpc(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  schema: SchemaRegistry,
  methodName: string,
  params: unknown[],
  options: {
    sourcePath?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<unknown> {
  const rpcId = schema.getRpcId(methodName);
  const url = buildBatchExecuteUrl(
    schema,
    wiz,
    rpcId,
    options.sourcePath ?? "/",
  );
  const body = buildBatchExecuteBody(rpcId, params, wiz.at);

  const res = await http.request(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
      origin: NOTEBOOKLM_BASE_URL,
      referer: `${NOTEBOOKLM_BASE_URL}/`,
      "x-same-domain": "1",
    },
    body,
    timeoutMs: options.timeoutMs ?? 30_000,
    signal: options.signal,
  });

  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel().catch(() => {});
    res.dispose();
    throw new AuthRequiredError(
      `NotebookLM RPC ${methodName} rejected with HTTP ${res.status}.`,
    );
  }

  if (res.status === 404 || res.status === 400) {
    const errBody = await res.text().catch(() => "");
    throw new ProtocolDriftError(
      `NotebookLM RPC ${methodName} (${rpcId}) returned HTTP ${res.status}: ${errBody.slice(0, 200)}`,
    );
  }

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new Error(
      `NotebookLM RPC ${methodName} failed with HTTP ${res.status}: ${errBody.slice(0, 200)}`,
    );
  }

  const rawText = await res.text();
  if (
    rawText.includes("accounts.google.com/ServiceLogin") ||
    rawText.includes("accounts.google.com/v3/signin")
  ) {
    throw new AuthRequiredError(
      "NotebookLM RPC redirected to Google Sign-In (session expired).",
    );
  }

  const chunks = parseBatchExecuteChunks(rawText);
  return extractWrbFrResult(chunks, rpcId);
}
