/**
 * Client for the AkarPass sync server (see /server).
 *
 * Everything sent as a vault is already encrypted. The account password only
 * identifies the user; it is unrelated to the master password, which never
 * leaves the device.
 */

export const DEFAULT_API_URL = "https://dash.akarguard.net/akarpass-api";
const SESSION_KEY = "akarpass-session";

export interface RemoteVault {
  id: string;
  name: string;
  /** JSON-serialised AnyEncryptedVaultPayload */
  encryptedPayload: string;
  version: number;
  updatedAt: string;
}

export interface AccountSession {
  token: string;
  user: { id: string; email: string };
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

let _baseUrl = DEFAULT_API_URL;

/** Point the client at a self-hosted server. Empty values keep the default. */
export function configureApi(url?: string): void {
  if (url) _baseUrl = url.replace(/\/+$/, "");
}

export function getAccountSession(): AccountSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as AccountSession) : null;
  } catch {
    return null;
  }
}

function storeSession(session: AccountSession): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  // Drop sign-in tokens left behind by versions before 0.4.0.
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("sb-") && key.includes("-auth-token")) localStorage.removeItem(key);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = getAccountSession()?.token;
  let res: Response;
  try {
    res = await fetch(_baseUrl + path, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new ApiError(0, "Cannot reach the sync server. Check your connection.");
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) {
    if (res.status === 401 && token && getAccountSession()?.token === token) localStorage.removeItem(SESSION_KEY);
    throw new ApiError(res.status, data?.error ?? `Sync server error (${res.status}).`);
  }
  return data;
}

async function authenticate(path: string, email: string, password: string): Promise<{ error?: string }> {
  try {
    storeSession(await request<AccountSession>("POST", path, { email, password }));
    return {};
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export const signIn = (email: string, password: string) => authenticate("/v1/signin", email, password);
export const signUp = (email: string, password: string) => authenticate("/v1/signup", email, password);

/** Signs out on this device even when the server cannot be reached. */
export async function signOut(): Promise<void> {
  try {
    if (getAccountSession()) await request("POST", "/v1/signout");
  } catch {
    /* the server-side session expires on its own */
  } finally {
    localStorage.removeItem(SESSION_KEY);
  }
}

export async function fetchVaults(): Promise<RemoteVault[]> {
  return (await request<{ vaults: RemoteVault[] }>("GET", "/v1/vaults")).vaults;
}

export async function fetchVault(id: string): Promise<RemoteVault | null> {
  try {
    return await request<RemoteVault>("GET", `/v1/vaults/${id}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** `baseVersion` is the server version this change is based on; 0 creates the vault. */
export async function pushVault(
  id: string,
  vault: { name: string; encryptedPayload: string; updatedAt: string; baseVersion: number },
): Promise<{ version: number; updatedAt: string }> {
  return request("PUT", `/v1/vaults/${id}`, vault);
}
