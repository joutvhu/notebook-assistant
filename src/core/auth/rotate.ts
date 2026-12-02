import { BrowserHttpClient } from "../transport/http-client.js";
import { withFileLock } from "../transport/lock.js";
import { CookieStore } from "./cookie-store.js";

export interface RotateResult {
  rotated: boolean;
  status: number;
  updatedCookieNames: string[];
}

const PROACTIVE_ROTATE_INTERVAL_MS = 9 * 60 * 1000;
const RTS_REFRESH_LEAD_SEC = 60;

/**
 * Returns true when the stored session has master cookies (`__Secure-1PSID` or
 * `SID` + `SAPISID`) and either `__Secure-1PSIDRTS` (10-minute rotation token)
 * is missing/expiring within 60s or the cookie store hasn't been updated in >9m.
 */
export function shouldProactivelyRotate(
  cookies: CookieStore,
  nowMs = Date.now(),
): boolean {
  const summary = cookies.summarize();
  if ((!summary.hasPsid && !summary.hasSid) || !summary.hasSapisid) {
    return false;
  }

  const rts = cookies.getCookieEntry("__Secure-1PSIDRTS");
  if (rts?.expires && rts.expires > 0) {
    const nowSec = Math.floor(nowMs / 1000);
    return rts.expires - nowSec <= RTS_REFRESH_LEAD_SEC;
  }

  const mtimeMs = cookies.getFileMtimeMs();
  if (mtimeMs > 0) {
    return nowMs - mtimeMs >= PROACTIVE_ROTATE_INTERVAL_MS;
  }
  return false;
}

/**
 * Calls Google's cookie rotation endpoint under an exclusive file lock to keep
 * `__Secure-1PSIDTS` fresh across concurrent agent invocations.
 * BrowserHttpClient sends only cookies matching `accounts.google.com`,
 * naturally excluding host-scoped `OSID` cookies on `notebooklm.google.com`.
 */
export async function rotateGoogleCookies(
  cookies: CookieStore,
  http: BrowserHttpClient,
  options: { ifDueOnly?: boolean } = {},
): Promise<RotateResult> {
  return withFileLock("rotate-cookies", async () => {
    cookies.reload();
    if (options.ifDueOnly && !shouldProactivelyRotate(cookies)) {
      return {
        rotated: false,
        status: 200,
        updatedCookieNames: [],
      };
    }

    const bodies = ['[658,"0"]', '[0,"-0000000000000000000"]'];
    let lastStatus = 0;

    for (const body of bodies) {
      const res = await http.request("https://accounts.google.com/RotateCookies", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://accounts.google.com",
          referer:
            "https://accounts.google.com/RotateCookiesPage?og_pid=658&rot=3&origin=https%3A%2F%2Fnotebooklm.google.com&exp_id=0",
        },
        body,
        timeoutMs: 15_000,
      });
      lastStatus = res.status;

      const setCookies =
        typeof res.headers.getSetCookie === "function"
          ? res.headers.getSetCookie()
          : [];
      const updatedCookieNames = setCookies
        .map((s) => s.split("=")[0]?.trim())
        .filter((s): s is string => Boolean(s));

      await res.text().catch(() => {});

      if (res.status === 401 || res.status === 403) {
        return {
          rotated: false,
          status: res.status,
          updatedCookieNames: [],
        };
      }

      if (res.ok && updatedCookieNames.length > 0) {
        return {
          rotated: true,
          status: res.status,
          updatedCookieNames,
        };
      }
      if (res.ok && body === bodies[bodies.length - 1]) {
        return {
          rotated: true,
          status: res.status,
          updatedCookieNames,
        };
      }
    }

    return {
      rotated: false,
      status: lastStatus,
      updatedCookieNames: [],
    };
  });
}
