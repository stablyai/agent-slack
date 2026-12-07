import { expect, test } from "bun:test";
import { getCommandTimeoutMs } from "../src/lib/command-timeout.ts";
import { withEnvironment } from "./helpers/environment.ts";

test("auth import commands get time for a keychain prompt; other commands stay fast", async () => {
  await withEnvironment({ AGENT_SLACK_COMMAND_TIMEOUT_MS: undefined }, () => {
    expect(getCommandTimeoutMs(["auth", "import-desktop"])).toBe(300_000);
    expect(getCommandTimeoutMs(["auth", "import-brave"])).toBe(300_000);
    expect(getCommandTimeoutMs(["auth", "test"])).toBe(30_000);
    expect(getCommandTimeoutMs(["message", "list", "#general"])).toBe(30_000);
  });
});

test("AGENT_SLACK_COMMAND_TIMEOUT_MS overrides both defaults", async () => {
  await withEnvironment({ AGENT_SLACK_COMMAND_TIMEOUT_MS: "5000" }, () => {
    expect(getCommandTimeoutMs(["auth", "import-desktop"])).toBe(5_000);
    expect(getCommandTimeoutMs(["auth", "test"])).toBe(5_000);
  });
});
