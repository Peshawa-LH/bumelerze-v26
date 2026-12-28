import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import { AppState, type AppStateStatus } from "react-native";
import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

import { isSameEarthquake, type QuakeFacts } from "@/features/events/merge";
import { releaseDurablePhoto } from "@/lib/durable-photo-uri";
import { restoreQueue } from "@/lib/resume-interrupted";
import { saveMakingRoom } from "@/lib/save-making-room";
import { isSupabaseConfigured } from "@/lib/supabase";
import { withTimeLimit } from "@/lib/time-limit";

import { getDeviceId } from "./device-id";
// A real (value) import, not `import type` — this IS the transport we want
// to select at runtime below. Safe from a circular-dependency standpoint:
// `supabase-transport.ts` only imports FeltTransport/TransportResult FROM
// this file as `import type`, which TypeScript erases entirely at compile
// time, so there is no actual runtime `require()` cycle between the two
// modules — only this file has a real value-level edge to the other.
import { SupabaseTransport } from "./supabase-transport";
import type {
  CartoonLevel,
  EventRegistration,
  FeltLocation,
  Tier1Report,
  Tier2Answers,
  Tier2Report,
} from "./types";

/**
 * Offline-first felt-report submission queue (the v1 spec §4.6 states;
 * the offline requirement; the felt-report method acceptance
 * criterion — "no report is ever lost"). Every tier-1/tier-2 submission is
 * written to AsyncStorage (via zustand's `persist` middleware) BEFORE any
 * network attempt is made: the local write IS the durable "submission" from
 * the user's point of view. `processQueue` below only ever tries to move an
 * already-safe local record onto a server when one exists — a failed or
 * slow network attempt can never lose data that's already on disk.
 *
 * zustand (not a plain module) so the tier-1 confirmation screen (and any
 * future "N reports queued" indicator) can subscribe reactively to queue
 * state — the same pattern this codebase already uses for onboarding prefs
 * (`features/onboarding/store.ts`). A plain module would need a hand-rolled
 * subscriber list to get the same reactivity for free.
 *
 * No NetInfo dependency (matches `features/events/queries.ts`'s own
 * documented choice): connectivity-regain is covered by (a) attempting a
 * sync immediately after every enqueue — the common "just got signal back
 * and immediately reports" case — and (b) re-attempting on every
 * app-foreground transition (`ensureFeltQueueForegroundSync`). Failed
 * attempts additionally back off and retry on the next such trigger, so a
 * device that's offline for hours still catches up the moment it's
 * foregrounded with connectivity, without any timer running while
 * backgrounded (the project requirements: "no aggressive background polling... no
 * wake-lock abuse").
 */

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export type TransportResult =
  | { outcome: "submitted"; serverReportId: string }
  /** No backend is configured to hand off to — NOT a failure:
   * nothing was attempted, nothing was lost, nothing needs retrying until a
   * real transport replaces `PendingTransport`. */
  | { outcome: "awaiting-backend" }
  /** The server holds this report as withdrawn (its owner withdrew it there
   * while the phone missed the answer): the details went in, the comment is
   * refused (migration 0087). The phone takes the report as withdrawn too. */
  | { outcome: "withdrawn-on-server" }
  /** `retryable: false` is a refusal for good: sending the same thing again
   * cannot help (see `processQueue` for what happens then). */
  | { outcome: "failed"; retryable: boolean };

/** Result of a window-3 photo upload attempt (2026-08-16 storage wave) —
 * deliberately a SEPARATE, simpler result type from `TransportResult`: a
 * photo upload never blocks or retries the surrounding report the way a
 * report submission's retryable/terminal distinction does (see `queue.ts`'s
 * own "photo state" doc on `QueueItem` below) — it is always just "did the
 * bytes + row land, or not, try again next drain". */
export type PhotoUploadResult = { outcome: "uploaded" } | { outcome: "failed" };

/** "Withdraw" on the server (migration 0064's `withdraw_felt_report`):
 * `not_found` means the server has no such report of this phone (nothing to
 * take out), `failed` that it could not be asked (offline). */
export type WithdrawResult = "withdrawn" | "not_found" | "failed";

/** Undo of a withdraw (`restore_felt_report`, 10 minutes): `expired` after
 * that, `conflict` when the phone sent a new report for the same earthquake
 * meanwhile. */
export type RestoreResult = "restored" | "expired" | "conflict" | "failed";

/** `setReportPlace` on the server (migration 0093): "not_open" = the report
 * can no longer be moved (already named, withdrawn, excluded, a day old, or
 * not this session's). */
export type SetPlaceResult = "moved" | "not_open" | "failed";

