import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { AppState, Platform, type NativeEventSubscription } from "react-native";

import { signInAnonymouslyWithCaptcha } from "@/features/captcha/auth";

import { createTimeLimitedFetch } from "./fetch-time-limit";
import { createReviewReadonlyFetch, isReviewReadonlyBuild } from "./review-readonly";
import { createSessionRefreshFetch } from "./session-refresh-fetch";
import { authStorage } from "./session-storage";

/**
 * Supabase client wiring — env-gated, ready before any Supabase project
 * exists (Supabase-ready wiring wave, 2026-08). NO live project is assumed
 * anywhere in this module or its callers; every entry point checks
 * `isSupabaseConfigured()` first and falls back to today's local-only
 * behavior when it's false (`PendingTransport` in `features/felt/queue.ts`,
 * a no-op telemetry ping in `features/telemetry/ping.ts`).
 *
 * **Env var pattern (Expo SDK 57 standard):** `EXPO_PUBLIC_`-prefixed
 * variables are inlined into the JS bundle by Metro at build/start time —
 * no `app.config.ts` `extra` plumbing needed, and the same `.env` works for
 * `expo start`, EAS builds, and EAS Update alike (docs.expo.dev
 * "Environment variables"). See `.env.example` at the repo root for the
 * values, and `supabase/README.md`'s "How the app connects" section.
 *
 * **Auth model recap (supabase/README.md, migrations 0003/0005):**
 * `felt_reports`/`felt_report_details`/`telemetry_pings` accept anonymous
 * (`anon` role) inserts keyed on a client-generated `device_id` / no
 * identity at all — those never need a Supabase Auth session, just the anon
 * key. `notification_subscriptions` is the one table that needs a real
 * `auth.uid()` for its per-row RLS ownership, via Supabase Anonymous Auth —
 * that's what `signInAnonymously()` below is for (felt-report, feedback,
 * Event hub and web-push writes call it too, so they carry `auth.uid()`).
 * Since migrations 0073 (felt) and 0078 (feedback, feedback photos,
 * telemetry) every client write needs that session; the telemetry ping only
 * uses one that already exists and never signs in for itself.
 */

function normalizeEnvValue(value: string | undefined): string | null {
  return value && value.trim().length > 0 ? value.trim() : null;
}

// Static (non-dynamic) member access on `process.env` is required both by
// Metro's own EXPO_PUBLIC_ inlining (it statically scans for exactly this
// shape at build time — a dynamic `process.env[name]` lookup would not get
// replaced) and by the `expo/no-dynamic-env-var` lint rule. Two tiny
// wrapper functions (not one parameterized one) so both call sites stay
// statically analyzable. Read live (not snapshotted at module load) so
// tests can flip `process.env` and `jest.resetModules()` between cases
// without a separate code path from production, where these are static
// per bundle anyway.
function readSupabaseUrl(): string | null {
  return normalizeEnvValue(process.env.EXPO_PUBLIC_SUPABASE_URL);
}

function readSupabaseAnonKey(): string | null {
  return normalizeEnvValue(process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY);
}

/** Guard every Supabase-touching call site with this — mirrors the
 * brief's "isSupabaseConfigured() guard everywhere" requirement. */
export function isSupabaseConfigured(): boolean {
  return readSupabaseUrl() !== null && readSupabaseAnonKey() !== null;
}

/** Address of a file in a public storage bucket, or null when unconfigured.
 * Needs no client and no session: such a file is read like a web page. */
export function publicFileUrl(bucket: string, path: string): string | null {
  const url = readSupabaseUrl();
  return url === null
    ? null
    : `${url.replace(/\/+$/, "")}/storage/v1/object/public/${bucket}/${path}`;
}

let cachedClient: SupabaseClient | null = null;

/**
 * Returns the singleton Supabase client, or `null` when unconfigured — never
 * throws, so callers can write `const client = getSupabaseClient(); if
 * (!client) return ...;` without a try/catch. The session is kept so that
 * an anonymous-auth session survives app restarts instead of re-signing-in
 * every cold start: sealed with a keychain key on iOS/Android
 * (`./session-storage.ts`, audit APP-03), the browser's storage on the web
 * (`./session-storage.web.ts`).
 */
export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured()) {
    return null;
  }
  if (!cachedClient) {
    const url = readSupabaseUrl();
    const anonKey = readSupabaseAnonKey();
    // Looked up at each call, like supabase-js's own default; every request
    // has a time limit (src/lib/fetch-time-limit.ts).
    const plainFetch = createTimeLimitedFetch((input, init) => fetch(input, init));
    // isSupabaseConfigured() above already proved both are non-null; the
    // casts here just satisfy the compiler without re-deriving that.
    cachedClient = createClient(url as string, anonKey as string, {
      auth: {
        storage: authStorage,
        autoRefreshToken: true,
        persistSession: true,
        // Sign-in is email + password: no flow returns session tokens in the
        // URL. Turn this back on for web when Google / Apple sign-in ships.
        detectSessionInUrl: false,
      },
      global: {
        // Review-safe builds (EXPO_PUBLIC_REVIEW_READONLY=1, never the web
        // build): reads only, every write and auth call fails as if offline
        // (src/lib/review-readonly.ts). Every other build: the plain fetch,
        // except that a session refresh refused only because of a limit does
        // not sign the person out (src/lib/session-refresh-fetch.ts).
        fetch: isReviewReadonlyBuild()
          ? createReviewReadonlyFetch(plainFetch)
          : createSessionRefreshFetch(plainFetch),
      },
    });
    followAppStateForTokenRefresh(cachedClient);
  }
  return cachedClient;
}

