const SENSITIVE_HEADER_NAMES = new Set([
  "cookie",
  "set-cookie",
  "authorization",
  "x-server-token",
  "proxy-authorization",
]);

const SENSITIVE_OBJECT_KEYS = new Set([
  "at",
  "snlm0e",
  "gaiaid",
  "s06grb",
  "servertoken",
  "pi9wob",
  "cookie",
  "set-cookie",
  "authorization",
  "x-server-token",
]);

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function redactCookieListValue(rawValue) {
  if (typeof rawValue !== "string" || rawValue.trim().length === 0) {
    return "[REDACTED_COOKIE]";
  }
  const parts = rawValue.split(";");
  const redactedParts = [];
  let matchedPair = false;
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx > 0) {
      matchedPair = true;
      const name = trimmed.slice(0, eqIdx).trim();
      redactedParts.push(`${name}=[REDACTED_COOKIE]`);
    } else {
      redactedParts.push("[REDACTED_COOKIE]");
    }
  }
  return matchedPair ? redactedParts.join("; ") : "[REDACTED_COOKIE]";
}

function redactSetCookieValue(rawValue) {
  if (typeof rawValue !== "string" || rawValue.trim().length === 0) {
    return "[REDACTED_COOKIE]";
  }
  const semiIdx = rawValue.indexOf(";");
  const firstPart = semiIdx === -1 ? rawValue : rawValue.slice(0, semiIdx);
  const attrsPart = semiIdx === -1 ? "" : rawValue.slice(semiIdx);
  const eqIdx = firstPart.indexOf("=");
  if (eqIdx <= 0) {
    return `[REDACTED_COOKIE]${attrsPart}`;
  }
  const cookieName = firstPart.slice(0, eqIdx).trim();
  return `${cookieName}=[REDACTED_COOKIE]${attrsPart}`;
}

function headerPlaceholder(lowerName, rawValue = "") {
  if (lowerName === "cookie") return redactCookieListValue(rawValue);
  if (lowerName === "set-cookie") return redactSetCookieValue(rawValue);
  if (lowerName === "authorization" || lowerName === "proxy-authorization") {
    return "[REDACTED_AUTHORIZATION]";
  }
  if (lowerName === "x-server-token") return "[REDACTED_SERVER_TOKEN]";
  return "[REDACTED_SECRET]";
}

export function collectSecretsFromWiz(wizRaw, resolvedWiz = null) {
  const secrets = new Set();
  const add = (v) => {
    if (typeof v === "string" && v.trim().length >= 6) {
      secrets.add(v.trim());
    }
  };
  if (wizRaw && typeof wizRaw === "object") {
    add(wizRaw.SNlM0e);
    add(wizRaw.S06Grb);
    add(wizRaw.PI9WOb);
    for (const [k, v] of Object.entries(wizRaw)) {
      const kl = k.toLowerCase();
      if (
        (kl === "at" || kl === "gaiaid" || kl === "servertoken") &&
        typeof v === "string"
      ) {
        add(v);
      }
    }
  }
  if (resolvedWiz && typeof resolvedWiz === "object") {
    add(resolvedWiz.at);
    add(resolvedWiz.gaiaId);
    add(resolvedWiz.serverToken);
  }
  return [...secrets];
}