export interface FeltTransport {
  submitTier1(report: Tier1Report): Promise<TransportResult>;
  /** Tier-2 submission supersedes the device's tier-1 pick (D18 §3.2) — a
   * real transport's implementation inserts/updates both `felt_reports` and
   * `felt_report_details` from this one call; the queue only tracks it as a
   * single item either way (see `QueueItem`). */
  submitTier2(report: Tier2Report): Promise<TransportResult>;
  /**
   * Optional — only `SupabaseTransport` implements this (2026-08-16 storage
   * wave). `PendingTransport` and every test-double transport in this
   * repo's existing suite simply omit it; `processQueue`'s photo-upload
   * pass checks `typeof transport.uploadPhoto === "function"` before ever
   * calling it, so omitting it is "not attempted yet", never a crash.
   */
  uploadPhoto?(report: Tier2Report): Promise<PhotoUploadResult>;
  /**
   * Optional — which of these sent reports still exist on the server, for
   * one device id. `null` when it can't tell (offline, no backend), which
   * must never be read as "all gone". See `reconcileSubmittedReports`.
   */
  existingReportIds?(
    reportIds: readonly string[],
    deviceId: string,
  ): Promise<Set<string> | null>;
  /**
   * Optional (migration 0086) — which of these sent reports a reviewer left
   * out of the maps and counts ("Not counted"), for one device id, proven
   * the same way as `existingReportIds`. `null` when it can't tell
   * (offline, an older server without the function): nothing changes then.
   */
  excludedReportIds?(
    reportIds: readonly string[],
    deviceId: string,
  ): Promise<Set<string> | null>;
  /** Optional (migration 0064): withdraw one sent report, proving ownership
   * by its client-generated id together with the device id. */
  withdrawReport?(reportId: string, deviceId: string): Promise<WithdrawResult>;
  /** Optional (migration 0064): Undo of `withdrawReport`. */
  restoreReport?(reportId: string, deviceId: string): Promise<RestoreResult>;
  /** Optional (migration 0093): name the town of a sent "default" report. */
  setReportPlace?(reportId: string, lat: number, lon: number): Promise<SetPlaceResult>;
}

/**
 * The fallback transport for whenever no Supabase project is configured yet
 * (`isSupabaseConfigured()` false). Every report simply stays queued locally, forever, in the
 * "awaiting-backend" state until `getDefaultFeltTransport()` below starts
 * picking `SupabaseTransport` instead (the moment the owner pastes the two
 * env values in, per `supabase/README.md`'s "Wiring status" section — no
 * code change needed).
 */
export const PendingTransport: FeltTransport = {
  submitTier1: () => Promise.resolve({ outcome: "awaiting-backend" }),
  submitTier2: () => Promise.resolve({ outcome: "awaiting-backend" }),
};

/**
 * Resolves the transport every exported queue function below defaults to
 * when a caller doesn't pass one explicitly: `SupabaseTransport` once a
 * project is configured, `PendingTransport` otherwise (today's behavior,
 * unchanged). A function (not a module-load-time constant) so it re-checks
 * `isSupabaseConfigured()` on every call — env vars are static within one
 * running app, but tests toggle `process.env` between cases without a full
 * `jest.resetModules()` remount for every scenario.
 */
export function getDefaultFeltTransport(): FeltTransport {
  return isSupabaseConfigured() ? SupabaseTransport : PendingTransport;
}

// ---------------------------------------------------------------------------
// Queue store
// ---------------------------------------------------------------------------

export type QueueItemState =
  | "queued" // written locally, not yet attempted (or needs a re-attempt)
  | "syncing" // an attempt is in flight right now
  | "awaiting-backend" // reached the transport layer; see PendingTransport
  | "submitted" // a real transport confirmed server receipt
  | "failed"; // not sent this time; tried again at `nextRetryAt`

/** Window-3 photo upload state (2026-08-16 storage wave) — independent of
 * `QueueItemState` above, which only tracks the felt_reports/
 * felt_report_details submission. `null` means "no photo to upload" (the
 * common case: no photo was attached, or tier2 hasn't attached yet).
 * `"pending-upload"` is the initial state the moment a photo-carrying
 * tier2 attaches; `processQueue`'s photo-upload pass only attempts an
 * upload once the surrounding item's `state` is `"submitted"` (the
 * `felt_photos.report_id` foreign key needs the `felt_reports` row to
 * exist first) and retries `"failed"` on every subsequent drain — no
 * separate backoff timer, since a stuck photo upload never blocks the
 * report itself. */
export type PhotoUploadState = "pending-upload" | "uploaded" | "failed";

export interface QueueItem {
  tier1: Tier1Report;
  /** Attached once the user completes tier 2 (D18 §3.2 supersede-in-place —
   * this is still ONE queue item, never a second one). */
  tier2: Tier2Report | null;
  state: QueueItemState;
  attempts: number;
  lastAttemptAt: number | null;
  nextRetryAt: number | null;
  /** See `PhotoUploadState`'s own doc. */
  photoState: PhotoUploadState | null;
  /** Review note 10.1: when the person withdrew this report (UTC ms). A
   * withdrawn item is hidden from My reports, never sent, and no longer the
   * event's "your report". Missing on items saved before the feature. */
  withdrawnAt?: number | null;
  /** True when the withdraw reached the server (Undo must ask it too). */
  withdrawnOnServer?: boolean;
  /** Migration 0086: a reviewer left this sent report out of the maps and
   * counts. Set AND cleared by `reconcileSubmittedReports` from the server's
   * answer; missing (never asked, or an older server) reads as counted. */
  notCounted?: boolean;
}

const QUEUE_STORAGE_KEY = "bumelerze.felt.queue";
const INITIAL_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 10 * 60_000;

function computeBackoffMs(attempts: number): number {
  return Math.min(INITIAL_BACKOFF_MS * 2 ** attempts, MAX_BACKOFF_MS);
}

/** Stands for a photo that is on the server ("My reports" says one was
 * attached). */
export const SENT_PHOTO_URI = "sent";

/** On the web a photo is its own bytes (a `data:` uri): once it is on the
 * server they only fill the browser's small storage. */
