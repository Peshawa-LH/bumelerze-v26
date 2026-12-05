import { Platform } from "react-native";

import { resolveIncomingLink } from "@/features/links/incoming";
import { takeJoinKeyFrom } from "@/features/links/join-key";
import { noteIncomingLink } from "@/features/links/pending-link";
import { takeRestartResume, takeRestartResumeAsync } from "@/i18n/restart-resume";

/**
 * iOS/Android: every address that opens the app passes through here first
 * (Expo Router's native link hook; the web reads its own address bar).
 *
 * - `https://app.bumelerze.com/…` (universal links), `bumelerze://…` and the
 *   website's old short links become the app path the web would show:
 *   `/e/<id>` goes straight to `/event/<id>`, `/u/<username>` and
 *   `/home/join?code=…` stay as they are (src/features/links/incoming.ts).
 * - A family invite's key (`#key=…`, or `&key=…` on older QR codes) is taken
 *   out first and held for the join form, so no route or kept link carries
 *   it (src/features/links/join-key.ts).
 * - The link is noted, so one that arrives before onboarding is finished
 *   opens right after it (src/features/links/pending-link.ts).
 * - Static files, the Google / Apple sign-in return (`bumelerze://auth/callback`,
 *   read by the sign-in session itself) and website pages open nothing: a
 *   link that starts the app lands on Home, one that arrives later leaves the
 *   app where it is.
 * - The development build's own links pass through untouched.
 * - Right after a restart the app made itself (a language switch that flips
 *   the reading direction, an update applied on resume), the first address
 *   is the noted screen, not the last link the app opened
 *   (src/i18n/restart-resume.ts). iOS reads the note at once; Android reads
 *   its first address asynchronously anyway, so the answer there is a
 *   promise (Expo Router accepts both).
 *
 * Must never throw or reject (a throw here can crash the app on launch).
 */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): Promise<string | null> | string | null {
  try {
    if (initial && Platform.OS === "android") {
      return takeRestartResumeAsync().then(
        (resume) => resume ?? openSystemPath(path, initial),
        () => openSystemPath(path, initial),
      );
    }
    if (initial) {
      const resume = takeRestartResume();
      if (resume !== null) {
        return resume;
      }
    }
    return openSystemPath(path, initial);
  } catch {
    return initial ? "/" : null;
  }
}

/** The app path for an address the phone hands over (no restart note). */
function openSystemPath(path: string, initial: boolean): string | null {
  try {
    const link = resolveIncomingLink(takeJoinKeyFrom(path));
    if (link.kind === "passthrough") {
      return path;
    }
    if (link.kind === "ignore") {
      return initial ? "/" : null;
    }
    noteIncomingLink(link.path);
    return link.path;
  } catch {
    return initial ? "/" : null;
  }
}
