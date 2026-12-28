import AsyncStorage from "@react-native-async-storage/async-storage";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import {
  QueryClient,
  focusManager,
  onlineManager,
  useIsRestoring,
  useQuery,
  useQueryClient,
  type UseQueryOptions,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { PersistedClient, Persister } from "@tanstack/react-query-persist-client";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";

// Type only: the NetInfo adapter itself is handed in by app/_layout.tsx, so
// importing this module never loads a native module (tests, web).
import { QUERY_CACHE_KEY } from "@/lib/query-cache-key";
import type { DeviceConnectivitySubscribe } from "@/lib/device-connectivity";
import { keepLastGoodData, persistLastGoodData } from "@/lib/persist-filter";
import { trackPersisterSaves, type TrackedPersister } from "@/lib/session-query-cache";
// Deep imports: the home-extras index would also bring its Home banner.
import { hiddenEntryForEvent, type HiddenIndex } from "@/features/home-extras/hidden";
import { useCachedHiddenEarthquakes } from "@/features/home-extras/queries";

import {
  EMSC_REGION_TIMEOUT_MS,
  EVENTS_REFETCH_INTERVAL_MS,
  EVENTS_STALE_TIME_MS,
  GEOFON_REGION_TIMEOUT_MS,
  NOTABLE_TAIL_STALE_TIME_MS,
  REGION_FIRST_LOAD_GRACE_MS,
  RESERVE_OLD_MS,
  USGS_REGION_TIMEOUT_MS,
  WORLD_TIMEOUT_MS,
} from "./config";
import { fetchEmscRegionEvents } from "./emsc";
import { fetchGeofonRegionEvents } from "./geofon";
import { mergeProviderEvents, remergeWithout } from "./merge";
import {
  lookupState,
  retryLookup,
  withLookupTimeout,
  type EventLookupState,
} from "./event-lookup";
import { fetchReserveList, type ReserveList } from "./reserve";
import {
  fetchUsgsEventById,
  fetchUsgsNotableTailEvents,
  fetchUsgsRegionEvents,
  fetchUsgsWorldEvents,
} from "./usgs";
import type { Event, EventProvider } from "./types";

/**
 * Pauses React Query's `refetchInterval` polling when the app is
 * backgrounded (the project requirements: "no aggressive background polling... no wake-lock
 * abuse"). React Query's `refetchIntervalInBackground` defaults to `false`,
 * but on React Native that only has an effect once `focusManager` is told
 * about app-foreground state — RN doesn't fire the DOM `visibilitychange`
 * event React Query listens to by default. `AppState` alone is enough for
 * that; the connection itself is `followDeviceConnectivity`'s job.
 */
function onAppStateChange(status: AppStateStatus): void {
  focusManager.setFocused(status === "active");
}

let appStateListenerAttached = false;

function ensureAppStateListenerAttached(): void {
  if (appStateListenerAttached) {
    return;
  }
  appStateListenerAttached = true;
  AppState.addEventListener("change", onAppStateChange);
}

/** Cached data older than this is dropped on cold start rather than shown as
 * "fresh" — a week is generous for an earthquake feed cache and matches the
 * region feed's own 30-day query window loosely (stale-but-plausible). */
export const PERSISTED_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Bump this if the cached `Event` shape ever changes in a way older
 * persisted data can't satisfy — invalidates old caches on upgrade instead of
 * feeding stale-shaped data to new code. Every save uses it: the root
 * layout's and the one a sign-out makes (src/lib/session-query-cache.ts). */
export const PERSISTED_CACHE_BUSTER = "events-v1";

/**
 * Web: React Query follows the browser's online/offline events, but starts
 * out assuming "online". A page opened without signal (the offline copy,
 * public/push-sw.js) would then try the feed, wait for the retries to fail
 * and only then say so. `navigator.onLine === false` is reliable (it is
 * `true` that can be wrong), so start from it. iOS/Android follow the
 * phone's connection instead (`followDeviceConnectivity`).
 */
function seedOnlineStateWeb(): void {
  if (
    Platform.OS === "web" &&
    typeof navigator !== "undefined" &&
    navigator.onLine === false
  ) {
    onlineManager.setOnline(false);
  }
}

/**
 * iOS/Android: React Query follows the phone's connection (NetInfo,
 * `src/lib/device-connectivity.ts`), as the web follows the browser's.
 * Before this, an app opened without signal assumed "online": the feed
 * tried, waited for its retries to fail and only then said so, and nothing
 * refetched when the signal came back. Now, offline, queries pause (the
 * saved feed shows at once with the offline note) and resume when the
 * connection returns (`refetchOnReconnect`). Not yet known counts as
 * online, so a slow first answer never blocks the first fetch.
 */
export function followDeviceConnectivity(subscribe: DeviceConnectivitySubscribe): void {
  onlineManager.setEventListener((setOnline) =>
    subscribe((isConnected) => setOnline(isConnected !== false)),
  );
}

/**
 * Calls `onReconnect` each time the connection comes back after React Query
 * saw it lost (not on start, not while it stays online). Returns the
 * function that stops listening.
 */
export function onConnectionRegained(onReconnect: () => void): () => void {
  let wasOnline = onlineManager.isOnline();
  return onlineManager.subscribe((isOnline) => {
    if (isOnline && !wasOnline) {
      onReconnect();
    }
    wasOnline = isOnline;
  });
}

/** Whether React Query believes the device is online (web: the browser's
 * online/offline events; iOS/Android: the phone's connection, NetInfo). */
export function useIsOnline(): boolean {
  return useSyncExternalStore(
    (onChange) => onlineManager.subscribe(onChange),
    () => onlineManager.isOnline(),
    () => true,
  );
}

export interface EventsQueryClientOptions {
  /** iOS/Android: the phone's connection signal (NetInfo); none on the web. */
  deviceConnectivity?: DeviceConnectivitySubscribe | null;
}

export function createEventsQueryClient(
  options: EventsQueryClientOptions = {},
): QueryClient {
  ensureAppStateListenerAttached();
  seedOnlineStateWeb();
  if (Platform.OS !== "web" && options.deviceConnectivity) {
    followDeviceConnectivity(options.deviceConnectivity);
  }

  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: EVENTS_STALE_TIME_MS,
        // Cached feed must survive a cold start with no network (offline
        // requirement, the project requirements) — never garbage-collect it just because
        // no screen is currently mounted.
        gcTime: PERSISTED_CACHE_MAX_AGE_MS,
        retry: 2,
        refetchOnReconnect: true,
      },
    },
  });
}