function withoutSentPhotoBytes(item: QueueItem): QueueItem {
  return item.photoState === "uploaded" && item.tier2?.photoUri?.startsWith("data:")
    ? { ...item, tier2: { ...item.tier2, photoUri: SENT_PHOTO_URI } }
    : item;
}

const queueStorage: StateStorage = {
  getItem: (name) => AsyncStorage.getItem(name),
  removeItem: (name) => AsyncStorage.removeItem(name),
  // Not saved even so: the open app still has the report and sends it.
  setItem: (name, value) => saveMakingRoom(name, value).then(() => undefined),
};

interface FeltQueueState {
  items: QueueItem[];
  hasHydrated: boolean;
  setHasHydrated: (value: boolean) => void;
  _addItem: (item: QueueItem) => void;
  _patchItem: (reportId: string, patch: Partial<QueueItem>) => void;
  _attachTier2: (reportId: string, tier2: Tier2Report) => void;
  _removeItems: (reportIds: ReadonlySet<string>) => void;
}

/** Internal — screens/hooks should go through the exported functions below,
 * not call store actions (prefixed `_`) directly, so every mutation stays
 * paired with the durability/queueing comments above. Exported only because
 * `useQueueItemState` needs a selector hook into the same store instance. */
export const useFeltQueueStore = create<FeltQueueState>()(
  persist(
    (set) => ({
      items: [],
      hasHydrated: false,
      setHasHydrated: (value) => set({ hasHydrated: value }),
      _addItem: (item) => set((state) => ({ items: [...state.items, item] })),
      _patchItem: (reportId, patch) =>
        set((state) => ({
          items: state.items.map((entry) =>
            entry.tier1.reportId === reportId ? { ...entry, ...patch } : entry,
          ),
        })),
      _removeItems: (reportIds) =>
        set((state) => ({
          items: state.items.filter((entry) => !reportIds.has(entry.tier1.reportId)),
        })),
      _attachTier2: (reportId, tier2) =>
        set((state) => ({
          items: state.items.map((entry) =>
            entry.tier1.reportId === reportId
              ? {
                  ...entry,
                  tier2,
                  state: "queued",
                  attempts: 0,
                  nextRetryAt: null,
                  photoState: !tier2.photoUri
                    ? null
                    : entry.photoState && entry.tier2?.photoUri === tier2.photoUri
                      ? entry.photoState
                      : "pending-upload",
                }
              : entry,
          ),
        })),
    }),
    {
      name: QUEUE_STORAGE_KEY,
      storage: createJSONStorage(() => queueStorage),
      partialize: (state) => ({ items: state.items.map(withoutSentPhotoBytes) }),
      // A send cut off by the app closing goes again (it stayed unsent).
      merge: restoreQueue,
      onRehydrateStorage: () => (state) => {
        state?.setHasHydrated(true);
      },
    },
  ),
);

// ---------------------------------------------------------------------------
// Enqueue (public API — screens call these, never the store actions above)
// ---------------------------------------------------------------------------

export interface EnqueueTier1Input {
  cartoonLevel: CartoonLevel;
  location: FeltLocation;
  /** Null when unassociated (Home pill, no recent regional event —
   * `association.ts`); a specific event id from Event Detail's pill. */
  eventId: string | null;
  /** The event snapshot `SupabaseTransport` resolves to a canonical server
   * uuid at submit time (`toEventRegistration`, migration 0011). Optional
   * for backward compatibility with existing callers/tests that only pass
   * `eventId` — omitted/undefined is stored as `null`, same "no event
   * context to register" meaning either way. */
  eventRegistration?: EventRegistration | null;
}

/**
 * The panic-time one-tap action (the v1 spec §4.6: "one tap selects AND
 * submits"). Resolves once the report is durably queued — a caller can
 * immediately show the confirmation state, it never needs to wait on
 * network I/O.
 */
function registrationFacts(registration: EventRegistration | null): QuakeFacts | null {
  return registration
    ? { ...registration, magnitude: { value: registration.magnitude } }
    : null;
}

/** Whether a report is for this earthquake: the same id, or another agency's
 * record of it (the list can change from EMSC's to USGS's after the report,
 * review HE-5). */
function isReportFor(
  report: Tier1Report,
  eventId: string,
  quake: QuakeFacts | null | undefined,
): boolean {
  if (report.eventId === eventId) {
    return true;
  }
  const reported = registrationFacts(report.eventRegistration);
  return Boolean(reported && quake && isSameEarthquake(reported, quake));
}

export async function enqueueTier1Report(
  input: EnqueueTier1Input,
  transport: FeltTransport = getDefaultFeltTransport(),
): Promise<Tier1Report> {
  const deviceId = await getDeviceId();
  const now = Date.now();
  const tier1: Tier1Report = {
    reportId: Crypto.randomUUID(),
    deviceId,
    eventId: input.eventId,
    eventRegistration: input.eventRegistration ?? null,
    cartoonLevel: input.cartoonLevel,
    location: input.location,
    feltAt: now,
    createdAt: now,
    submittedAt: null,
  };

  // A second answer for the same earthquake replaces the first: hidden here
  // and never sent if it still waits; the server withdraws its own copy when
  // the new one arrives (migration 0101).
  if (tier1.eventId !== null) {
    const store = useFeltQueueStore.getState();
    for (const older of store.items) {
      if (
        !older.withdrawnAt &&
        isReportFor(
          older.tier1,
          tier1.eventId,
          registrationFacts(tier1.eventRegistration),
        )
      ) {
        store._patchItem(older.tier1.reportId, { withdrawnAt: now });
      }
    }
  }

  useFeltQueueStore.getState()._addItem({
    tier1,
    tier2: null,
    state: "queued",
    attempts: 0,
    lastAttemptAt: null,
    nextRetryAt: null,
    photoState: null,
  });

  // Fire-and-forget: the durable write already happened above. A failure or
  // slow network here only affects how soon the item leaves "queued" state,
  // never whether the report exists.
  void processQueue(transport);

  return tier1;
}

