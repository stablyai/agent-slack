import { CREDENTIALS_FILE, KEYCHAIN_SERVICE } from "./paths.ts";
import { readJsonFile, writeJsonFile } from "../lib/fs.ts";
import {
  CredentialsSchema,
  WorkspaceAuthSchema,
  type Credentials,
  type Workspace,
  type WorkspaceAuth,
} from "./schema.ts";
import { keychainDelete, keychainGet, keychainSet } from "./keychain.ts";
import { platform } from "node:os";
import { KEYCHAIN_PLACEHOLDER } from "./browser-cookie.ts";

const IS_MACOS = platform() === "darwin";

function normalizeWorkspaceUrl(workspaceUrl: string): string {
  const u = new URL(workspaceUrl);
  return `${u.protocol}//${u.host}`;
}

function isPlaceholderSecret(value: string | undefined): boolean {
  return !value || value === KEYCHAIN_PLACEHOLDER;
}

// Older workspace bundles are identified by the dbd field alone.
function usesWorkspaceSession(auth: WorkspaceAuth): boolean {
  return (
    auth.auth_type === "browser" &&
    (auth.workspace_scoped === true || auth.dbd_cookie !== undefined)
  );
}

function browserSessionAccount(workspaceUrl: string): string {
  return `browser-session:${normalizeWorkspaceUrl(workspaceUrl)}`;
}

function loadBrowserSession(workspaceUrl: string): Workspace["auth"] | undefined {
  const stored = keychainGet(browserSessionAccount(workspaceUrl), KEYCHAIN_SERVICE);
  if (!stored) {
    return;
  }
  try {
    const parsed = WorkspaceAuthSchema.safeParse(JSON.parse(stored));
    if (
      parsed.success &&
      parsed.data.auth_type === "browser" &&
      !isPlaceholderSecret(parsed.data.xoxc_token) &&
      !isPlaceholderSecret(parsed.data.xoxd_cookie) &&
      parsed.data.dbd_cookie !== KEYCHAIN_PLACEHOLDER
    ) {
      return parsed.data;
    }
  } catch {
    // A missing or invalid bundle cannot be recovered from the shared d cookie.
  }
}

export async function loadCredentials(): Promise<Credentials> {
  const fromFile = await readJsonFile<unknown>(CREDENTIALS_FILE);
  const parsed = CredentialsSchema.safeParse(fromFile ?? { version: 1, workspaces: [] });
  if (!parsed.success) {
    return { version: 1, workspaces: [] };
  }

  // Optional: hydrate browser cookie/token from keychain for security.
  const creds = parsed.data;
  const hydrated = creds.workspaces.map((w) => {
    if (w.auth.auth_type === "browser") {
      if (usesWorkspaceSession(w.auth)) {
        if (w.auth.xoxc_token !== KEYCHAIN_PLACEHOLDER) {
          return w;
        }
        return { ...w, auth: loadBrowserSession(w.workspace_url) ?? w.auth };
      }
      const account = `xoxc:${normalizeWorkspaceUrl(w.workspace_url)}`;
      const xoxc = keychainGet(account, KEYCHAIN_SERVICE);
      const xoxd = keychainGet("xoxd", KEYCHAIN_SERVICE);
      return {
        ...w,
        auth: {
          auth_type: "browser" as const,
          xoxc_token: xoxc ?? w.auth.xoxc_token,
          xoxd_cookie: xoxd ?? w.auth.xoxd_cookie,
        },
      };
    }
    if (w.auth.auth_type === "standard") {
      const account = `token:${normalizeWorkspaceUrl(w.workspace_url)}`;
      const token = keychainGet(account, KEYCHAIN_SERVICE);
      return {
        ...w,
        auth: {
          auth_type: "standard" as const,
          token: token ?? w.auth.token,
        },
      };
    }
    return w;
  });

  return { ...creds, workspaces: hydrated };
}

