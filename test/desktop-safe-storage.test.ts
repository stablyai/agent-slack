import { expect, test } from "bun:test";
import { createCipheriv, pbkdf2Sync } from "node:crypto";
import { decryptSlackCookieWithSafeStorage } from "../src/auth/desktop-crypto.ts";
import { getKeychainTimeoutMs } from "../src/auth/keychain.ts";
import {
  commandSecretReader,
  KeychainTimeoutError,
  type SecretLookup,
} from "../src/auth/safe-storage.ts";
import { withEnvironment } from "./helpers/environment.ts";

const COOKIE = "xoxd-example%2Bcookie";

function encryptCookie(input: { password: string; iterations: number }): Buffer {
  const key = pbkdf2Sync(input.password, "saltysalt", input.iterations, 16, "sha1");
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
  return Buffer.concat([cipher.update(COOKIE, "utf8"), cipher.final()]);
}

function fakeKeychain(items: Record<string, string>, options: { timesOut?: string[] } = {}) {
  const queried: string[] = [];
  const read = (lookup: SecretLookup): string | null => {
    const service = lookup.args[lookup.args.indexOf("-s") + 1]!;
    const accountIdx = lookup.args.indexOf("-a");
    const key = accountIdx === -1 ? service : `${service}/${lookup.args[accountIdx + 1]}`;
    queried.push(key);
    if (options.timesOut?.includes(key)) {
      throw new KeychainTimeoutError({ label: lookup.label, timeoutMs: 3000 });
    }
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

test("a keychain read that outlives the timeout names AGENT_SLACK_KEYCHAIN_TIMEOUT_MS", () => {
  const read = commandSecretReader(50);
  expect(() => read({ label: "Slack Safe Storage", command: "sleep", args: ["5"] })).toThrow(
    'Timed out after 50ms reading "Slack Safe Storage" from the keychain. If macOS showed a keychain or administrator password prompt, answer it sooner or set AGENT_SLACK_KEYCHAIN_TIMEOUT_MS to allow more time, then retry.',
  );
});

test("macOS stops at a timed-out Slack entry instead of prompting for more items", () => {
  const keychain = fakeKeychain(
    { "Chrome Safe Storage": "chrome-pass" },
    { timesOut: ["Slack Safe Storage/Slack Key"] },
  );
  expect(() =>
    decryptSlackCookieWithSafeStorage({
      data: encryptCookie({ password: "chrome-pass", iterations: 1003 }),
      prefix: "v10",
      platform: "darwin",
      readSecret: keychain.read,
    }),
  ).toThrow(KeychainTimeoutError);
  expect(keychain.queried).toEqual(["Slack Safe Storage/Slack Key"]);
});

test("Linux still tries built-in passwords after a keyring timeout", () => {
  const read = (lookup: SecretLookup): string | null => {
    throw new KeychainTimeoutError({ label: lookup.label, timeoutMs: 3000 });
  };
  const cookie = decryptSlackCookieWithSafeStorage({
    data: encryptCookie({ password: "peanuts", iterations: 1 }),
    prefix: "v10",
    platform: "linux",
    readSecret: read,
  });
  expect(cookie).toBe("xoxd-example+cookie");
});

test("interactive imports wait longer for the keychain unless overridden", async () => {
  await withEnvironment({ AGENT_SLACK_KEYCHAIN_TIMEOUT_MS: undefined }, () => {
    expect(getKeychainTimeoutMs()).toBe(3_000);
    expect(getKeychainTimeoutMs({ interactive: true })).toBe(120_000);
  });
  await withEnvironment({ AGENT_SLACK_KEYCHAIN_TIMEOUT_MS: "45000" }, () => {
    expect(getKeychainTimeoutMs()).toBe(45_000);
    expect(getKeychainTimeoutMs({ interactive: true })).toBe(45_000);
  });
});
