import { expect, test } from "bun:test";

// The child process keeps module mocks local and never uses the real Keychain or config.
test.each([
  ["with dbd", "second%2Fcookie"],
  ["without dbd", undefined],
] as const)("parse-curl replaces a saved browser session %s", async (_label, dbd) => {
  const proc = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
        import assert from "node:assert/strict";
        import { mock } from "bun:test";
        import { Command } from "commander";
        import { mkdtemp, readFile, rm } from "node:fs/promises";
        import { tmpdir } from "node:os";
        import { join } from "node:path";

        const dir = await mkdtemp(join(tmpdir(), "agent-slack-store-test-"));
        const file = join(dir, "credentials.json");
        const secrets = new Map();
        mock.module("node:os", () => ({ platform: () => "darwin" }));
        mock.module("./src/auth/keychain.ts", () => ({
          keychainGet: (account) => secrets.get(account) ?? null,
          keychainSet: ({ account, value }) => { secrets.set(account, value); return true; },
          keychainDelete: (account) => secrets.delete(account),
        }));
        mock.module("./src/auth/paths.ts", () => ({
          AGENT_SLACK_DIR: dir,
          CREDENTIALS_FILE: file,
          KEYCHAIN_SERVICE: "test-only",
        }));

        try {
          const { resolveWorkspaceForUrl, upsertWorkspaces } = await import("./src/auth/store.ts");
          const { registerAuthCommand } = await import("./src/cli/auth-command.ts");
          const { parseSlackCurlCommand } = await import("./src/auth/curl.ts");
          const { SlackApiClient } = await import("./src/slack/client.ts");
          const grid = "https://example.enterprise.slack.com";
          const community = "https://community.slack.com";
          const workspaceArgs = ["--workspace-url", grid, "--xoxc", "xoxc-first", "--xoxd", "xoxd-first"];
          const sessionAccount = "browser-session:" + grid;
          const browserImport = () => ({
            cookie_d: "xoxd-shared",
            teams: [
              { url: grid, token: "xoxc-browser-import" },
              { url: community, token: "xoxc-community-import" },
            ],
          });
          async function auth(...args) {
            const program = new Command();
            registerAuthCommand({
              program,
              ctx: {
                normalizeUrl: (url) => new URL(url).origin,
                errorMessage: (error) => error.message,
                parseCurl: parseSlackCurlCommand,
                importChrome: browserImport,
                importBrave: browserImport,
                importFirefox: browserImport,
              },
            });
            await program.parseAsync(["auth", ...args], { from: "user" });
            assert.equal(process.exitCode ?? 0, 0);
          }

          await auth("add", ...workspaceArgs, "--dbd", "first-cookie");
          const saved = JSON.parse(await readFile(file, "utf8")).workspaces[0].auth;
          assert.equal(saved.dbd_cookie, "__KEYCHAIN__");
          assert.equal(saved.xoxd_cookie, "__KEYCHAIN__");
          assert.equal(saved.xoxc_token, "__KEYCHAIN__");

          const communityAuth = {
            auth_type: "browser", xoxc_token: "xoxc-community", xoxd_cookie: "xoxd-shared",
          };
          await upsertWorkspaces([
            { workspace_url: grid, auth: { ...communityAuth, xoxc_token: "xoxc-desktop" } },
            { workspace_url: community, auth: communityAuth },
          ]);
          assert.equal((await resolveWorkspaceForUrl(community)).auth.xoxd_cookie, "xoxd-shared");
          assert.equal((await resolveWorkspaceForUrl(grid)).auth.xoxd_cookie, "xoxd-first");
          assert.equal((await resolveWorkspaceForUrl(grid)).auth.dbd_cookie, "first-cookie");
          for (const command of ["import-chrome", "import-brave", "import-firefox"]) {
            await auth(command);
            const protectedAuth = (await resolveWorkspaceForUrl(grid)).auth;
            assert.equal(protectedAuth.xoxc_token, "xoxc-first");
            assert.equal(protectedAuth.xoxd_cookie, "xoxd-first");
            assert.equal(protectedAuth.dbd_cookie, "first-cookie");
            assert.equal((await resolveWorkspaceForUrl(community)).auth.xoxc_token, "xoxc-community-import");
          }

          await auth("parse-curl");
          const expectedDbd = ${JSON.stringify(dbd)};
          const updated = (await resolveWorkspaceForUrl(grid)).auth;
          assert.equal(updated.xoxc_token, "xoxc-second");
          assert.equal(updated.xoxd_cookie, "xoxd-second");
          assert.equal(updated.dbd_cookie, expectedDbd);
          assert.equal(JSON.parse(secrets.get(sessionAccount)).dbd_cookie, expectedDbd);
          assert.equal((await resolveWorkspaceForUrl(community)).auth.xoxd_cookie, "xoxd-shared");

          let request;
          globalThis.fetch = async (url, options) => {
            request = { url, options };
            return Response.json({ ok: true });
          };
          await new SlackApiClient(updated, { workspaceUrl: grid }).api("auth.test");
          assert.equal(request.url, grid + "/api/auth.test");
          assert.equal(request.options.body.get("token"), "xoxc-second");
          assert.equal(
            new Headers(request.options.headers).get("cookie"),
            expectedDbd === undefined ? "d=xoxd-second" : "d=xoxd-second; dbd=" + expectedDbd,
          );
          assert.equal((await resolveWorkspaceForUrl(community)).auth.dbd_cookie, undefined);

          await auth("add", ...workspaceArgs);
          assert.equal((await resolveWorkspaceForUrl(grid)).auth.dbd_cookie, undefined);
          assert.equal((await resolveWorkspaceForUrl(grid)).auth.xoxd_cookie, "xoxd-first");
          assert.equal((await resolveWorkspaceForUrl(community)).auth.xoxd_cookie, "xoxd-shared");
          assert.equal(JSON.parse(secrets.get(sessionAccount)).dbd_cookie, undefined);

          const session = secrets.get(sessionAccount);
          secrets.delete(sessionAccount);
          const unreadable = (await resolveWorkspaceForUrl(grid)).auth;
          request = undefined;
          await assert.rejects(
            () => new SlackApiClient(unreadable, { workspaceUrl: grid }).api("auth.test"),
            /Unable to load the saved Slack browser session from Keychain/,
          );
          assert.equal(request, undefined);
          secrets.set(sessionAccount, session);

          await auth("add", ...workspaceArgs, "--dbd", "third-cookie");
          await auth("remove", grid);
          assert.equal(await resolveWorkspaceForUrl(grid), null);
          assert.equal(secrets.has(sessionAccount), false);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      `,
    ],
    {
      stdin: new TextEncoder().encode(
        `curl 'https://example.enterprise.slack.com/api/auth.test' -b 'd=xoxd-second${dbd ? `; dbd=${dbd}` : ""}' --data 'token=xoxc-second'`,
      ),
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  expect(exitCode, stderr).toBe(0);
});
