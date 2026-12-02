import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CookieStore,
  LocalNotebookStore,
  parseCookieImport,
} from "../dist/index.js";

test("CookieStore encrypts/decrypts cookies and isolates host-scoped cookies from accounts.google.com", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-cookie-test-"));
  const prevHome = process.env.NOTEBOOK_ASSISTANT_HOME;
  process.env.NOTEBOOK_ASSISTANT_HOME = tmpDir;

  try {
    const cookiesPath = path.join(tmpDir, "cookies.enc.json");
    const keyPath = path.join(tmpDir, "master.key");
    const store = new CookieStore(cookiesPath, keyPath);

    store.replaceAll([
      {
        name: "__Secure-1PSID",
        value: "psid-value-1234567890",
        domain: ".google.com",
        path: "/",
        secure: true,
        httpOnly: true,
      },
      {
        name: "SAPISID",
        value: "sapisid-value-123456",
        domain: ".google.com",
        path: "/",
        secure: true,
      },
      {
        name: "OSID",
        value: "host-only-osid-secret",
        domain: "notebooklm.google.com",
        path: "/",
        secure: true,
        httpOnly: true,
      },
    ]);

    const rawCiphertext = fs.readFileSync(cookiesPath, "utf8");
    assert.equal(rawCiphertext.includes("psid-value-1234567890"), false);

    const reloaded = new CookieStore(cookiesPath, keyPath);
    const nbHeader = reloaded.getCookieHeader("https://notebooklm.google.com/");
    assert.match(nbHeader, /__Secure-1PSID=psid-value-1234567890/);
    assert.match(nbHeader, /OSID=host-only-osid-secret/);

    const accountsHeader = reloaded.getCookieHeader(
      "https://accounts.google.com/RotateCookies",
    );
    assert.match(accountsHeader, /__Secure-1PSID=psid-value-1234567890/);
    assert.equal(accountsHeader.includes("OSID="), false);
  } finally {
    if (prevHome === undefined) delete process.env.NOTEBOOK_ASSISTANT_HOME;
    else process.env.NOTEBOOK_ASSISTANT_HOME = prevHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseCookieImport parses JSON, Netscape cookies.txt, and raw Cookie header", () => {
  const fromJson = parseCookieImport(
    JSON.stringify([{ name: "SID", value: "abc", domain: ".google.com" }]),
  );
  assert.equal(fromJson.length, 1);
  assert.equal(fromJson[0]?.name, "SID");

  const netscape = [
    "# Netscape HTTP Cookie File",
    "#HttpOnly_.google.com\tTRUE\t/\tTRUE\t1893456000\t__Secure-1PSID\txyz",
    ".example.com\tTRUE\t/\tTRUE\t1893456000\tIGNORE\t123",
  ].join("\n");
  const fromNetscape = parseCookieImport(netscape);
  assert.equal(fromNetscape.length, 1);
  assert.equal(fromNetscape[0]?.name, "__Secure-1PSID");
  assert.equal(fromNetscape[0]?.httpOnly, true);

  const fromHeader = parseCookieImport("Cookie: SID=111; SAPISID=222");
  assert.equal(fromHeader.length, 2);
  assert.equal(fromHeader[1]?.name, "SAPISID");
});

test("LocalNotebookStore resolves aliases uniquely", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nb-store-test-"));
  const prevHome = process.env.NOTEBOOK_ASSISTANT_HOME;
  process.env.NOTEBOOK_ASSISTANT_HOME = tmpDir;

  try {
    const store = new LocalNotebookStore(
      path.join(tmpDir, "notebooks.json"),
      "test-nb-store",
    );
    await store.upsert({
      notebookId: "nb-uuid-1",
      title: "First",
      alias: "research",
    });
    await store.upsert({
      notebookId: "nb-uuid-2",
      title: "Second",
      alias: "research",
    });

    assert.equal(store.resolveNotebookId("research"), "nb-uuid-2");
    assert.equal(store.get("nb-uuid-1")?.alias, undefined);

    await store.upsert({
      notebookId: "nb-uuid-1",
      lastConversationId: "conv-123",
    });
    assert.equal(store.get("nb-uuid-1")?.lastConversationId, "conv-123");
    await store.upsert({
      notebookId: "nb-uuid-1",
      lastConversationId: null,
    });
    assert.equal(store.get("nb-uuid-1")?.lastConversationId, undefined);

    assert.equal(await store.remove("nb-uuid-2"), true);
    assert.equal(store.resolveNotebookId("research"), "research");
  } finally {
    if (prevHome === undefined) delete process.env.NOTEBOOK_ASSISTANT_HOME;
    else process.env.NOTEBOOK_ASSISTANT_HOME = prevHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
