import crypto from "node:crypto";
import { CookieStore } from "./cookie-store.js";

function sha1Hex(input: string): string {
  return crypto.createHash("sha1").update(input, "utf8").digest("hex");
}

function makeHashToken(
  scheme: string,
  secret: string,
  origin: string,
  timestampSec: number,
): string {
  const digest = sha1Hex(`${timestampSec} ${secret} ${origin}`);
  return `${scheme} ${timestampSec}_${digest}`;
}

/**
 * Generates Google's `SAPISIDHASH` / `SAPISID1PHASH` / `SAPISID3PHASH`
 * Authorization header from the session cookies and request origin.
 */
export function buildGoogleAuthorizationHeader(
  cookies: CookieStore,
  origin = "https://notebooklm.google.com",
  timestampSec = Math.floor(Date.now() / 1000),
): string | null {
  const sapisid =
    cookies.getCookieValue("SAPISID") ||
    cookies.getCookieValue("__Secure-3PAPISID");
  const oneP = cookies.getCookieValue("__Secure-1PAPISID");
  const threeP = cookies.getCookieValue("__Secure-3PAPISID");

  const tokens: string[] = [];
  if (sapisid) {
    tokens.push(makeHashToken("SAPISIDHASH", sapisid, origin, timestampSec));
  }
  if (oneP) {
    tokens.push(makeHashToken("SAPISID1PHASH", oneP, origin, timestampSec));
  }
  if (threeP) {
    tokens.push(makeHashToken("SAPISID3PHASH", threeP, origin, timestampSec));
  }

  return tokens.length > 0 ? tokens.join(" ") : null;
}