/**
 * The device copy of the React Query cache. A query whose latest refresh
 * failed is written as its last good result (`persistLastGoodData`), so a
 * failed refresh never removes or replaces the saved feed or maps. Its saves
 * are tracked so a sign-out can wait for them (src/lib/session-query-cache.ts).
 */
export function createEventsPersister(): TrackedPersister {
  return trackPersisterSaves(
    persistLastGoodData(
      createAsyncStoragePersister({
        storage: AsyncStorage,
        key: QUERY_CACHE_KEY,
      }) as Persister,
    ),
  );
}

/**
 * Writes `client` as the device copy AT ONCE, as `createEventsPersister`
 * would but without its one-second throttle: the sign-out clean-up must know
 * the copy is clean before the next guest session starts
 * (src/lib/session-query-cache.ts).
 */
export async function saveEventsCacheNow(client: PersistedClient): Promise<void> {
  await AsyncStorage.setItem(QUERY_CACHE_KEY, JSON.stringify(keepLastGoodData(client)));
}

// Re-exported so app/_layout.tsx doesn't need to know the persisted-client
// type comes from a different package than the client/persister factories.
export type { PersistedClient };

export const eventsQueryKeys = {
  region: ["events", "region"] as const,
  world: ["events", "world"] as const,
  notableTail: ["events", "notableTail"] as const,
};

export interface UseEventsFeedResult {
  events: Event[];
  /** True once we have rendered cache but the latest background fetch
   * failed — the "isOffline-ish" signal the brief asks for, derived
   * from query state rather than a NetInfo dependency: we only *have* stale
   * cached data with a failing latest fetch when the device can't reach
   * USGS, which for this app's purposes is offline enough to say so.
   *
   * Multi-provider nuance (completeness merge): for the region feed this
   * flag comes from `fetchRegionEventsMerged` (queries.ts), which only
   * rejects when ALL providers (USGS, EMSC, GEOFON) fail — one provider
   * answering is a
   * successful query, `query.isError` stays `false`, and this stays `false`
   * too. So a device that's happily getting live data from either provider
   * correctly never sees the offline banner — the existing "via EMSC"
   * provenance chip on each event card is the truthful, non-alarming
   * signal of which provider supplied an individual event; no separate
   * banner needed. */
  isOfflineIsh: boolean;
  /** True only when there is no cached data at all yet — the one case that
   * should show a skeleton instead of the (possibly stale) list. */
  isInitialLoading: boolean;
  /** True when there is neither cached data nor a successful fetch — the
   * error+retry state (the v1 spec §4.1 "error state with retry"), distinct
   * from `isOfflineIsh` (which still has something to render). */
  isHardError: boolean;
  dataUpdatedAt: number;
  /** Set when no agency answered and the list on screen is our server's
   * reserve copy from more than half an hour ago: the time of that copy. */
  reserveSince: number | null;
  skippedCount: number;
  refetch: UseQueryResult["refetch"];
  isRefreshing: boolean;
}

