/**
 * What happens to a stored sign-in when Supabase refuses to refresh it for a
 * reason that says nothing about the sign-in itself: too many requests from
 * one internet address (429, many phones behind one mobile network) or the
 * plan's monthly limit (402).
 *
 * Runs the REAL supabase-js client: the fault was in how the library reads a
 * 429, so a mocked client would prove nothing. Only `fetch` and the storage
 * are replaced; no network.
 */

const URL_BASE = "https://example.supabase.co";
const STORAGE_KEY = "sb-example-auth-token";
const NOW = new Date("2026-12-23T12:00:00Z").getTime();

const mockStored = new Map<string, string>();

jest.mock("../session-storage", () => ({
  authStorage: {
    getItem: async (key: string) => mockStored.get(key) ?? null,
    setItem: async (key: string, value: string) => void mockStored.set(key, value),
    removeItem: async (key: string) => void mockStored.delete(key),
  },
}));

jest.mock("@/features/captcha/auth", () => ({
  signInAnonymouslyWithCaptcha: (client: {
    auth: { signInAnonymously: () => Promise<unknown> };
  }) => client.auth.signInAnonymously(),
}));

function session(id: string, expiresInSeconds: number, anonymous = false) {
  return {
    access_token: `access-${id}`,
    refresh_token: `refresh-${id}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
    user: { id, aud: "authenticated", is_anonymous: anonymous },
  };
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function storedUserId(): string | null {
  const raw = mockStored.get(STORAGE_KEY);
  return raw ? (JSON.parse(raw) as { user: { id: string } }).user.id : null;
}

type Lib = typeof import("../supabase");

let refreshAnswer: () => Response;
let refreshCalls: number;
let guestSignIns: number;
const originalFetch = global.fetch;
const originalEnv = { ...process.env };
let lib: Lib;

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.resetModules();
  mockStored.clear();
  refreshCalls = 0;
  guestSignIns = 0;
  process.env.EXPO_PUBLIC_SUPABASE_URL = URL_BASE;
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  global.fetch = jest.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes("grant_type=refresh_token")) {
      refreshCalls += 1;
      return refreshAnswer();
    }
    if (url.includes("/auth/v1/signup")) {
      guestSignIns += 1;
      return json(session("new-guest", 3600, true), 200);
    }
    if (url.includes("grant_type=password")) {
      return json({ error_code: "over_request_rate_limit", msg: "limit" }, 429);
    }
    return json({}, 200);
  }) as unknown as typeof fetch;
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- fresh module state per test
  lib = require("../supabase") as Lib;
});

afterEach(async () => {
  await lib.getSupabaseClient()?.auth.stopAutoRefresh();
  lib.__resetSupabaseForTests();
  jest.useRealTimers();
  jest.restoreAllMocks();
  global.fetch = originalFetch;
  process.env = { ...originalEnv };
});

function client() {
  const made = lib.getSupabaseClient();
  if (!made) {
    throw new Error("not configured");
  }
  return made;
}

/** Runs `work` to its end, letting the library's own waits pass. */
async function settle<T>(work: Promise<T>, ms = 40_000): Promise<T> {
  let failure: unknown;
  const guarded = work.catch((error: unknown) => {
    failure = error;
    return undefined;
  });
  await jest.advanceTimersByTimeAsync(ms);
  const value = await guarded;
  if (failure !== undefined) {
    throw failure;
  }
  return value as T;
}

const tooMany = () => json({ error_code: "over_request_rate_limit", msg: "limit" }, 429);

describe("an expired session whose refresh is refused for now", () => {
  beforeEach(() => {
    mockStored.set(STORAGE_KEY, JSON.stringify(session("person", -600)));
  });

  it.each([
    ["too many requests (429)", tooMany],
    [
      "too many requests, answered with a web page",
      () => new Response("<html>slow down</html>", { status: 429 }),
    ],
    ["the monthly limit (402)", () => json({ message: "quota" }, 402)],
  ])("[regression] keeps the sign-in: %s", async (_name, answer) => {
    refreshAnswer = answer;
    const events: string[] = [];
    client().auth.onAuthStateChange((event) => void events.push(event));

    await settle(client().auth.getSession());

    expect(refreshCalls).toBeGreaterThan(0);
    expect(events).not.toContain("SIGNED_OUT");
    expect(storedUserId()).toBe("person");
  });

  it("[regression] the person is back by themselves once the server accepts again", async () => {
    refreshAnswer = tooMany;
    const events: string[] = [];
    client().auth.onAuthStateChange((event) => void events.push(event));
    await settle(client().auth.getSession());

    refreshAnswer = () => json(session("person", 3600), 200);
    await jest.advanceTimersByTimeAsync(120_000);

    expect(events).toContain("TOKEN_REFRESHED");
    const { data } = await settle(client().auth.getSession(), 0);
    expect(data.session?.user.id).toBe("person");
  });

  it("[regression] a guest sign-in does not replace the waiting account", async () => {
    refreshAnswer = tooMany;
    await expect(settle(lib.signInAnonymously())).rejects.toBeTruthy();
    expect(guestSignIns).toBe(0);
    expect(storedUserId()).toBe("person");
  });

  it("a server error on the refresh does not let a guest replace the account either", async () => {
    refreshAnswer = () => json({ message: "down" }, 503);
    await expect(settle(lib.signInAnonymously())).rejects.toBeTruthy();
    expect(guestSignIns).toBe(0);
    expect(storedUserId()).toBe("person");
  });

  it("does not flood the server while it waits", async () => {
    refreshAnswer = tooMany;
    await settle(client().auth.getSession());
    expect(refreshCalls).toBeLessThanOrEqual(8);
  });

  it("forgetStoredSession lets a sign-out finish although no refresh is accepted", async () => {
    refreshAnswer = tooMany;
    const events: string[] = [];
    client().auth.onAuthStateChange((event) => void events.push(event));
    const first = await settle(client().auth.signOut({ scope: "local" }));
    expect(first.error).toBeTruthy();
    expect(storedUserId()).toBe("person");

    await lib.forgetStoredSession(client());
    const second = await settle(client().auth.signOut({ scope: "local" }), 0);

    expect(second.error).toBeNull();
    expect(events).toContain("SIGNED_OUT");
    expect(storedUserId()).toBeNull();
  });
});

describe("what must stay as it was", () => {
  it("a sign-in the server really rejects still ends, and a new guest can start at once", async () => {
    mockStored.set(STORAGE_KEY, JSON.stringify(session("person", -600)));
    refreshAnswer = () =>
      json({ error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" }, 400);
    await settle(lib.signInAnonymously());
    expect(refreshCalls).toBe(1);
    expect(guestSignIns).toBe(1);
    expect(storedUserId()).toBe("new-guest");
  });

  it("the same when it is rejected while the app is open: the first guest sign-in works", async () => {
    mockStored.set(STORAGE_KEY, JSON.stringify(session("person", 3600)));
    refreshAnswer = () =>
      json({ error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" }, 400);
    await client().auth.stopAutoRefresh();
    await settle(client().auth.getSession(), 0);
    jest.setSystemTime(NOW + 2 * 3600_000);
    await settle(lib.signInAnonymously());
    expect(guestSignIns).toBe(1);
    expect(storedUserId()).toBe("new-guest");
  });

  it("a password sign-in still hears that there were too many tries", async () => {
    const { error } = await settle(
      client().auth.signInWithPassword({ email: "a@example.com", password: "x" }),
    );
    expect(error?.status).toBe(429);
    expect(error?.code).toBe("over_request_rate_limit");
  });
});