export interface EnqueueTier2Input {
  feltReportId: string;
  answers: Tier2Answers;
  /** Window 3's optional photo attachment (2026-08-15 flow restructure) —
   * see `Tier2Report.photoUri`'s own doc. Omitted/undefined is stored as
   * `null`, same "no photo" meaning either way. */
  photoUri?: string | null;
}

/**
 * Post-tier-1 follow-up — covers both the baseline windows 2/3 upgrade
 * (damage/comment/photo only, most `answers` fields still null) and the
 * full "add more detail" questionnaire completion; both attach to
 * (supersede) the existing queue item for `feltReportId` via the same
 * mechanism (2026-08-15 flow restructure, owner directive: "supersede
 * semantics like tier-2 today"). Throws if that item doesn't exist, which
 * would only happen from a programming error (this flow is only ever
 * reachable with a real tier-1 report id in hand, per the brief's
 * navigation rule).
 */
export async function enqueueTier2Report(
  input: EnqueueTier2Input,
  transport: FeltTransport = getDefaultFeltTransport(),
): Promise<Tier2Report> {
  const tier1Item = useFeltQueueStore
    .getState()
    .items.find((item) => item.tier1.reportId === input.feltReportId);
  if (!tier1Item) {
    throw new Error(
      `enqueueTier2Report: no queued tier-1 report with id "${input.feltReportId}"`,
    );
  }

  // Sent a second time (the browser's Back after "Thank you"): the server
  // replaces the answers, but the comment is a row of its own under this id,
  // so an unchanged one keeps it and is not posted twice.
  const before = tier1Item.tier2;
  const tier2: Tier2Report = {
    detailId:
      before && before.answers.comment === input.answers.comment
        ? before.detailId
        : Crypto.randomUUID(),
    feltReportId: input.feltReportId,
    // Copied from the tier-1 record, not re-collected — felt_comments needs
    // its own device_id (2026-08-16 comment-upload-gap fix); see
    // Tier2Report.deviceId's own doc.
    deviceId: tier1Item.tier1.deviceId,
    answers: input.answers,
    photoUri:
      input.photoUri ?? (before?.photoUri === SENT_PHOTO_URI ? SENT_PHOTO_URI : null),
    createdAt: Date.now(),
  };

  useFeltQueueStore.getState()._attachTier2(input.feltReportId, tier2);
  void processQueue(transport);

  return tier2;
}

// ---------------------------------------------------------------------------
// Processing (retry/backoff)
// ---------------------------------------------------------------------------

/**
 * The most one report may take. Reports go one at a time, so one that never
 * answered held every later one back (review finding FR-7). Longer than the
 * limit of a single request (src/lib/fetch-time-limit.ts), since a send can
 * be a sign-in and three requests; sending again is harmless, the server
 * knows a report by its id.
 */
export const FELT_SEND_TIME_LIMIT_MS = 60_000;

function limited(send: Promise<TransportResult>): Promise<TransportResult> {
  return withTimeLimit(send, FELT_SEND_TIME_LIMIT_MS);
}

let isProcessing = false;
/**
 * Set when `processQueue` is called again WHILE a pass is already running
 * (e.g. enqueueTier1Report's fire-and-forget call racing the cold-start
 * `void processQueue()` in `app/_layout.tsx`'s own initial drain, or a
 * quick tier1 -> tier2 upgrade racing the tier1 submission's own in-flight
 * network call). The in-flight pass below snapshots `eligible` from the
 * store ONCE at its start — without this flag, an item that becomes
 * eligible strictly during that pass (added by the very call this flag
 * records) would sit in "queued" state with nothing left to trigger it:
 * the racing call already returned (no-op, `isProcessing` was true) and
 * the running pass's own snapshot never included it. The only remaining
 * triggers are the next enqueue or the next app-foreground transition —
 * on web specifically, a tab that never loses focus may never fire that
 * second trigger, so a report submitted into this race window could sit
 * un-synced indefinitely even with a healthy network connection (the
 * "newest report never appeared" symptom this fixes). The fix: instead of
 * dropping the racing call, remember that more work arrived, and have the
 * in-flight pass loop again before releasing the lock.
 */
let rerunRequested = false;

/**
 * Attempts to submit every eligible queued item once (looping until no new
 * work arrived during the pass — see `rerunRequested`'s own doc for why a
 * single pass isn't enough). Re-entrancy-guarded so overlapping triggers
 * (enqueue + foreground event arriving together, for example) never
 * double-attempt the same item or double-count `attempts`; a trigger that
 * arrives while a pass is already running is queued as a rerun instead of
 * silently dropped. Safe to call as often as needed — it's a fast no-op
 * pass when nothing is eligible.
 */