function useEventsFeed(
  queryKey: readonly string[],
  queryFn: () => Promise<RegionFetchResult>,
  /** Region feed only: the earthquakes hidden for everyone (migration 0085),
   * taken out BEFORE the merge (`remergeWithout`). Every screen also filters
   * after it (`withoutHidden`). */
  hidden?: HiddenIndex,
  options: Pick<UseQueryOptions<RegionFetchResult>, "retry"> = {},
): UseEventsFeedResult {
  const query = useQuery({
    queryKey,
    queryFn,
    ...options,
    refetchInterval: EVENTS_REFETCH_INTERVAL_MS,
    refetchIntervalInBackground: false,
  });
  // A first load that cut a slow source (`partial`) is followed at once by a
  // full fetch, so that source's events don't wait for the next poll.
  // `cancelRefetch: false` — every screen using the feed runs this effect;
  // they share one fetch instead of restarting it.
  const { refetch } = query;
  const isPartial = query.data?.partial === true;
  useEffect(() => {
    if (isPartial) {
      void refetch({ cancelRefetch: false });
    }
  }, [isPartial, query.dataUpdatedAt, refetch]);
  // When the browser (web) or the phone (iOS/Android) goes offline React
  // Query PAUSES the feed instead of failing it, so `isError` alone never
  // turned true and the offline banner never showed (found 2026-10-13).
  // Offline is now said straight away.
  const isOnline = useIsOnline();
  // While the saved feed is still being read back, nothing is decided yet.
  const isRestoring = useIsRestoring();
  const offlineWithoutFetch =
    !isOnline && !isRestoring && query.fetchStatus !== "fetching";
  const hasData = query.data !== undefined;
  const data = query.data;
  const events = useMemo(() => {
    if (!data) {
      return [];
    }
    if (!hidden || hidden.size === 0) {
      return data.events;
    }
    // A copy saved before 26.5.2 has no `absorbed`: what was merged away
    // then stays merged away until the next fetch (within a minute).
    return remergeWithout(
      data.events,
      data.absorbed ?? [],
      REGION_PROVIDER_ORDER,
      (event) => hiddenEntryForEvent(hidden, event) !== null,
    );
  }, [data, hidden]);

  const reserveAsOf = data?.reserveAsOf;
  return {
    events,
    reserveSince:
      reserveAsOf !== undefined && query.dataUpdatedAt - reserveAsOf > RESERVE_OLD_MS
        ? reserveAsOf
        : null,
    isOfflineIsh: hasData && (query.isError || offlineWithoutFetch),
    isInitialLoading: query.isPending && !offlineWithoutFetch,
    isHardError: !hasData && (query.isError || offlineWithoutFetch),
    dataUpdatedAt: query.dataUpdatedAt,
    skippedCount: query.data?.skippedCount ?? 0,
    refetch: query.refetch,
    isRefreshing: query.isFetching && !query.isPending,
  };
}

/** Shared shape of `fetchUsgsRegionEvents`'s, `fetchEmscRegionEvents`'s,
 * and `fetchGeofonRegionEvents`'s results — all are `{ events,
 * skippedCount, fetchedAt }`, the merge orchestration below doesn't care
 * which provider produced them. This shape IS the provider fetch contract:
 * a future source's fetch fn returns it and joins the leg list below
 * (the provider-architecture notes). */
