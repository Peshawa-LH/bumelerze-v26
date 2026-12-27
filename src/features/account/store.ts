import type { Session } from "@supabase/supabase-js";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { create } from "zustand";

import { getSupabaseClient } from "@/lib/supabase";
import { loadProfile } from "./service";
import type { AccountState } from "./types";

/**
 * Client-side mirror of the Supabase auth session + the signed-in user's
 * profile rows. One store, one auth subscription for the whole app
 * (`ensureAccountSync`), so every screen reads the same state.
 */

const INITIAL_STATE: AccountState = {
  status: "loading",
  userId: null,
  email: null,
  profile: null,
  privateProfile: null,
  profileLoaded: false,
  profileFailed: false,
};

export const useAccountStore = create<AccountState>(() => INITIAL_STATE);

let started = false;
let unsubscribe: (() => void) | null = null;

/** Waits between automatic repeats of a failed first read, the last one
 * again and again. Only while nothing was read yet (review PS-2). */
const PROFILE_RETRY_MS = [5_000, 10_000, 20_000, 40_000, 60_000] as const;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let failures = 0;

function stopProfileRetry(): void {
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function retryProfileLater(): void {
  stopProfileRetry();
  const wait = PROFILE_RETRY_MS[Math.min(failures, PROFILE_RETRY_MS.length - 1)];
  failures += 1;
  retryTimer = setTimeout(() => void refreshProfile(), wait);
}

/** The connection is back, or the app is in front again. */
function retryProfileNow(): void {
  if (useAccountStore.getState().profileFailed) {
    void refreshProfile();
  }
}

/** Re-reads the profile rows of the signed-in account into the store. */
export async function refreshProfile(): Promise<void> {
  const { status, userId } = useAccountStore.getState();
  if (status !== "account" || !userId) {
    return;
  }
  try {
    const { profile, privateProfile } = await loadProfile(userId);
    // The user may have signed out / switched while the request ran.
    if (useAccountStore.getState().userId === userId) {
      stopProfileRetry();
      failures = 0;
      useAccountStore.setState({
        profile,
        privateProfile,
        profileLoaded: true,
        profileFailed: false,
      });
    }
  } catch {
    // Offline or transient: keep whatever is cached in memory; the screens
    // treat "not loaded" and "loaded but empty" differently on purpose.
    const now = useAccountStore.getState();
    if (now.userId === userId && !now.profileLoaded) {
      useAccountStore.setState({ profileFailed: true });
      retryProfileLater();
    }
  }
}

function applySession(session: Session | null): void {
  const user = session?.user ?? null;
  if (!user || user.is_anonymous === true) {
    stopProfileRetry();
    failures = 0;
    useAccountStore.setState({
      status: "anonymous",
      userId: user?.id ?? null,
      email: null,
      profile: null,
      privateProfile: null,
      profileLoaded: false,
      profileFailed: false,
    });
    return;
  }
  const previous = useAccountStore.getState();
  const sameUser = previous.status === "account" && previous.userId === user.id;
  useAccountStore.setState({
    status: "account",
    userId: user.id,
    email: user.email ?? null,
    ...(sameUser
      ? {}
      : {
          profile: null,
          privateProfile: null,
          profileLoaded: false,
          profileFailed: false,
        }),
  });
  if (!sameUser) {
    stopProfileRetry();
    failures = 0;
    // Deferred: supabase-js docs warn against awaiting client calls inside
    // the onAuthStateChange callback itself.
    setTimeout(() => void refreshProfile(), 0);
  }
}

/** Reads the current session right now and loads the profile — used right
 * after sign-in so the next navigation decision sees fresh data instead of
 * waiting for the auth listener. */
export async function syncAccountNow(): Promise<void> {
  const client = getSupabaseClient();
  if (!client) {
    return;
  }
  const { data } = await client.auth.getSession();
  applySession(data.session);
  await refreshProfile();
}

/** Starts (once) the session listener. Safe to call from every screen. */
export function ensureAccountSync(): void {
  if (started) {
    return;
  }
  const client = getSupabaseClient();
  if (!client) {
    return;
  }
  started = true;
  const { data } = client.auth.onAuthStateChange((_event, session) => {
    applySession(session);
  });
  const stopOnline = onlineManager.subscribe((online) => {
    if (online) retryProfileNow();
  });
  const stopFocus = focusManager.subscribe((focused) => {
    if (focused) retryProfileNow();
  });
  unsubscribe = () => {
    data.subscription.unsubscribe();
    stopOnline();
    stopFocus();
  };
  client.auth
    .getSession()
    .then(({ data: sessionData }) => applySession(sessionData.session))
    .catch(() => applySession(null));
}

/** Test-only: back to the initial state and a stopped listener. */
export function __resetAccountStoreForTests(): void {
  unsubscribe?.();
  unsubscribe = null;
  stopProfileRetry();
  failures = 0;
  started = false;
  useAccountStore.setState(INITIAL_STATE);
}