export async function processQueue(
  transport: FeltTransport = getDefaultFeltTransport(),
): Promise<void> {
  if (isProcessing) {
    rerunRequested = true;
    return;
  }
  isProcessing = true;

  try {
    do {
      rerunRequested = false;

      const now = Date.now();
      const { items, _patchItem } = useFeltQueueStore.getState();
      // "failed" without a retry time is due now: since 26.5.7 every failure
      // gets one, so only a phone updated from an older version still has
      // such an item (a refusal for good, then resent on every pass). It
      // goes once more and ends as below.
      const eligible = items.filter(
        (item) =>
          !item.withdrawnAt &&
          (item.state === "queued" ||
            (item.state === "failed" &&
              (item.nextRetryAt === null || item.nextRetryAt <= now))),
      );

      for (const snapshot of eligible) {
        const reportId = snapshot.tier1.reportId;
        // Re-read right before sending: while an earlier item's network call
        // was in flight the person may have withdrawn this one (review C-2:
        // it was still sent, and the server counted a report the phone
        // showed as withdrawn). A withdrawn report is never sent; details
        // attached meanwhile go with it.
        const item = useFeltQueueStore
          .getState()
          .items.find((entry) => entry.tier1.reportId === reportId);
        if (!item || item.withdrawnAt || item.state === "syncing") {
          continue;
        }
        _patchItem(reportId, { state: "syncing", lastAttemptAt: Date.now() });

        try {
          let result: TransportResult;
          let firstPartOnServer = item.tier1.submittedAt !== null;
          if (item.tier2 && item.tier1.submittedAt === null) {
            // Details were added before the first part ever reached the
            // server (offline at the tap, or its first try failed). Send the
            // first part FIRST: the details row needs it to exist, and only
            // the first part carries the event link (review note 3.1).
            result = await limited(transport.submitTier1(item.tier1));
            if (result.outcome === "submitted") {
              firstPartOnServer = true;
              _patchItem(reportId, {
                tier1: { ...item.tier1, submittedAt: Date.now() },
              });
              result = await limited(transport.submitTier2(item.tier2));
            }
          } else {
            result = await limited(
              item.tier2
                ? transport.submitTier2(item.tier2)
                : transport.submitTier1(item.tier1),
            );
          }

          // Details attached WHILE this send was in flight must not be marked
          // as sent (or refused) with it: keep the item queued and go round
          // once more (the attach's own processQueue call was folded into
          // `rerunRequested` because this pass held the lock).
          const current = useFeltQueueStore
            .getState()
            .items.find((entry) => entry.tier1.reportId === reportId);
          const detailsArrivedMeanwhile =
            current?.tier2 != null && current.tier2 !== item.tier2;

          if (result.outcome === "submitted") {
            _patchItem(reportId, {
              state: detailsArrivedMeanwhile ? "queued" : "submitted",
              tier1: { ...item.tier1, submittedAt: Date.now() },
              nextRetryAt: null,
            });
            if (detailsArrivedMeanwhile) {
              rerunRequested = true;
            }
          } else if (result.outcome === "awaiting-backend") {
            _patchItem(reportId, { state: "awaiting-backend", nextRetryAt: null });
          } else if (result.outcome === "withdrawn-on-server") {
            // Withdrawn there, so withdrawn here: hidden on the phone and
            // never sent again, whatever details came meanwhile.
            _patchItem(reportId, {
              state: "submitted",
              nextRetryAt: null,
              withdrawnAt: Date.now(),
              withdrawnOnServer: true,
            });
          } else if (!result.retryable && firstPartOnServer) {
            // The report is on the server; only its details are refused for
            // good (not found there any more, not this session's, or not
            // valid). Sending them again cannot help: the report stays sent
            // and the details, with their photo, stay on the phone only.
            // (Until 26.5.7 they were resent on every pass, forever.)
            if (detailsArrivedMeanwhile) {
              rerunRequested = true;
            } else {
              _patchItem(reportId, {
                state: "submitted",
                attempts: item.attempts + 1,
                nextRetryAt: null,
                photoState: null,
              });
              if (item.tier2?.photoUri && item.photoState !== "uploaded") {
                releaseDurablePhoto(item.tier2.photoUri);
              }
            }
          } else {
            // A report not on the server yet is never given up ("no report
            // is ever lost"); one refused for good waits the longest each
            // time instead of going again on every pass.
            const attempts = item.attempts + 1;
            _patchItem(reportId, {
              state: "failed",
              attempts,
              nextRetryAt:
                Date.now() +
                (result.retryable ? computeBackoffMs(attempts) : MAX_BACKOFF_MS),
            });
          }
        } catch {
          // The transport threw instead of returning a typed result — treated
          // as a retryable failure. This IS the error handling (the project requirements:
          // "no silent catches"): the item visibly moves to "failed" with a
          // scheduled retry rather than the error disappearing.
          const attempts = item.attempts + 1;
          _patchItem(reportId, {
            state: "failed",
            attempts,
            nextRetryAt: Date.now() + computeBackoffMs(attempts),
          });
        }
      }

      // Photo uploads (2026-08-16 storage wave) — a SEPARATE pass, re-read
      // fresh from the store rather than reusing `eligible`/`items` above:
      // a tier2 item submitted for the FIRST time in the loop just above
      // (state "queued" -> "submitted") must be picked up for its photo
      // upload in this SAME pass, not deferred to the next drain trigger.
      // Gated on `state === "submitted"` because `felt_photos.report_id`'s
      // foreign key needs the `felt_reports` row to already exist
      // server-side — see `uploadFeltPhoto`'s own doc. Never fails or
      // retries the report itself: only `photoState` moves, `state` is
      // left untouched either way (photo upload success/failure is
      // reported nowhere scary to the user, per the brief).
      if (typeof transport.uploadPhoto === "function") {
        const uploadPhoto = transport.uploadPhoto;
        const { items: itemsAfterReports } = useFeltQueueStore.getState();
        const photoEligible = itemsAfterReports.filter(
          (item) =>
            item.tier2?.photoUri &&
            !item.withdrawnAt &&
            item.state === "submitted" &&
            (item.photoState === "pending-upload" || item.photoState === "failed"),
        );

        for (const item of photoEligible) {
          const reportId = item.tier1.reportId;
          // Cleared by a sign-out while an earlier photo was uploading
          // (security audit APP-04): never sent under the next identity.
          const stillQueued = useFeltQueueStore
            .getState()
            .items.some((entry) => entry.tier1.reportId === reportId);
          if (!stillQueued) {
            continue;
          }
          // `item.tier2` is narrowed non-null by the filter above, but the
          // filter predicate itself doesn't survive into this block's own
          // type narrowing (a fresh closure over a different `item`
          // reference) — the non-null assertion is safe for that reason
          // alone, not a real runtime risk.
          try {
            const result = await uploadPhoto(item.tier2!);
            _patchItem(reportId, {
              photoState: result.outcome === "uploaded" ? "uploaded" : "failed",
            });
          } catch {
            _patchItem(reportId, { photoState: "failed" });
          }
        }
      }
    } while (rerunRequested);
  } finally {
    isProcessing = false;
  }
}