interface RegionFetchResult {
  events: Event[];
  skippedCount: number;
  fetchedAt: number;
  /** True when a first-answer grace cut a source that was still answering
   * — `useEventsFeed` then asks again at once, with every source's full
   * budget (`fetchRegionEventsMerged`'s `firstAnswerGraceMs`). */
  partial?: boolean;
  /** Region feed: the agency records the merge dropped as copies of a card
   * in `events`. With `events` they are the lists as fetched, so the phone
   * can merge again without an earthquake Bumelerze hid (migration 0085)
   * the moment the hidden list changes, without fetching (`remergeWithout`).
   * Absent in a copy saved before 26.5.2. */
  absorbed?: Event[];
  /** Region feed: no agency answered, every earthquake here comes from the
   * reserve copy, and this is when our server last heard from an agency. */
  reserveAsOf?: number;
}

/** The region legs' order: the merge's priority order (D4: USGS > EMSC >
 * GEOFON). `fetchRegionEventsMerged` lists its legs in this order. */
export const REGION_PROVIDER_ORDER: readonly EventProvider[] = ["usgs", "emsc", "geofon"];

interface ProviderLeg {
  result?: RegionFetchResult;
  error?: unknown;
  cutByGrace?: boolean;
}

/** One provider's leg of the parallel region fetch: its own AbortController
 * timeout budget, resolving to the result or `undefined` on any failure
 * (rejection or timeout) — never throwing, so `Promise.all` over the legs
 * can't short-circuit on the first failure. The failure itself is kept for
 * the all-fail rethrow in `fetchRegionEventsMerged`. */
async function fetchProviderLeg(
  fetchFn: (signal: AbortSignal) => Promise<RegionFetchResult>,
  timeoutMs: number,
  providerLabel: string,
  graceSignal: AbortSignal,
): Promise<ProviderLeg> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const cutShort = () => controller.abort();
  graceSignal.addEventListener("abort", cutShort);
  try {
    return { result: await fetchFn(controller.signal) };
  } catch (error) {
    if (graceSignal.aborted) {
      return { error, cutByGrace: true };
    }
    if (__DEV__) {
      console.warn(
        `[events/queries] ${providerLabel} region fetch failed or timed out — serving the other provider's list alone this poll`,
        error,
      );
    }
    return { error };
  } finally {
    clearTimeout(timeoutId);
    graceSignal.removeEventListener("abort", cutShort);
  }
}

/**
 * Region feed fetch: USGS, EMSC, and GEOFON queried IN PARALLEL, results
 * merged through `mergeProviderEvents` (merge.ts) — a completeness MERGE,
 * not the old availability failover. Exported so it can be exercised
 * directly in tests without standing up a full QueryClient/renderHook
 * harness.
 *
 * Why merge instead of failover — a real missed earthquake: 2026-08-13
 * 22:28 UTC, M4.0 mb, Iran–Iraq border region. In EMSC's catalog, absent
 * from USGS entirely (below NEIC's ~M4.5 regional completeness). Under
 * failover semantics EMSC was only consulted when USGS *failed*, so that
 * felt regional event never surfaced while USGS was healthy. All catalogs
 * are now always consulted; each lower-authority catalog fills the
 * completeness gaps of the ones above it, and the highest-authority record
 * stays canonical where they overlap (the event-pipeline design §2, D4
 * order: USGS > EMSC > GEOFON — the leg-list order below IS the merge's
 * priority order; a future provider joins by adding a leg at its authority
 * position, see the provider-architecture notes).
 *
 * Semantics, per outcome — degraded modes stay truthful:
 * 1. ALL succeed → `mergeProviderEvents([usgs, emsc, geofon])`: USGS
 *    events as-is, lower-priority-only events appended with their own
 *    provider tag, cross-provider duplicates dropped in the higher
 *    authority's favor. `skippedCount` sums every provider's
 *    tolerant-parsing skips.
 * 2. A SUBSET succeeds → the merge over the successful legs' lists (a
 *    failed leg contributes its part of our server's reserve copy
 *    (`reserve.ts`), or an empty list when that cannot be read either: its
 *    own events then disappear until it answers again).
 * 3. ALL fail → the reserve copy alone, marked `reserveAsOf`; without one
 *    the USGS failure (or the first leg failure available)
 *    rethrows unchanged to React Query — the existing
 *    isOfflineIsh/isHardError states in `useEventsFeed` keep working
 *    exactly as before.
 *
 * Each provider gets its OWN timeout budget (config.ts) — a slow provider
 * is dropped from this poll's merge, never allowed to block the others.
 * This remains a plain `queryFn` under the single `eventsQueryKeys.region`
 * key: each poll's merged list wholesale-replaces the previous one, so
 * provider recovery needs no cache surgery.
 *
 * `firstAnswerGraceMs` (first load only — `useRegionEvents` passes it while
 * there is no list on screen yet): once the first source answers, the ones
 * still out get this much longer, then are cut from THIS fetch and the
 * result is marked `partial`, so `useEventsFeed` asks again straight away
 * with the full budgets. A hanging source then costs a first-time visitor
 * the grace, not its whole timeout (GEOFON, 2026-10-21: ~8 s blank Home).
 * Background polls pass nothing: the list is already showing, and a slow
 * source keeps its full budget — during a big earthquake EMSC is often the
 * slow one AND the one with the felt regional event.
 *
 * The reserve copy is asked for as soon as an agency fails and, on a first
 * load, when none has answered after the grace; if it arrives before any of
 * them it is shown at once (`partial`, so the full fetch follows).
 */
