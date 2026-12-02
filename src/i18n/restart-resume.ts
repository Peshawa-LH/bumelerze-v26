import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Linking from "expo-linking";
import { Platform, Settings } from "react-native";

/**
 * Where the app opens after a restart it makes itself, and the old link it
 * must not open again.
 *
 * A language switch that flips the reading direction restarts the app's
 * JavaScript inside the same app process (`restartApp`), and so does an
 * update applied on resume (`native-update-on-resume.ts`). Expo Router then
 * starts from the link that opened the process: on iOS expo-linking keeps
 * every opened link as its "initial" one; on Android React Native reads the
 * link from the app's launch intent, which a restart inside the process does
 * not change. After a language switch in Settings the app came back on Home,
 * or on an earthquake page opened from a link long before, where the web
 * reloads in place (iOS parity re-check K1; Android check A1-1, 2 Dec 2026).
 *
 * Before such a restart `prepareForRestart` notes where to come back to
 * (Home unless the screen says otherwise) and forgets the opened link. The
 * first address Expo Router reads after the restart (`app/+native-intent.tsx`)
 * is then the noted screen, whatever link the phone hands over. The note is
 * used once and only within a minute.
 *
 * - iOS keeps the note in the app's iOS settings, which can be read at once,
 *   as Expo Router's first read on iOS needs (`takeRestartResume`).
 * - Android keeps it in the app's storage: Expo Router reads Android's first
 *   address asynchronously anyway (`takeRestartResumeAsync`).
 */

const RESUME_KEY = "bumelerze.resumeAfterRestart";

/** A note older than this is from an earlier run and is ignored. */
export const RESTART_RESUME_MAX_AGE_MS = 60_000;

/**
 * Before a restart the app makes itself: the restart does not open the last
 * opened link again and comes back to `path` (Home by default). Resolves once
 * the note is kept, so the restart may start right after.
 */
export async function prepareForRestart(
  path: string = "/",
  now: number = Date.now(),
): Promise<void> {
  forgetOpenedLink();
  await rememberRestartResume(path, now);
}

/** Notes the app path to open after the coming restart (iOS and Android). */
export async function rememberRestartResume(
  path: string,
  now: number = Date.now(),
): Promise<void> {
  const note = JSON.stringify({ path, at: now });
  try {
    if (Platform.OS === "ios") {
      Settings.set({ [RESUME_KEY]: note });
    } else if (Platform.OS === "android") {
      await AsyncStorage.setItem(RESUME_KEY, note);
    }
  } catch {
    // Without the note the restart opens what it would have opened.
  }
}

/** The restart did not happen after all: drop the note, so a later start
 * opens what it is given. */
export async function discardRestartResume(): Promise<void> {
  try {
    if (Platform.OS === "ios") {
      Settings.set({ [RESUME_KEY]: null });
    } else if (Platform.OS === "android") {
      await AsyncStorage.removeItem(RESUME_KEY);
    }
  } catch {
    // An old note expires on its own (RESTART_RESUME_MAX_AGE_MS).
  }
}

/** A kept note's path, if it is recent and an app path. */
function readNote(raw: unknown, now: number): string | null {
  try {
    const note: unknown = JSON.parse(String(raw));
    if (typeof note !== "object" || note === null) {
      return null;
    }
    const { path, at } = note as { path?: unknown; at?: unknown };
    if (
      typeof path !== "string" ||
      !path.startsWith("/") ||
      typeof at !== "number" ||
      now < at ||
      now - at > RESTART_RESUME_MAX_AGE_MS
    ) {
      return null;
    }
    return path;
  } catch {
    return null;
  }
}

/** iOS: the noted path, once — read, removed, and only if recent and an app path. */
export function takeRestartResume(now: number = Date.now()): string | null {
  if (Platform.OS !== "ios") {
    return null;
  }
  try {
    const raw: unknown = Settings.get(RESUME_KEY);
    if (raw === undefined || raw === null) {
      return null;
    }
    Settings.set({ [RESUME_KEY]: null });
    return readNote(raw, now);
  } catch {
    return null;
  }
}

/** Android: the noted path, once — read, removed, and only if recent and an app path. */
export async function takeRestartResumeAsync(now: number = Date.now()): Promise<string | null> {
  if (Platform.OS !== "android") {
    return null;
  }
  try {
    const raw = await AsyncStorage.getItem(RESUME_KEY);
    if (raw === null) {
      return null;
    }
    await AsyncStorage.removeItem(RESUME_KEY);
    return readNote(raw, now);
  } catch {
    return null;
  }
}

/** iOS/Android: the next restart does not open the last opened link again
 * (iOS; on Android the note overrules the launch link instead). */
export function forgetOpenedLink(): void {
  if (Platform.OS === "web") {
    return;
  }
  try {
    Linking.clearInitialURL();
  } catch {
    // Older builds without it: the link may open again, as before.
  }
}