/**
 * Forgets sent reports the server no longer has (owner, 2026-10-04: test
 * reports deleted on the server still showed in My Data). Only "submitted"
 * items are checked — anything still queued is by definition not there
 * yet — and an unanswered check removes nothing.
 */
export async function reconcileSubmittedReports(
  transport: FeltTransport = getDefaultFeltTransport(),
): Promise<void> {
  if (typeof transport.existingReportIds !== "function") {
    return;
  }
  const byDevice = new Map<string, string[]>();
  const now = Date.now();
  for (const item of useFeltQueueStore.getState().items) {
    if (item.state !== "submitted") {
      continue;
    }
    // A report withdrawn moments ago is still within its Undo window: keep
    // it on the phone so Undo can bring it back (the server no longer lists
    // withdrawn reports, migration 0064).
    if (item.withdrawnAt && now - item.withdrawnAt < WITHDRAW_UNDO_WINDOW_MS) {
      continue;
    }
    const ids = byDevice.get(item.tier1.deviceId) ?? [];
    ids.push(item.tier1.reportId);
    byDevice.set(item.tier1.deviceId, ids);
  }
  const gone = new Set<string>();
  for (const [deviceId, ids] of byDevice) {
    for (let start = 0; start < ids.length; start += RECONCILE_BATCH) {
      const batch = ids.slice(start, start + RECONCILE_BATCH);
      const existing = await transport.existingReportIds(batch, deviceId);
      if (!existing) {
        return;
      }
      for (const id of batch) {
        if (!existing.has(id)) {
          gone.add(id);
        }
      }
    }
  }
  if (gone.size > 0) {
    useFeltQueueStore.getState()._removeItems(gone);
  }
  // "Not counted" (migration 0086), only after the forget step above, so a
  // slow or failing check never holds it up. Each answered batch is applied
  // at once; offline, an older server or a failed batch leaves its flags as
  // they are.
  for (const [deviceId, ids] of byDevice) {
    const kept = ids.filter((id) => !gone.has(id));
    for (let start = 0; start < kept.length; start += RECONCILE_BATCH) {
      const batch = kept.slice(start, start + RECONCILE_BATCH);
      const excluded = await askExcluded(transport, batch, deviceId);
      if (!excluded) {
        continue;
      }
      const asked = new Set(batch);
      const { items, _patchItem } = useFeltQueueStore.getState();
      for (const item of items) {
        const id = item.tier1.reportId;
        if (asked.has(id) && Boolean(item.notCounted) !== excluded.has(id)) {
          _patchItem(id, { notCounted: excluded.has(id) });
        }
      }
    }
  }
}

async function askExcluded(
  transport: FeltTransport,
  batch: readonly string[],
  deviceId: string,
): Promise<Set<string> | null> {
  if (typeof transport.excludedReportIds !== "function") {
    return null;
  }
  try {
    return await transport.excludedReportIds(batch, deviceId);
  } catch {
    return null;
  }
}

const RECONCILE_BATCH = 500;

/** The server accepts an Undo of a withdraw for 10 minutes (migration 0064). */
export const WITHDRAW_UNDO_WINDOW_MS = 10 * 60_000;

/** Withdrawn by the person (review note 10.1): hidden everywhere on the phone. */
export function isWithdrawn(item: QueueItem): boolean {
  return Boolean(item.withdrawnAt);
}

/** True when the report may already be on the server: it was sent, or an
 * attempt was made whose answer may have been lost. */
function mayBeOnServer(item: QueueItem): boolean {
  return (
    item.state === "submitted" ||
    item.tier1.submittedAt !== null ||
    item.lastAttemptAt !== null
  );
}

/** How long a withdraw waits for a send that is in flight at that moment. */
export const WITHDRAW_WAIT_FOR_SEND_MS = 15_000;

