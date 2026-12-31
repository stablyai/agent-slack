import { afterEach, describe, expect, mock, test } from "bun:test";
import { SlackApiClient } from "../src/slack/client.ts";

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
  delete process.env.AGENT_SLACK_RATE_LIMIT_MAX_WAIT_MS;
});

describe("SlackApiClient browser multipart transport", () => {
  test("retries HTTP 429 responses using Retry-After", async () => {
    // Fail-fast defaults to 0ms; opt in to waiting so the retry path runs.
    process.env.AGENT_SLACK_RATE_LIMIT_MAX_WAIT_MS = "30000";
    const responses = [
      new Response(JSON.stringify({ ok: false, error: "ratelimited" }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": "2" },
      }),
      new Response(JSON.stringify({ ok: true, file_id: "F12345678" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ];
    const fetchMock = mock(async (_input: string | URL | Request, _init?: RequestInit) => {
      return responses.shift()!;
    });
    const delays: number[] = [];
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    globalThis.setTimeout = ((callback: () => void, delay?: number) => {
      delays.push(delay ?? 0);
      callback();
      return 0;
    }) as unknown as typeof setTimeout;

    const client = new SlackApiClient(
      {
        auth_type: "browser",
        xoxc_token: "xoxc-test",
        xoxd_cookie: "xoxd-test",
      },
      { workspaceUrl: "https://workspace.slack.com" },
    );

    await expect(
      client.apiMultipart("files.createCanvas", {
        title: "Launch plan",
        markdown: "# Launch plan\n",
      }),
    ).resolves.toEqual({ ok: true, file_id: "F12345678" });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([2000]);
    for (const call of fetchMock.mock.calls) {
      expect(call[1]?.body).toBeInstanceOf(FormData);
    }
  });
});

const browserAuth = {
  auth_type: "browser" as const,
  xoxc_token: "xoxc-test",
  xoxd_cookie: "xoxd-test/value",
};
const gridUrl = "https://example.enterprise.slack.com";

test.each(["api", "apiMultipart"] as const)("scopes dbd in %s", async (transport) => {
  const fetchMock = mock(async (_input: string | URL | Request, _init?: RequestInit) =>
    Response.json({ ok: true }),
  );
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const bound = new SlackApiClient(
    { ...browserAuth, dbd_cookie: "fake%2Fcookie=" },
    { workspaceUrl: gridUrl },
  );
  await bound[transport]("auth.test");
  const [url, request] = fetchMock.mock.calls[0]!;
  expect(url).toBe(`${gridUrl}/api/auth.test`);
  expect(new Headers(request?.headers).get("cookie")).toBe(
    "d=xoxd-test%2Fvalue; dbd=fake%2Fcookie=",
  );
  expect(request?.redirect).toBe("error");

  const legacy = new SlackApiClient(browserAuth, { workspaceUrl: "https://community.slack.com" });
  await legacy[transport]("auth.test");
  const [, legacyRequest] = fetchMock.mock.calls[1]!;
  expect(new Headers(legacyRequest?.headers).get("cookie")).toBe("d=xoxd-test%2Fvalue");
  expect(legacyRequest?.redirect).toBeUndefined();
});

test("rejects unsafe dbd destinations and header values before fetching", async () => {
  const fetchMock = mock(async () => Response.json({ ok: true }));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  for (const [workspaceUrl, dbd_cookie] of [
    ["https://example.slack.com.invalid", "fake"],
    ["http://example.enterprise.slack.com", "fake"],
    [gridUrl, "fake; injected=value"],
    [gridUrl, "__KEYCHAIN__"],
  ]) {
    const client = new SlackApiClient({ ...browserAuth, dbd_cookie }, { workspaceUrl });
    await expect(client.api("auth.test")).rejects.toThrow();
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

test.each(["api", "apiMultipart"] as const)(
  "reports only the recognized 403 error in %s",
  async (transport) => {
    const client = new SlackApiClient(browserAuth, { workspaceUrl: gridUrl });
    globalThis.fetch = mock(async () =>
      Response.json(
        { ok: false, error: "dbsc_cookie_invalid", detail: "private" },
        { status: 403 },
      ),
    ) as unknown as typeof fetch;
    await expect(client[transport]("auth.test")).rejects.toThrow(
      "Slack HTTP 403 calling auth.test (dbsc_cookie_invalid). Use a fresh browser session for this workspace.",
    );
    globalThis.fetch = mock(
      async () => new Response("<html>private</html>", { status: 403 }),
    ) as unknown as typeof fetch;
    await expect(client[transport]("auth.test")).rejects.toThrow(
      /^Slack HTTP 403 calling auth\.test$/,
    );
  },
);
