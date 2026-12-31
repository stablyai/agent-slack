import { platform } from "node:os";
import { execFileSync } from "node:child_process";

const IS_MACOS = platform() === "darwin";
const DEFAULT_KEYCHAIN_TIMEOUT_MS = 3_000;

export function getKeychainTimeoutMs(): number {
  const raw = process.env.AGENT_SLACK_KEYCHAIN_TIMEOUT_MS?.trim();
  if (!raw) {
    return DEFAULT_KEYCHAIN_TIMEOUT_MS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_KEYCHAIN_TIMEOUT_MS;
  }
  return Math.floor(parsed);
}

export function keychainGet(account: string, service: string): string | null {
  if (!IS_MACOS) {
    return null;
  }
  try {
    const result = execFileSync(
      "security",
      ["find-generic-password", "-s", service, "-a", account, "-w"],
      {
        encoding: "utf8",
        stdio: ["pipe", "pipe", "ignore"],
        timeout: getKeychainTimeoutMs(),
      },
    );
    return result.trim() || null;
  } catch {
    return null;
  }
}

export function keychainDelete(account: string, service: string): void {
  if (!IS_MACOS) {
    return;
  }
  try {
    execFileSync("security", ["delete-generic-password", "-s", service, "-a", account], {
      stdio: ["pipe", "pipe", "ignore"],
      timeout: getKeychainTimeoutMs(),
    });
  } catch {
    // A missing account is already deleted.
  }
}

export function keychainSet(input: {
  account: string;
  value: string;
  service: string;
  updateInPlace?: boolean;
}): boolean {
  if (!IS_MACOS) {
    return false;
  }
  const { account, value, service } = input;
  try {
    if (!input.updateInPlace) {
      keychainDelete(account, service);
    }
    const args = [
      "add-generic-password",
      ...(input.updateInPlace ? ["-U"] : []),
      "-s",
      service,
      "-a",
      account,
      "-w",
      value,
    ];
    execFileSync("security", args, {
      stdio: "pipe",
      timeout: getKeychainTimeoutMs(),
    });
    return true;
  } catch {
    return false;
  }
}