/** The item once no send is in flight for it (at once when none is);
 * still "syncing" if the send has not finished within `timeoutMs`. */
function waitUntilNotSyncing(
  reportId: string,
  timeoutMs: number,
): Promise<QueueItem | null> {
  const read = () =>
    useFeltQueueStore
      .getState()
      .items.find((entry) => entry.tier1.reportId === reportId) ?? null;
  const current = read();
  if (!current || current.state !== "syncing") {
    return Promise.resolve(current);
  }
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      unsubscribe();
      resolve(read());
    };
    const timer = setTimeout(finish, timeoutMs);
    const unsubscribe = useFeltQueueStore.subscribe(() => {
      const next = read();
      if (!next || next.state !== "syncing") {
        finish();
      }
    });
  });
}

/**
 * "Withdraw" (review note 10.1). A report that may be on the server is
 * withdrawn there first (it then leaves public maps and counts); one that
 * never left the phone is simply never sent. Resolves "failed" when the
 * server could not be asked: nothing changes on the phone then, so the
 * person can try again. A report being sent right now is withdrawn once
 * that attempt is over (the withdraw waits up to `waitForSendMs` for it,
 * then goes to the server, since the report is there by then) — until
 * 2026-10-14 it failed instead, and a report withdrawn while an EARLIER
 * item was in flight was still sent (review C-2; see `processQueue`).
 */
export async function withdrawReport(
  reportId: string,
  transport: FeltTransport = getDefaultFeltTransport(),
  now: number = Date.now(),
  waitForSendMs: number = WITHDRAW_WAIT_FOR_SEND_MS,
): Promise<"withdrawn" | "failed"> {
  const item = await waitUntilNotSyncing(reportId, waitForSendMs);
  if (!item || item.state === "syncing") {
    return "failed";
  }
  if (item.withdrawnAt) {
    return "withdrawn";
  }
  let onServer = false;
  if (mayBeOnServer(item) && item.state !== "awaiting-backend") {
    if (typeof transport.withdrawReport !== "function") {
      return "failed";
    }
    const result = await transport
      .withdrawReport(reportId, item.tier1.deviceId)
      .catch((): WithdrawResult => "failed");
    if (result === "failed") {
      return "failed";
    }
    onServer = result === "withdrawn";
  }
  useFeltQueueStore
    .getState()
    ._patchItem(reportId, { withdrawnAt: now, withdrawnOnServer: onServer });
  return "withdrawn";
}

/** Undo of `withdrawReport`. Throws when it cannot be undone (the Undo
 * snackbar then says so). */
export async function restoreWithdrawnReport(
  reportId: string,
  transport: FeltTransport = getDefaultFeltTransport(),
): Promise<void> {
  const item = useFeltQueueStore
    .getState()
    .items.find((entry) => entry.tier1.reportId === reportId);
  if (!item) {
    throw new Error("restore: not on this phone");
  }
  if (!item.withdrawnAt) {
    return;
  }
  if (item.withdrawnOnServer) {
    if (typeof transport.restoreReport !== "function") {
      throw new Error("restore: unavailable");
    }
    const result = await transport.restoreReport(reportId, item.tier1.deviceId);
    if (result !== "restored") {
      throw new Error(`restore: ${result}`);
    }
  }
  useFeltQueueStore
    .getState()
    ._patchItem(reportId, { withdrawnAt: null, withdrawnOnServer: false });
  if (!item.withdrawnOnServer) {
    // It was never sent: send it as before.
    void processQueue(transport);
  }
}

/**
 * Names the town of a report that was sent without any location (quality
 * "default", migration 0093) — from the "Thank you" screen. A report still
 * on the phone simply leaves as "manual" with the new place; one that may be
 * on the server is moved there first (the felt map then shows it), and the
 * phone's copy follows. Waits for a send in flight, as `withdrawReport` does.
 * "not_open" when the report is no longer a default one (or the server
 * refuses to move it); "failed" when the server could not be asked —
 * nothing changes then, so the person can try again.
 */
export async function setReportPlace(
  reportId: string,
  place: { id: string; lat: number; lon: number },
  transport: FeltTransport = getDefaultFeltTransport(),
  waitForSendMs: number = WITHDRAW_WAIT_FOR_SEND_MS,
): Promise<SetPlaceResult> {
  const item = await waitUntilNotSyncing(reportId, waitForSendMs);
  if (!item || item.state === "syncing") {
    return "failed";
  }
  if (item.withdrawnAt || item.tier1.location.quality !== "default") {
    return "not_open";
  }
  if (mayBeOnServer(item) && item.state !== "awaiting-backend") {
    if (typeof transport.setReportPlace !== "function") {
      return "failed";
    }
    const result = await transport
      .setReportPlace(reportId, place.lat, place.lon)
      .catch((): SetPlaceResult => "failed");
    if (result !== "moved") {
      return result;
    }
  }
  const current =
    useFeltQueueStore
      .getState()
      .items.find((entry) => entry.tier1.reportId === reportId) ?? item;
  useFeltQueueStore.getState()._patchItem(reportId, {
    tier1: {
      ...current.tier1,
      location: { quality: "manual", lat: place.lat, lon: place.lon, placeId: place.id },
    },
  });
  return "moved";
}

// ---------------------------------------------------------------------------
// Sign-out (security audit APP-04)
// ---------------------------------------------------------------------------

/** Not on the server yet: the report or its details still to send, or its
 * photo still to upload. A withdrawn report never counts (it is never sent). */
