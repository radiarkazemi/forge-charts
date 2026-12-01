import { describe, expect, it } from "vitest";
import type { KeyValueStorage } from "../src/application";
import { AuthService } from "../src/features/auth/auth-service";

function memory(): KeyValueStorage {
  const data = new Map<string, string>();
  return {
    get<T>(key: string, fallback: T): T {
      const raw = data.get(key);
      return raw === undefined ? fallback : (JSON.parse(raw) as T);
    },
    set<T>(key: string, value: T): void {
      data.set(key, JSON.stringify(value));
    },
    remove(key: string): void {
      data.delete(key);
    },
  } as KeyValueStorage;
}

describe("development sign-in after the access server checked the password", () => {
  it("creates the account on a browser that never saw it", async () => {
    const auth = new AuthService(memory());
    const session = await auth.loginVerified("Alice@Example.com", "alice-pass-1", "Alice");
    expect(session.username).toBe("alice@example.com");
    expect(session.displayName).toBe("Alice");
    expect(auth.getSession()?.userId).toBe(session.userId);
  }, 20_000);

  it("keeps the same account and takes the newer password", async () => {
    const auth = new AuthService(memory());
    const first = await auth.loginVerified("alice@example.com", "alice-pass-1", "Alice");
    auth.logout();
    const second = await auth.loginVerified("alice@example.com", "alice-pass-2", "Alice");
    expect(second.userId).toBe(first.userId);
    auth.logout();
    await expect(auth.login("alice@example.com", "alice-pass-2")).resolves.toMatchObject({ userId: first.userId });
  }, 30_000);
});
