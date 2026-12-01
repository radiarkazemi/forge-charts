/**
 * Server-checked access to the development charts (/dev/ and /team/).
 * Only accounts the owner granted can open them. Product sign-in never calls this.
 */

const TOKEN_KEY = "forge.access.token.v1";
const BASE = "/api/forge-access/v1";

export type DevRole = "owner" | "admin";

export interface DevAccount {
  readonly username: string;
  readonly displayName: string;
  readonly role: DevRole;
}

export class DevAccessError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const MESSAGES: Record<string, string> = {
  invalid: "Invalid email or password.",
  not_admin: "This account does not have development access. Sign in at forgechart.ir/chart/.",
  invite_required: "Enter the invite code the owner gave you.",
  invite_invalid: "That invite code is not right.",
  weak_password: "Choose a password with at least 8 characters.",
  too_many_attempts: "Too many attempts. Wait a few minutes and try again.",
};

export function readAccessToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function writeAccessToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode */
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = readAccessToken();
  const res = await fetch(`${BASE}${path}`, {
    method,
    cache: "no-store",
    headers: {
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = String(data.error ?? `http_${res.status}`);
    throw new DevAccessError(code, MESSAGES[code] ?? "The access service did not answer. Try again.");
  }
  return data as T;
}

export async function devSignIn(input: {
  username: string;
  password: string;
  invite?: string;
  displayName?: string;
}): Promise<DevAccount> {
  const result = await call<DevAccount & { token: string }>("POST", "/login", input);
  writeAccessToken(result.token);
  return { username: result.username, displayName: result.displayName, role: result.role };
}

/** `null` means the server no longer accepts this browser's session. */
export async function devWhoAmI(): Promise<DevAccount | null> {
  if (!readAccessToken()) return null;
  try {
    return await call<DevAccount>("GET", "/me");
  } catch (err) {
    if (err instanceof DevAccessError && (err.code === "signed_out" || err.code === "http_401")) {
      writeAccessToken(null);
      return null;
    }
    throw err;
  }
}

export function devSignOut(): void {
  const token = readAccessToken();
  writeAccessToken(null);
  if (!token) return;
  void fetch(`${BASE}/logout`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    keepalive: true,
  }).catch(() => undefined);
}
