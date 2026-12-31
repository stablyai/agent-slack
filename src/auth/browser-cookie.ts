// Cookie values are transmitted as captured. Percent escapes are data here.
const COOKIE_VALUE = /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]+$/;

export const KEYCHAIN_PLACEHOLDER = "__KEYCHAIN__";

export function isDbdCookieValue(value: string): boolean {
  return value !== KEYCHAIN_PLACEHOLDER && COOKIE_VALUE.test(value);
}

export function isSlackWorkspaceHostname(hostname: string): boolean {
  return /^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+slack\.com$/.test(hostname);
}

export function isSlackWorkspaceUrl(url: URL): boolean {
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    isSlackWorkspaceHostname(url.hostname) &&
    !["app.slack.com", "edgeapi.slack.com", "www.slack.com"].includes(url.hostname)
  );
}
