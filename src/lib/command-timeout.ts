const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
// `auth import-*` may wait on a keychain or administrator password prompt.
const DEFAULT_INTERACTIVE_COMMAND_TIMEOUT_MS = 300_000;

function isInteractiveImport(args: string[]): boolean {
  const [command, subcommand] = args;
  return command === "auth" && Boolean(subcommand?.startsWith("import-"));
}

export function getCommandTimeoutMs(args: string[]): number {
  const fallback = isInteractiveImport(args)
    ? DEFAULT_INTERACTIVE_COMMAND_TIMEOUT_MS
    : DEFAULT_COMMAND_TIMEOUT_MS;
  const raw = process.env.AGENT_SLACK_COMMAND_TIMEOUT_MS?.trim();
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.floor(parsed);
}
