import { execFileSync } from "node:child_process";
import { isRecord } from "../lib/object-type-guards.ts";
import { getKeychainTimeoutMs } from "./keychain.ts";

export type SecretLookup = { label: string; command: string; args: string[] };

export type SafeStorageCandidate = { lookup: SecretLookup } | { password: string };

export type SecretReader = (lookup: SecretLookup) => string | null;

export function macosKeychainLookup(input: { service: string; account?: string }): SecretLookup {
  const args = ["find-generic-password", "-w", "-s", input.service];
  if (input.account) {
    args.push("-a", input.account);
  }
  const label = input.account ? `${input.service} (${input.account})` : input.service;
  return { label, command: "security", args };
}

export class KeychainTimeoutError extends Error {
  constructor(input: { label: string; timeoutMs: number }) {
    super(
      `Timed out after ${input.timeoutMs}ms reading "${input.label}" from the keychain. ` +
        "If macOS showed a keychain or administrator password prompt, answer it sooner or set " +
        "AGENT_SLACK_KEYCHAIN_TIMEOUT_MS to allow more time, then retry.",
    );
    this.name = "KeychainTimeoutError";
  }
}

export function commandSecretReader(timeoutMs: number): SecretReader {
  return (lookup) => {
    try {
      return (
        execFileSync(lookup.command, lookup.args, {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: timeoutMs,
        }).trim() || null
      );
    } catch (error) {
      if (isRecord(error) && error.code === "ETIMEDOUT") {
        throw new KeychainTimeoutError({ label: lookup.label, timeoutMs });
      }
      return null;
    }
  };
}

export class SafeStoragePasswordNotFoundError extends Error {
  constructor() {
    super("Could not read Safe Storage password from desktop keychain.");
    this.name = "SafeStoragePasswordNotFoundError";
  }
}

/**
 * Returns the first decrypt result, reading each keychain item only after every earlier
 * candidate failed. After a read times out, no more items are read (each could prompt),
 * but literal passwords are still tried. Returns undefined when passwords were read but
 * none decrypted.
 */
export function firstWorkingSafeStoragePassword<T>(input: {
  candidates: Iterable<SafeStorageCandidate>;
  tryPassword: (password: string) => T | undefined;
  read?: SecretReader;
  interactive?: boolean;
}): T | undefined {
  const read =
    input.read ?? commandSecretReader(getKeychainTimeoutMs({ interactive: input.interactive }));
  const state: { timeout?: KeychainTimeoutError } = {};
  const readLookup = (lookup: SecretLookup): string | null => {
    if (state.timeout) {
      return null;
    }
    try {
      return read(lookup);
    } catch (error) {
      if (!(error instanceof KeychainTimeoutError)) {
        throw error;
      }
      state.timeout = error;
      return null;
    }
  };
  const tried = new Set<string>();
  for (const candidate of input.candidates) {
    const password = "password" in candidate ? candidate.password : readLookup(candidate.lookup);
    if (password === null || tried.has(password)) {
      continue;
    }
    tried.add(password);
    const result = input.tryPassword(password);
    if (result !== undefined) {
      return result;
    }
  }
  if (state.timeout) {
    throw state.timeout;
  }
  if (tried.size === 0) {
    throw new SafeStoragePasswordNotFoundError();
  }
  return undefined;
}