export async function fetchRegionEventsMerged({
  firstAnswerGraceMs,
}: { firstAnswerGraceMs?: number } = {}): Promise<RegionFetchResult> {
  const grace = new AbortController();
  const graceOver = new Promise<null>((resolve) =>
    grace.signal.addEventListener("abort", () => resolve(null)),
  );
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let answered = false;
  let reserve: ReserveList | null = null;
  let reserveAsked: Promise<ReserveList | null> | undefined;
  const askReserve = () =>
    (reserveAsked ??= fetchReserveList().then((list) => (reserve = list)));

  const onLegDone = (leg: ProviderLeg) => {
    if (leg.result) {
      answered = true;
      if (firstAnswerGraceMs !== undefined && graceTimer === undefined) {
        graceTimer = setTimeout(() => grace.abort(), firstAnswerGraceMs);
      }
    } else if (!leg.cutByGrace) {
      void askReserve();
    }
    return leg;
  };
  const noAnswerTimer =
    firstAnswerGraceMs === undefined
      ? undefined
      : setTimeout(() => {
          if (!answered) {
            void askReserve().then((list) => {
              if (list && Object.keys(list).length > 0 && !answered) {
                grace.abort();
              }
            });
          }
        }, firstAnswerGraceMs);

  // Leg order = canonical authority order (doc comment above) — it is the
  // priority order `mergeProviderEvents` applies.
  const legs = await Promise.all([
    fetchProviderLeg(
      (signal) => fetchUsgsRegionEvents(signal),
      USGS_REGION_TIMEOUT_MS,
      "USGS",
      grace.signal,
    ).then(onLegDone),
    fetchProviderLeg(
      (signal) => fetchEmscRegionEvents(signal),
      EMSC_REGION_TIMEOUT_MS,
      "EMSC",
      grace.signal,
    ).then(onLegDone),
    fetchProviderLeg(
      (signal) => fetchGeofonRegionEvents(signal),
      GEOFON_REGION_TIMEOUT_MS,
      "GEOFON",
      grace.signal,
    ).then(onLegDone),
  ]);
  clearTimeout(noAnswerTimer);
  // A failed agency's part is waited for, on a first load no longer than the
  // grace that the first answer started.
  let reserveCut = false;
  if (reserveAsked && reserve === null) {
    await Promise.race([reserveAsked, graceOver]);
    reserveCut = reserve === null && grace.signal.aborted;
  }
  clearTimeout(graceTimer);

  const spare = reserve as ReserveList | null;
  const parts = legs.map((leg, index) =>
    leg.result ? undefined : spare?.[REGION_PROVIDER_ORDER[index] as EventProvider],
  );
  const noneAnswered = legs.every((leg) => !leg.result);
  if (noneAnswered && parts.every((part) => part === undefined)) {
    // All-fail path (outcome 3): rethrow rather than fabricate an empty
    // feed — an empty list would render as "no earthquakes", a lie.
    throw (
      legs.find((leg) => leg.error !== undefined)?.error ??
      new Error("region fetch failed for all providers")
    );
  }

  const partial = reserveCut || legs.some((leg) => leg.cutByGrace === true);
  const lists = legs.map(
    (leg, index) => leg.result?.events ?? parts[index]?.events ?? [],
  );
  const events = mergeProviderEvents(lists);
  // Kept for `remergeWithout` (hidden earthquakes, migration 0085): the
  // merge returns the fetched objects themselves, so identity tells them apart.
  const shown = new Set(events);
  const absorbed = lists.flat().filter((event) => !shown.has(event));
  return {
    events,
    ...(absorbed.length > 0 ? { absorbed } : {}),
    skippedCount: legs.reduce((sum, leg) => sum + (leg.result?.skippedCount ?? 0), 0),
    fetchedAt: Math.max(
      ...legs.map((leg, index) => leg.result?.fetchedAt ?? parts[index]?.checkedAt ?? 0),
    ),
    ...(noneAnswered
      ? { reserveAsOf: Math.max(...parts.map((part) => part?.checkedAt ?? 0)) }
      : {}),
    ...(partial ? { partial } : {}),
  };
}