let appStateSubscription: NativeEventSubscription | null = null;

/**
 * iOS/Android: the sign-in token is renewed only while the app is in the
 * foreground (Supabase's documented React Native pattern). A browser tab
 * does this by itself; on a phone, supabase-js cannot tell the foreground
 * from the background, and iOS pauses its timer in the background, so the
 * first request after a long pause could go out with an expired token.
 * `startAutoRefresh` checks the token at once and renews it if it is due.
 * One listener per app, attached with the client.
 */
function followAppStateForTokenRefresh(client: SupabaseClient): void {
  if (Platform.OS === "web" || appStateSubscription) {
    return;
  }
  appStateSubscription = AppState.addEventListener("change", (state) => {
    if (state === "active") {
      void client.auth.startAutoRefresh();
    } else {
      void client.auth.stopAutoRefresh();
    }
  });
}

/** supabase-js errors after which the stored session was left alone: the
 * refresh could not be done now, or another tab is changing the session. */
const SESSION_MAY_STILL_BE_STORED: ReadonlySet<string> = new Set([
  "AuthRetryableFetchError",
  "AuthRefreshDiscardedError",
]);

/**
 * Deletes this device's stored session without asking the server. Only for a
 * sign-out the person asked for: supabase-js refreshes an expired session
 * before it signs out, and when that fails (offline, or a limit) it returns
 * the error and leaves the session in place. Call `auth.signOut` once more
 * afterwards, so that the app hears about it.
 */
export async function forgetStoredSession(client: SupabaseClient): Promise<void> {
  // Not in the public types; session-refresh-limit.test.ts fails if a
  // supabase-js update renames it.
  const { storageKey } = client.auth as unknown as { storageKey: string };
  await authStorage.removeItem(storageKey);
}

let anonymousSignInPromise: Promise<void> | null = null;

async function performAnonymousSignIn(): Promise<void> {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error("signInAnonymously: Supabase is not configured");
  }

  // A prior launch may already have a persisted anonymous session (restored
  // from `authStorage` above) — skip the network round-trip entirely when so.
  const { data: sessionData, error: sessionError } = await client.auth.getSession();
  if (sessionData.session) {
    return;
  }
  // No usable session is not the same as no session: when a refresh could not
  // be done just now, the person's session is still stored and works again
  // later. A guest sign-in would overwrite it, so fail like any failed
  // sign-in instead (queued writes wait and retry).
  if (sessionError && SESSION_MAY_STILL_BE_STORED.has(sessionError.name)) {
    throw sessionError;
  }

  // With a Turnstile site key configured, a fresh token goes with the call
  // (security item A1.4): once CAPTCHA protection is on in Supabase Auth, a
  // sign-in without one is refused. No key, or no token in time: the call is
  // exactly the old one, and a refusal lands in the catch of every caller
  // like any failed sign-in (queued writes wait and retry).
  const { error } = await signInAnonymouslyWithCaptcha(client);
  if (error) {
    throw error;
  }
}

/**
 * Lazy, memoized anonymous sign-in (supabase/migrations/0005 README note:
 * "the Expo app needs to call `signInAnonymously()` once per install before
 * writing to [`notification_subscriptions`]"). Safe to call from multiple
 * places — concurrent callers within one app session all await the SAME
 * underlying `auth.signInAnonymously()` call rather than racing two sign-ins
 * (same in-flight-promise-cache pattern as `features/felt/device-id.ts`'s
 * `getDeviceId()`). On failure the cache is cleared so a later retry (next
 * foreground, next screen visit) can try again instead of being stuck
 * replaying one rejected promise forever.
 */
export function signInAnonymously(): Promise<void> {
  if (!anonymousSignInPromise) {
    anonymousSignInPromise = performAnonymousSignIn().catch((error: unknown) => {
      anonymousSignInPromise = null;
      throw error;
    });
  }
  return anonymousSignInPromise;
}

/**
 * Forgets the memoized anonymous sign-in so `signInAnonymously()` can run
 * again. Account sign-out and account deletion call this right after
 * `auth.signOut()`: the memoized promise is already resolved, so without a
 * reset the next call would return instantly and the app would keep running
 * with no session at all.
 */
export function resetAnonymousSignIn(): void {
  anonymousSignInPromise = null;
}

/** Test-only escape hatch — clears the client + sign-in caches so each test
 * can start from a clean slate after mutating `process.env`. Never called
 * from app code. */
export function __resetSupabaseForTests(): void {
  cachedClient = null;
  anonymousSignInPromise = null;
  appStateSubscription?.remove();
  appStateSubscription = null;
}
