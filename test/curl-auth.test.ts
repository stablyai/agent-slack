import { expect, test } from "bun:test";
import { parseSlackCurlCommand } from "../src/auth/curl.ts";

const gridUrl = "https://example.enterprise.slack.com";
const cookies = "d=xoxd-fake%2Fvalue; dbd=fake%2Fcookie=; d-s=unrelated";

test.each([
  `-b '${cookies}'`,
  `--cookie "${cookies}"`,
  `-H 'Cookie: ${cookies}'`,
  `--header "COOKIE: ${cookies}"`,
])("reads dbd without decoding it from %s", (cookieArg) => {
  expect(
    parseSlackCurlCommand(`curl '${gridUrl}/api/auth.test' ${cookieArg} --data 'token=xoxc-fake'`),
  ).toEqual({
    workspace_url: gridUrl,
    xoxc_token: "xoxc-fake",
    xoxd_cookie: "xoxd-fake/value",
    dbd_cookie: "fake%2Fcookie=",
  });
});

test("accepts a d-only workspace", () => {
  expect(
    parseSlackCurlCommand(
      "curl 'https://community.slack.com/api/auth.test' -b 'd=xoxd-fake; notdbd=value' --data 'token=xoxc-fake'",
    ).dbd_cookie,
  ).toBeUndefined();
});

test.each([
  "http://example.enterprise.slack.com",
  "https://example.slack.com.invalid",
  "https://app.slack.com",
])("rejects dbd for %s", (url) => {
  expect(() =>
    parseSlackCurlCommand(`curl '${url}/api/auth.test' -b '${cookies}' --data 'token=xoxc-fake'`),
  ).toThrow();
});
