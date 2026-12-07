import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createDecipheriv, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord } from "../lib/object-type-guards.ts";
import { tryDecryptXoxdCookie } from "./chromium-cookie.ts";
import {
  firstWorkingSafeStoragePassword,
  macosKeychainLookup,
  type SafeStorageCandidate,
  type SecretReader,
} from "./safe-storage.ts";

export function slackSafeStorageCandidates(input: {
  prefix: string;
  platform: NodeJS.Platform;
}): SafeStorageCandidate[] {
  if (input.platform === "darwin") {
    // Electron ("Slack Key") and Mac App Store ("Slack App Store Key") builds
    // store separate Safe Storage passwords under the same service name.
    // Query each known account explicitly, then fall back to a service-only
    // lookup to catch unknown account names; browser keys come last.
    return [
      { service: "Slack Safe Storage", account: "Slack Key" },
      { service: "Slack Safe Storage", account: "Slack App Store Key" },
      { service: "Slack Safe Storage" },
      { service: "Chrome Safe Storage" },
      { service: "Chromium Safe Storage" },
    ].map((query) => ({ lookup: macosKeychainLookup(query) }));
  }

  if (input.platform === "linux") {
    const candidates: SafeStorageCandidate[] = [
      ["application", "com.slack.Slack"],
      ["application", "Slack"],
      ["application", "slack"],
      ["service", "Slack Safe Storage"],
    ].map((pair) => ({
      lookup: {
        label: `secret-tool ${pair.join(" ")}`,
        command: "secret-tool",
        args: ["lookup", ...pair],
      },
    }));

    // Chromium Linux OSCrypt v10 fallback password (see os_crypt_linux.cc).
    if (input.prefix === "v11") {
      candidates.push({ password: "" });
    }
    candidates.push({ password: "peanuts" });
    return candidates;
  }

  return [];
}

export function decryptSlackCookieWithSafeStorage(input: {
  data: Buffer;
  prefix: string;
  platform: NodeJS.Platform;
  readSecret?: SecretReader;
  interactive?: boolean;
}): string | undefined {
  return firstWorkingSafeStoragePassword({
    candidates: slackSafeStorageCandidates(input),
    read: input.readSecret,
    interactive: input.interactive,
    tryPassword: (password) =>
      tryDecryptXoxdCookie(input.data, {
        password,
        iterations: input.platform === "linux" ? 1 : 1003,
      }),
  });
}

/**
 * Decrypt a Chromium cookie on Windows using DPAPI + AES-256-GCM.
 *
 * On Windows (Chromium v80+), cookies are encrypted as:
 *   v10/v11 + 12-byte nonce + AES-256-GCM ciphertext + 16-byte auth tag
 *
 * The AES key is stored DPAPI-encrypted in the "Local State" file under
 * os_crypt.encrypted_key (base64, prefixed with "DPAPI").
 */
export function decryptCookieWindows(encrypted: Buffer, slackDataDir: string): string {
  // Read the DPAPI-protected AES key from Local State
  const localStatePath = join(slackDataDir, "Local State");
  if (!existsSync(localStatePath)) {
    throw new Error(`Local State file not found: ${localStatePath}`);
  }
  let localState: unknown;
  try {
    localState = JSON.parse(readFileSync(localStatePath, "utf8"));
  } catch (error) {
    throw new Error(`Failed to parse Local State file: ${localStatePath}`, { cause: error });
  }
  const osCrypt = isRecord(localState) ? localState.os_crypt : undefined;
  if (!isRecord(osCrypt) || typeof osCrypt.encrypted_key !== "string") {
    throw new Error("No os_crypt.encrypted_key in Local State");
  }
  const encKeyFull = Buffer.from(osCrypt.encrypted_key as string, "base64");
  // Skip "DPAPI" prefix (5 bytes)
  const encKeyBlob = encKeyFull.subarray(5);

  // Decrypt AES key via Windows DPAPI using PowerShell
  const id = randomUUID();
  const encKeyFile = join(tmpdir(), `as-key-enc-${id}.bin`);
  const decKeyFile = join(tmpdir(), `as-key-dec-${id}.bin`);
  writeFileSync(encKeyFile, encKeyBlob, { mode: 0o600 });
  try {
    // Escape single quotes for PowerShell single-quoted strings (' → '')
    const psEncKeyFile = encKeyFile.replaceAll("'", "''");
    const psDecKeyFile = decKeyFile.replaceAll("'", "''");
    const psCmd = [
      "Add-Type -AssemblyName System.Security",
      `$e=[System.IO.File]::ReadAllBytes('${psEncKeyFile}')`,
      "$d=[System.Security.Cryptography.ProtectedData]::Unprotect($e,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
      `[System.IO.File]::WriteAllBytes('${psDecKeyFile}',$d)`,
    ].join("; ");
    execFileSync("powershell", ["-ExecutionPolicy", "Bypass", "-Command", psCmd], {
      stdio: "pipe",
    });
    if (!existsSync(decKeyFile)) {
      throw new Error("DPAPI decryption failed: PowerShell did not produce the decrypted key file");
    }
    const aesKey = readFileSync(decKeyFile);

    // AES-256-GCM: v10(3) + nonce(12) + ciphertext(N-16) + tag(16)
    const nonce = encrypted.subarray(3, 15);
    const ciphertextWithTag = encrypted.subarray(15);
    const tag = ciphertextWithTag.subarray(-16);
    const ciphertext = ciphertextWithTag.subarray(0, -16);

    const decipher = createDecipheriv("aes-256-gcm", aesKey, nonce);
    decipher.setAuthTag(tag);
    let decrypted = decipher.update(ciphertext, undefined, "utf8");
    decrypted += decipher.final("utf8");

    return decrypted;
  } finally {
    try {
      unlinkSync(encKeyFile);
    } catch {
      /* ignore */
    }
    try {
      unlinkSync(decKeyFile);
    } catch {
      /* ignore */
    }
  }
}