export async function saveCredentials(credentials: Credentials): Promise<void> {
  const payload: Credentials = {
    ...credentials,
    updated_at: new Date().toISOString(),
    workspaces: credentials.workspaces.map((w) => ({
      ...w,
      workspace_url: normalizeWorkspaceUrl(w.workspace_url),
    })),
  };

  // Store secrets in keychain when possible and avoid writing plaintext tokens to disk.
  // If keychain writes fail (or non-macOS), fall back to storing secrets in the file.
  const filePayload: Credentials = structuredClone(payload);

  if (IS_MACOS) {
    // Legacy browser auth shares xoxd across workspaces.
    const firstBrowser = payload.workspaces.find(
      (w) => w.auth.auth_type === "browser" && !usesWorkspaceSession(w.auth),
    );
    let xoxdStored = false;
    if (
      firstBrowser?.auth.auth_type === "browser" &&
      !isPlaceholderSecret(firstBrowser.auth.xoxd_cookie)
    ) {
      const existing = keychainGet("xoxd", KEYCHAIN_SERVICE);
      xoxdStored =
        existing === firstBrowser.auth.xoxd_cookie ||
        keychainSet({
          account: "xoxd",
          value: firstBrowser.auth.xoxd_cookie,
          service: KEYCHAIN_SERVICE,
        });
    }

    for (const w of filePayload.workspaces) {
      if (w.auth.auth_type === "browser") {
        if (usesWorkspaceSession(w.auth)) {
          if (
            !isPlaceholderSecret(w.auth.xoxc_token) &&
            !isPlaceholderSecret(w.auth.xoxd_cookie) &&
            w.auth.dbd_cookie !== KEYCHAIN_PLACEHOLDER
          ) {
            const account = browserSessionAccount(w.workspace_url);
            const value = JSON.stringify(w.auth);
            if (
              keychainGet(account, KEYCHAIN_SERVICE) === value ||
              keychainSet({ account, value, service: KEYCHAIN_SERVICE, updateInPlace: true })
            ) {
              w.auth.xoxc_token = KEYCHAIN_PLACEHOLDER;
              w.auth.xoxd_cookie = KEYCHAIN_PLACEHOLDER;
              if (w.auth.dbd_cookie !== undefined) {
                w.auth.dbd_cookie = KEYCHAIN_PLACEHOLDER;
              }
            }
          }
          continue;
        }
        const account = `xoxc:${normalizeWorkspaceUrl(w.workspace_url)}`;
        const tokenStored =
          isPlaceholderSecret(w.auth.xoxc_token) ||
          keychainGet(account, KEYCHAIN_SERVICE) === w.auth.xoxc_token ||
          keychainSet({ account, value: w.auth.xoxc_token, service: KEYCHAIN_SERVICE });

        if (tokenStored) {
          w.auth.xoxc_token = KEYCHAIN_PLACEHOLDER;
        }
        if (xoxdStored) {
          w.auth.xoxd_cookie = KEYCHAIN_PLACEHOLDER;
        }
      }

      if (w.auth.auth_type === "standard") {
        const account = `token:${normalizeWorkspaceUrl(w.workspace_url)}`;
        const tokenStored =
          isPlaceholderSecret(w.auth.token) ||
          keychainGet(account, KEYCHAIN_SERVICE) === w.auth.token ||
          keychainSet({ account, value: w.auth.token, service: KEYCHAIN_SERVICE });
        if (tokenStored) {
          w.auth.token = KEYCHAIN_PLACEHOLDER;
        }
      }
    }
  }

  await writeJsonFile(CREDENTIALS_FILE, filePayload);
}

function findWorkspaceIndex(credentials: Credentials, workspaceUrl: string): number {
  return credentials.workspaces.findIndex(
    (workspace) => normalizeWorkspaceUrl(workspace.workspace_url) === workspaceUrl,
  );
}