/** Region-scoped feed (Home, the v1 spec §4.1) — refetches every 60s while
 * the app is foregrounded, treats data as fresh for 30s. Parallel
 * USGS+EMSC+GEOFON completeness merge via `fetchRegionEventsMerged` above;
 * `useEventsFeed`'s offline/error derivation is unaffected — it only cares
 * whether the combined fetch succeeded or failed, not which provider(s)
 * answered. */
export function useRegionEvents(): UseEventsFeedResult {
  const client = useQueryClient();
  // Read at fetch time, not render time: the grace is for a fetch that
  // starts with nothing to show (fresh install, cleared storage).
  const queryFn = useCallback(
    () =>
      fetchRegionEventsMerged(
        client.getQueryData(eventsQueryKeys.region) === undefined
          ? { firstAnswerGraceMs: REGION_FIRST_LOAD_GRACE_MS }
          : {},
      ),
    [client],
  );
  // Read from the copy on the device, never fetched here.
  const hidden = useCachedHiddenEarthquakes();
  return useEventsFeed(eventsQueryKeys.region, queryFn, hidden);
}

/** USGS not answering must end in "could not load", not in grey cards. */
const fetchWorldWithLimit = () =>
  withLookupTimeout((signal) => fetchUsgsWorldEvents(signal), WORLD_TIMEOUT_MS);

/** Full world feed (World Catalog, the v1 spec §4.2). */
export function useWorldEvents(): UseEventsFeedResult {
  return useEventsFeed(eventsQueryKeys.world, fetchWorldWithLimit, undefined, {
    retry: retryLookup,
  });
}

export interface UseNotableTailEventsResult {
  events: Event[];
}

/**
 * Notable-tail feed (config.ts `NOTABLE_TAIL_*`, `home-feed-policy.ts`'s
 * M>=6/12-month carve-out) — deliberately NOT built on `useEventsFeed`:
 * no `refetchInterval` (refetches only on mount/remount, e.g. app
 * foreground), and a long `staleTime` override, since this query only
 * backfills a rare, slow-changing tail (see usgs.ts's
 * `fetchUsgsNotableTailEvents` doc comment for the full reasoning). A
 * failure here silently falls back to an empty array — this is a "nice to
 * have a bit more history" query, not safety-path data, so it never blocks
 * or degrades Home's primary offline/error states.
 */
export function useNotableTailEvents(): UseNotableTailEventsResult {
  const query = useQuery({
    queryKey: eventsQueryKeys.notableTail,
    queryFn: () =>
      withLookupTimeout(
        (signal) => fetchUsgsNotableTailEvents(signal),
        WORLD_TIMEOUT_MS,
      ),
    staleTime: NOTABLE_TAIL_STALE_TIME_MS,
  });

  return { events: query.data?.events ?? [] };
}

export interface UseEventByIdResult extends EventLookupState {
  event: Event | null;
}

/**
 * Single-event lookup for Event Detail's cold-start deep-link case
 * (the v1 spec §4.5) — only fires when `enabled` is true (the caller has
 * already checked the region/world caches and come up empty) so a normal
 * in-app navigation never issues an extra network request for data it
 * already has.
 */
export function useEventById(
  id: string | undefined,
  enabled: boolean,
): UseEventByIdResult {
  const query = useQuery({
    queryKey: ["events", "byId", id ?? ""],
    // `enabled` guarantees `id` is defined whenever this actually runs.
    queryFn: () =>
      withLookupTimeout((signal) => fetchUsgsEventById(id as string, signal)),
    enabled: enabled && Boolean(id),
    retry: retryLookup,
  });

  return {
    event: query.data ?? null,
    ...lookupState(query, enabled && Boolean(id)),
  };
}
