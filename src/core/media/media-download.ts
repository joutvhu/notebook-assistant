import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { BrowserHttpClient } from "../transport/http-client.js";

export interface ArtifactDownloadResult {
  localPath: string;
  byteSize: number;
  mimeType: string;
  localPaths?: string[];
  downloads?: ArtifactDownloadResult[];
}

export function inferExtensionFromMime(mimeType: string, artifactType?: string): string {
  const m = mimeType.toLowerCase();
  if (m.includes("audio/mpeg")) return ".mp3";
  if (m.includes("audio/wav")) return ".wav";
  if (m.includes("audio/mp4") || m.includes("audio/x-m4a")) return ".m4a";
  if (m.includes("video/mp4")) return ".mp4";
  if (m.includes("video/webm")) return ".webm";
  if (m.includes("image/png")) return ".png";
  if (m.includes("image/jpeg")) return ".jpg";
  if (m.includes("image/webp")) return ".webp";
  if (m.includes("application/pdf")) return ".pdf";
  if (m.includes("text/html")) return ".html";
  if (m.includes("application/json")) return ".json";
  if (m.includes("text/markdown")) return ".md";
  if (m.includes("text/plain")) return ".txt";

  switch (artifactType) {
    case "audio":
      return ".m4a";
    case "video":
      return ".mp4";
    case "infographic":
      return ".png";
    case "slide_deck":
      return ".pdf";
    case "report":
    case "data_table":
      return ".md";
    case "quiz":
    case "flashcards":
      return ".html";
    case "mind_map":
      return ".json";
    default:
      return ".bin";
  }
}

export async function downloadNotebookMediaUrl(
  http: BrowserHttpClient,
  rawUrl: string,
  outputPath: string,
  options: {
    timeoutMs?: number;
    maxHops?: number;
    artifactType?: string;
    signal?: AbortSignal;
  } = {},
): Promise<ArtifactDownloadResult> {
  const timeoutMs = options.timeoutMs ?? 180_000;
  const maxHops = options.maxHops ?? 8;
  let currentUrl = rawUrl;

  for (let hop = 0; hop < maxHops; hop += 1) {
    const res = await http.request(currentUrl, {
      method: "GET",
      headers: {
        accept: "*/*",
        referer: "https://notebook.google.com/",
        origin: "https://notebook.google.com",
      },
      redirect: "manual",
      timeoutMs,
      signal: options.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      res.dispose();
      const location = res.headers.get("location");
      if (!location) {
        throw new Error(
          `Media download redirect (${res.status}) missing Location header at ${currentUrl}`,
        );
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    if (!res.ok) {
      const preview = await res.text().catch(() => "");
      throw new Error(
        `Media download failed (HTTP ${res.status}) at ${currentUrl}: ${preview.slice(0, 200)}`,
      );
    }

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    const bytes = await res.bytes();

    if (contentType.startsWith("text/plain") && bytes.length < 4096) {
      const nextText = Buffer.from(bytes).toString("utf8").trim();
      if (/^https?:\/\//i.test(nextText)) {
        currentUrl = nextText;
        continue;
      }
    }

    if (contentType.startsWith("text/html")) {
      const preview = Buffer.from(bytes.subarray(0, 200)).toString("utf8");
      throw new Error(
        `Media download returned HTML instead of media bytes at ${currentUrl}: ${preview}`,
      );
    }

    const mimeType =
      contentType.split(";")[0]?.trim() || "application/octet-stream";
    let resolvedPath = path.resolve(outputPath);
    if (!path.extname(resolvedPath)) {
      resolvedPath += inferExtensionFromMime(mimeType, options.artifactType);
    }
    await mkdir(path.dirname(resolvedPath), { recursive: true });
    await writeFile(resolvedPath, bytes);

    return {
      localPath: resolvedPath,
      byteSize: bytes.byteLength,
      mimeType,
    };
  }

  throw new Error(
    `Media download exceeded ${maxHops} redirect hops starting from ${rawUrl}`,
  );
}

export async function writeTextArtifactFile(
  outputPath: string,
  content: string,
  mimeType: string,
): Promise<ArtifactDownloadResult> {
  const resolved = path.resolve(outputPath);
  const buf = Buffer.from(content, "utf8");
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, buf);
  return {
    localPath: resolved,
    byteSize: buf.byteLength,
    mimeType,
  };
}