export function redactString(text, extraSecrets = []) {
  if (typeof text !== "string" || text.length === 0) return text;
  let out = text;

  out = out.replace(
    /\bSAPISID(?:1P|3P)?HASH\s+[0-9]+_[0-9a-fA-F]+(?:\s+SAPISID(?:1P|3P)?HASH\s+[0-9]+_[0-9a-fA-F]+)*/g,
    "[REDACTED_SAPISIDHASH]",
  );

  out = out.replace(
    /(^|[\r\n])(Authorization|Proxy-Authorization|X-Server-Token|Cookie|Set-Cookie)\s*:\s*([^\r\n]+)/gi,
    (_m, prefix, name, val) =>
      `${prefix}${name}:${headerPlaceholder(name.toLowerCase(), val)}`,
  );

  out = out.replace(/(^|[?&])at=([^&\s"'<>]+)/g, "$1at=[REDACTED_AT]");

  out = out.replace(
    /"(SNlM0e|S06Grb|PI9WOb|gaiaId)"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g,
    (_m, key) => {
      const tag =
        key === "SNlM0e"
          ? "AT"
          : key === "PI9WOb"
            ? "SERVER_TOKEN"
            : "GAIA_ID";
      return `"${key}":"[REDACTED_${tag}]"`;
    },
  );

  for (const secret of extraSecrets) {
    if (typeof secret !== "string" || secret.length < 6) continue;
    if (out.includes(secret)) {
      out = out.replace(
        new RegExp(escapeRegExp(secret), "g"),
        "[REDACTED_SECRET]",
      );
    }
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret && encoded.length >= 6 && out.includes(encoded)) {
      out = out.replace(
        new RegExp(escapeRegExp(encoded), "g"),
        "[REDACTED_SECRET]",
      );
    }
  }

  return out;
}

export function redactUrl(rawUrl, extraSecrets = []) {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) return rawUrl;
  try {
    const u = new URL(rawUrl);
    if (u.searchParams.has("$httpHeaders")) {
      const hh = u.searchParams.get("$httpHeaders") ?? "";
      u.searchParams.set("$httpHeaders", redactString(hh, extraSecrets));
    }
    if (u.searchParams.has("at")) {
      u.searchParams.set("at", "[REDACTED_AT]");
    }
    return redactString(u.toString(), extraSecrets);
  } catch {
    return redactString(rawUrl, extraSecrets);
  }
}

export function redactHeaders(headers, extraSecrets = []) {
  if (!headers) return headers;
  if (Array.isArray(headers)) {
    return headers.map((h) => {
      if (!h || typeof h !== "object") return h;
      const name = String(h.name ?? "");
      const lower = name.toLowerCase();
      if (SENSITIVE_HEADER_NAMES.has(lower)) {
        return {
          ...h,
          value: headerPlaceholder(
            lower,
            typeof h.value === "string" ? h.value : "",
          ),
        };
      }
      return {
        ...h,
        value:
          typeof h.value === "string"
            ? redactString(h.value, extraSecrets)
            : h.value,
      };
    });
  }
  if (typeof headers === "object") {
    const out = {};
    for (const [k, v] of Object.entries(headers)) {
      const lower = k.toLowerCase();
      if (SENSITIVE_HEADER_NAMES.has(lower)) {
        out[k] = headerPlaceholder(lower, typeof v === "string" ? v : "");
      } else if (typeof v === "string") {
        out[k] = redactString(v, extraSecrets);
      } else {
        out[k] = v;
      }
    }
    return out;
  }
  return headers;
}

export function redactObject(value, extraSecrets = [], seen = new WeakSet()) {
  if (value == null) return value;
  if (typeof value === "string") return redactString(value, extraSecrets);
  if (typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactObject(item, extraSecrets, seen));
    }

    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const lower = k.toLowerCase();
      if (
        (lower === "headers" ||
          lower === "requestheaders" ||
          lower === "responseheaders") &&
        (Array.isArray(v) || (v && typeof v === "object"))
      ) {
        out[k] = redactHeaders(v, extraSecrets);
        continue;
      }
      if (lower === "cookies" && Array.isArray(v)) {
        out[k] = v.map((c) =>
          c && typeof c === "object"
            ? { ...c, value: "[REDACTED_COOKIE]" }
            : "[REDACTED_COOKIE]",
        );
        continue;
      }
      if (lower === "url" && typeof v === "string") {
        out[k] = redactUrl(v, extraSecrets);
        continue;
      }
      if (SENSITIVE_OBJECT_KEYS.has(lower) && typeof v === "string") {
        out[k] = lower === "at" || lower === "snlm0e"
          ? "[REDACTED_AT]"
          : "[REDACTED_SECRET]";
        continue;
      }
      out[k] = redactObject(v, extraSecrets, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}
