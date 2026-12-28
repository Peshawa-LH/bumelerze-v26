import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";

import { saveMakingRoom } from "@/lib/save-making-room";

/**
 * Anonymous per-install device id (D8 identity model; the v1 spec §5.2:
 * "Identity: anonymous per-install device ID (required on every report)").
 * Generated once via `expo-crypto`'s cryptographically-random UUID v4,
 * persisted in AsyncStorage, and reused for the lifetime of the install,
 * until an account signs out on this device (`resetDeviceId`).
 *
 * Deliberately NOT tied to any Supabase auth identity — felt reporting must
 * work with zero network round-trips to an auth endpoint (the project requirements offline
 * requirement; D8: "must not require signup"). Uninstalling the app loses
 * this id by design: a fresh install is a fresh anonymous device, matching
 * D8's v1 stance (the schema's nullable `user_id` column is where a future
 * optional-account identity attaches, not this id).
 */

const DEVICE_ID_STORAGE_KEY = "bumelerze.device-id";

let cachedDeviceIdPromise: Promise<string> | null = null;

async function resolveDeviceId(): Promise<string> {
  const existing = await AsyncStorage.getItem(DEVICE_ID_STORAGE_KEY);
  if (existing) {
    return existing;
  }
  const generated = Crypto.randomUUID();
  // Not saved (a full browser storage): it holds until the app closes; a
  // report must never fail over it.
  await saveMakingRoom(DEVICE_ID_STORAGE_KEY, generated);
  return generated;
}

/**
 * Returns the device's anonymous id, generating and persisting one on first
 * call. Safe to call from anywhere (felt-report submission, future
 * telemetry) — the in-memory promise cache means concurrent callers within
 * one app session all resolve to the exact same id without racing two
 * writes to AsyncStorage.
 */
export function getDeviceId(): Promise<string> {
  if (!cachedDeviceIdPromise) {
    cachedDeviceIdPromise = resolveDeviceId();
  }
  return cachedDeviceIdPromise;
}

const resetListeners = new Set<() => void>();

/**
 * Gives this install a NEW device id, at once and on the phone (security
 * audit APP-04): signing out leaves nothing that ties the next person's
 * reports to the previous person's. Every `getDeviceId()` from here on
 * resolves to the new id (no window in which the old one could be read
 * back); screens showing the contributor ID are told
 * (`subscribeToDeviceIdReset`). Rejects only when the phone's storage
 * refuses the write (the new id still holds until the app restarts).
 */
export async function resetDeviceId(): Promise<string> {
  const next = Crypto.randomUUID();
  cachedDeviceIdPromise = Promise.resolve(next);
  try {
    await AsyncStorage.setItem(DEVICE_ID_STORAGE_KEY, next);
  } finally {
    for (const listener of resetListeners) {
      listener();
    }
  }
  return next;
}

/** Calls `listener` after every `resetDeviceId()`; returns the unsubscribe. */
export function subscribeToDeviceIdReset(listener: () => void): () => void {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
}

/**
 * Test-only escape hatch: clears the in-memory cache so a test can force a
 * fresh AsyncStorage read after seeding or clearing the mocked storage.
 * Never called from app code (a sign-out uses `resetDeviceId`).
 */
export function __resetDeviceIdCacheForTests(): void {
  cachedDeviceIdPromise = null;
}
