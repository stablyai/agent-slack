import { execFileSync } from "node:child_process";
import { getKeychainTimeoutMs } from "./keychain.ts";

export type SecretLookup = { command: string; args: string[] };

export type SafeStorageCandidate = { lookup: SecretLookup } | { password: string };

export type SecretReader = (lookup: SecretLookup) => string | null;

export function macosKeychainLookup(input: { service: string; account?: string }): SecretLookup {
  const args = ["find-generic-password", "-w", "-s", input.service];
  if (input.account) {
    args.push("-a", input.account);
  }
  return { command: "security", args };
}

export function readSecretWithCommand(lookup: SecretLookup): string | null {
  try {
    return (
      execFileSync(lookup.command, lookup.args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: getKeychainTimeoutMs(),
      }).trim() || null
    );
  } catch {
    return null;
  }
}

export class SafeStoragePasswordNotFoundError extends Error {
  constructor() {
    super("Could not read Safe Storage password from desktop keychain.");
    this.name = "SafeStoragePasswordNotFoundError";
  }
}

/**
 * Tries Safe Storage passwords in order and returns the first decrypt result.
 * Each keychain item is read only when every earlier candidate failed, so a
 * working app key never causes a prompt for a broader one (e.g. a browser's).
 * Returns undefined when passwords were read but none decrypted; throws
 * SafeStoragePasswordNotFoundError when no candidate produced a password.
 */
export function firstWorkingSafeStoragePassword<T>(input: {
  candidates: Iterable<SafeStorageCandidate>;
  tryPassword: (password: string) => T | undefined;
  read?: SecretReader;
}): T | undefined {
  const read = input.read ?? readSecretWithCommand;
  const tried = new Set<string>();
  for (const candidate of input.candidates) {
    const password = "password" in candidate ? candidate.password : read(candidate.lookup);
    if (password === null || tried.has(password)) {
      continue;
    }
    tried.add(password);
    const result = input.tryPassword(password);
    if (result !== undefined) {
      return result;
    }
  }
  if (tried.size === 0) {
    throw new SafeStoragePasswordNotFoundError();
  }
  return undefined;
}