function replaceWorkspace(
  credentials: Credentials,
  { index, next }: { index: number; next: Workspace },
): Workspace {
  const previous = credentials.workspaces[index];
  // A replacement without dbd must still keep its d cookie out of the shared account.
  const auth =
    previous && usesWorkspaceSession(previous.auth) && next.auth.auth_type === "browser"
      ? { ...next.auth, workspace_scoped: true as const }
      : next.auth;
  const saved = { ...previous, ...next, auth };

  if (index === -1) {
    credentials.workspaces.push(saved);
  } else {
    credentials.workspaces[index] = saved;
  }
  credentials.default_workspace_url ??= saved.workspace_url;
  return saved;
}

export async function upsertWorkspace(workspace: Workspace): Promise<Workspace> {
  const creds = await loadCredentials();
  const workspaceUrl = normalizeWorkspaceUrl(workspace.workspace_url);
  const index = findWorkspaceIndex(creds, workspaceUrl);
  const previous = creds.workspaces[index];
  const saved = replaceWorkspace(creds, {
    index,
    next: { ...workspace, workspace_url: workspaceUrl },
  });

  await saveCredentials(creds);
  if (previous && usesWorkspaceSession(previous.auth) && !usesWorkspaceSession(saved.auth)) {
    keychainDelete(browserSessionAccount(workspaceUrl), KEYCHAIN_SERVICE);
  }
  return saved;
}

// Browser and desktop imports can refresh ordinary browser sessions. A saved
// dbd session requires an explicit replacement through auth add or parse-curl.
export async function upsertWorkspaces(workspaces: Workspace[]): Promise<Workspace[]> {
  if (workspaces.length === 0) {
    return [];
  }
  const creds = await loadCredentials();
  const updated: Workspace[] = [];

  for (const workspace of workspaces) {
    const workspaceUrl = normalizeWorkspaceUrl(workspace.workspace_url);
    const index = findWorkspaceIndex(creds, workspaceUrl);
    const previous = creds.workspaces[index];
    if (previous?.auth.auth_type === "browser" && previous.auth.dbd_cookie !== undefined) {
      continue;
    }
    updated.push(
      replaceWorkspace(creds, { index, next: { ...workspace, workspace_url: workspaceUrl } }),
    );
  }

  if (updated.length > 0) {
    await saveCredentials(creds);
  }
  return updated;
}

export async function setDefaultWorkspace(workspaceUrl: string): Promise<void> {
  const creds = await loadCredentials();
  creds.default_workspace_url = normalizeWorkspaceUrl(workspaceUrl);
  await saveCredentials(creds);
}

export async function removeWorkspace(workspaceUrl: string): Promise<void> {
  const creds = await loadCredentials();
  const normalized = normalizeWorkspaceUrl(workspaceUrl);
  const removed = creds.workspaces.find(
    (w) => normalizeWorkspaceUrl(w.workspace_url) === normalized,
  );
  creds.workspaces = creds.workspaces.filter(
    (w) => normalizeWorkspaceUrl(w.workspace_url) !== normalized,
  );
  if (creds.default_workspace_url === normalized) {
    creds.default_workspace_url = creds.workspaces[0]?.workspace_url;
  }
  await saveCredentials(creds);
  if (removed && usesWorkspaceSession(removed.auth)) {
    keychainDelete(browserSessionAccount(normalized), KEYCHAIN_SERVICE);
  }
}

export async function resolveWorkspaceForUrl(workspaceUrl: string): Promise<Workspace | null> {
  const creds = await loadCredentials();
  const normalized = normalizeWorkspaceUrl(workspaceUrl);
  return (
    creds.workspaces.find((w) => normalizeWorkspaceUrl(w.workspace_url) === normalized) ?? null
  );
}

export async function resolveDefaultWorkspace(): Promise<Workspace | null> {
  const creds = await loadCredentials();
  if (creds.default_workspace_url) {
    const byDefault = creds.workspaces.find((w) => w.workspace_url === creds.default_workspace_url);
    if (byDefault) {
      return byDefault;
    }
  }
  return creds.workspaces[0] ?? null;
}

// (reserved for future non-secret per-workspace metadata)