export function isUnsentReport(item: QueueItem): boolean {
  if (item.withdrawnAt) {
    return false;
  }
  if (item.state !== "submitted") {
    return true;
  }
  return item.photoState === "pending-upload" || item.photoState === "failed";
}

/** How many reports on this device are not (completely) on the server. */
export function countUnsentReports(): number {
  return useFeltQueueStore.getState().items.filter(isUnsentReport).length;
}

/** True while a send pass is running (it may go round again by itself). */
export function isFeltQueueSending(): boolean {
  return isProcessing;
}

/** Every report waiting out a retry delay becomes due now: before a
 * sign-out the app tries once more while the person is still signed in. */
export function makeWaitingReportsDueNow(now: number = Date.now()): void {
  const { items, _patchItem } = useFeltQueueStore.getState();
  for (const item of items) {
    if (item.nextRetryAt !== null && item.nextRetryAt > now) {
      _patchItem(item.tier1.reportId, { nextRetryAt: now });
    }
  }
}

/** Forgets every report on this device, sent or not (so "My reports" too):
 * a sign-out leaves nothing of the previous person. The kept photo files
 * are the caller's to delete (`releaseAllDurablePhotos`). A send still in
 * flight finishes against an empty list and changes nothing. */
export function clearFeltQueue(): void {
  useFeltQueueStore.setState({ items: [] });
}

let appStateListenerAttached = false;

/**
 * Wires the app-foreground sync trigger (the v1 spec §4.6: "queues locally
 * and syncs — the offline requirement"). Call once from the root
 * layout, same lifecycle as `features/events/queries.ts`'s own AppState
 * wiring. Idempotent — safe to call on every render.
 */
export function ensureFeltQueueForegroundSync(
  transport: FeltTransport = getDefaultFeltTransport(),
): void {
  if (appStateListenerAttached) {
    return;
  }
  appStateListenerAttached = true;
  AppState.addEventListener("change", (status: AppStateStatus) => {
    if (status === "active") {
      void processQueue(transport);
    }
  });
}

// ---------------------------------------------------------------------------
// Read-only selectors for screens
// ---------------------------------------------------------------------------

/** Reactive lookup of one report's current queue state — drives the tier-1
 * confirmation screen's "queued/offline" indicator. */
export function useQueueItemState(reportId: string | null): QueueItemState | null {
  return useFeltQueueStore((state) =>
    reportId
      ? (state.items.find((item) => item.tier1.reportId === reportId)?.state ?? null)
      : null,
  );
}

/** The device's own queued report for a given event, if any — powers Event
 * Detail's "your report / add more detail" row (brief point 4). Only
 * ever finds LOCAL queue items (this device's own submissions), never a
 * server-side felt-map lookup — there is no backend to query yet. */
export function useOwnQueueItemForEvent(
  eventId: string | null,
  /** The earthquake itself, to know it under another agency's id. */
  quake?: QuakeFacts | null,
): QueueItem | null {
  return useFeltQueueStore((state) => {
    if (!eventId) {
      return null;
    }
    // The newest: a phone may still hold two from before a second answer
    // replaced the first (26.5.21).
    let own: QueueItem | null = null;
    for (const item of state.items) {
      if (
        !item.withdrawnAt &&
        isReportFor(item.tier1, eventId, quake) &&
        (!own || item.tier1.createdAt >= own.tier1.createdAt)
      ) {
        own = item;
      }
    }
    return own;
  });
}

/**
 * Every local queue item, in raw store order — powers the My Data screen
 * (D26 item 7: "a MyShake-style personal view shows the user's own reports
 * and contributions"). Every element here is this device's OWN submission
 * by construction (the whole queue lives in this install's AsyncStorage,
 * keyed by nothing but the local persisted store) — there is no
 * cross-device data to accidentally leak, unlike a server-side query would
 * need to guard against (see migration 0015's own doc comment on that
 * distinction).
 *
 * Deliberately returns the store's own `items` array reference as-is
 * (no `.sort()`/`.map()` here) rather than a freshly-allocated array: a
 * zustand selector that returns a new array identity on every call breaks
 * `useSyncExternalStore`'s snapshot-equality check and causes an infinite
 * "Maximum update depth exceeded" render loop (hit while building this
 * hook) — any derived view (sorting, mapping to a screen's own view model)
 * belongs in the CALLING component's own `useMemo`, keyed off this stable
 * reference, never inside the selector itself. `sortQueueItemsNewestFirst`
 * below is the pure helper `src/features/mydata/use-my-reports.ts` composes
 * with this hook that way.
 */
export function useFeltQueueItems(): QueueItem[] {
  return useFeltQueueStore((state) => state.items);
}

/** Pure newest-first sort, split out from `useFeltQueueItems` for the
 * `useMemo`-in-the-caller reason documented on that hook. */
export function sortQueueItemsNewestFirst(items: readonly QueueItem[]): QueueItem[] {
  return [...items].sort((a, b) => b.tier1.createdAt - a.tier1.createdAt);
}

/** True once the persisted queue has been read back from AsyncStorage —
 * screens rendering an empty-state message should wait for this before
 * trusting an empty `items` array, same "don't flash empty before hydration"
 * gate `features/onboarding/store.ts` uses its own `hasHydrated` flag for. */
export function useFeltQueueHasHydrated(): boolean {
  return useFeltQueueStore((state) => state.hasHydrated);
}
