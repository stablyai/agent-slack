import { expect, test } from "bun:test";
import { createCipheriv, pbkdf2Sync } from "node:crypto";
import { decryptSlackCookieWithSafeStorage } from "../src/auth/desktop-crypto.ts";
import type { SecretLookup } from "../src/auth/safe-storage.ts";

const COOKIE = "xoxd-example%2Bcookie";

function encryptCookie(input: { password: string; iterations: number }): Buffer {
  const key = pbkdf2Sync(input.password, "saltysalt", input.iterations, 16, "sha1");
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
  return Buffer.concat([cipher.update(COOKIE, "utf8"), cipher.final()]);
}

function fakeKeychain(items: Record<string, string>) {
  const queried: string[] = [];
  const read = (lookup: SecretLookup): string | null => {
    const service = lookup.args[lookup.args.indexOf("-s") + 1]!;
    const accountIdx = lookup.args.indexOf("-a");
    const key = accountIdx === -1 ? service : `${service}/${lookup.args[accountIdx + 1]}`;
    queried.push(key);
    return items[key] ?? null;
  };
  return { read, queried };
}

test("macOS stops at the Slack key and never reads browser keychain items", () => {
  const keychain = fakeKeychain({
    "Slack Safe Storage/Slack Key": "slack-pass",
    "Chrome Safe Storage": "chrome-pass",
  });
  const cookie = decryptSlackCookieWithSafeStorage({
    data: encryptCookie({ password: "slack-pass", iterations: 1003 }),
    prefix: "v10",
    platform: "darwin",
    readSecret: keychain.read,
  });
  expect(cookie).toBe("xoxd-example+cookie");
  expect(keychain.queried).toEqual(["Slack Safe Storage/Slack Key"]);
});

test("macOS skips a Slack key that does not decrypt and tries the next Slack entry", () => {
  const keychain = fakeKeychain({
    "Slack Safe Storage/Slack Key": "stale-pass",
    "Slack Safe Storage/Slack App Store Key": "app-store-pass",
    "Chrome Safe Storage": "chrome-pass",
  });
  const cookie = decryptSlackCookieWithSafeStorage({
    data: encryptCookie({ password: "app-store-pass", iterations: 1003 }),
    prefix: "v10",
    platform: "darwin",
    readSecret: keychain.read,
  });
  expect(cookie).toBe("xoxd-example+cookie");
  expect(keychain.queried).toEqual([
    "Slack Safe Storage/Slack Key",
    "Slack Safe Storage/Slack App Store Key",
  ]);
});

test("macOS reaches the Chrome entry only when no Slack entry works", () => {
  const keychain = fakeKeychain({ "Chrome Safe Storage": "chrome-pass" });
  const cookie = decryptSlackCookieWithSafeStorage({
    data: encryptCookie({ password: "chrome-pass", iterations: 1003 }),
    prefix: "v10",
    platform: "darwin",
    readSecret: keychain.read,
  });
  expect(cookie).toBe("xoxd-example+cookie");
  expect(keychain.queried).toEqual([
    "Slack Safe Storage/Slack Key",
    "Slack Safe Storage/Slack App Store Key",
    "Slack Safe Storage",
    "Chrome Safe Storage",
  ]);
});

test("macOS reports a missing keychain password", () => {
  const keychain = fakeKeychain({});
  expect(() =>
    decryptSlackCookieWithSafeStorage({
      data: encryptCookie({ password: "unused", iterations: 1003 }),
      prefix: "v10",
      platform: "darwin",
      readSecret: keychain.read,
    }),
  ).toThrow("Could not read Safe Storage password from desktop keychain.");
  expect(keychain.queried).toHaveLength(5);
});

test("Linux falls back to the built-in Chromium password", () => {
  const keychain = fakeKeychain({});
  const cookie = decryptSlackCookieWithSafeStorage({
    data: encryptCookie({ password: "peanuts", iterations: 1 }),
    prefix: "v10",
    platform: "linux",
    readSecret: keychain.read,
  });
  expect(cookie).toBe("xoxd-example+cookie");
});
