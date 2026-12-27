import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useClock } from "@/lib/use-clock";
import { appendSegment, canStream, openStationStream } from "./datalink";

import { classifyFreshness, freshnessFromCatalog, liveMaxAgeMs } from "./freshness";
import {
  FdsnStationTraceTransport,
  TRACE_WINDOW_MS,
  type StationTraceTransport,
} from "./trace-transport";
import type { LiveStation, StationFreshness, StationTrace } from "./types";

/** Refresh cadence for the one station on screen: half a minute for a
 * station that publishes in blocks (KOERI: five-minute blocks, measured
 * 2026-09-27) or runs behind (Raspberry Shake's archive, ~30 min, asked
 * only for what is new each time), fifteen seconds for one within a minute
 * of real time (EarthScope's ring: Kirkuk 4 s behind) so the trace visibly
 * moves. */
export const STATION_TRACE_REFETCH_MS = 30_000;
export const STATION_TRACE_REFETCH_LIVE_MS = 15_000;
const NEAR_REAL_TIME_MS = 60_000;

/** Ages on screen move on at least this often, with or without new data. */
const AGE_STEP_MS = 5_000;
/** A stream without a packet for this long is not called one: a lost
 * connection closes nothing for minutes. */
export const STREAM_QUIET_MS = 30_000;

export interface StationQueryOptions {
  transport?: StationTraceTransport;
  /** False while the tab is not on screen: nothing is asked for then. */
  active?: boolean;
}

export interface UseStationTraceResult {
  /** "offline": nothing to show and no connection to ask with. */
  status: "idle" | "loading" | "ready" | "empty" | "error" | "offline";
  trace: StationTrace | null;
  freshness: StationFreshness;
  /** Milliseconds between now and the last sample, when known. */
  lagMs: number | null;
  /** True while a DataLink stream is feeding the trace (EarthScope ring);
   * polling stays underneath as the fallback. */
  streaming: boolean;
}

function withoutTrace(
  status: UseStationTraceResult["status"],
  freshness: StationFreshness = "unknown",
): UseStationTraceResult {
  return { status, trace: null, freshness, lagMs: null, streaming: false };
}

export function useStationTrace(
  station: LiveStation | null,
  {
    transport = FdsnStationTraceTransport,
    active = true,
  }: StationQueryOptions = {},
): UseStationTraceResult {
  const queryClient = useQueryClient();
  const clock = useClock(AGE_STEP_MS, active && station !== null);
  const queryKey = ["station-trace", station?.id ?? null] as const;
  const query = useQuery({
    queryKey,
    // The previous answer lets a delayed-archive station ask only for what
    // is new (trace-transport.ts); the others ignore it.
    queryFn: ({ signal }) =>
      station
        ? transport.fetchTrace(
            station,
            Date.now(),
            queryClient.getQueryData<StationTrace | null>(queryKey) ?? null,
            signal,
          )
        : Promise.resolve(null),
    enabled: station !== null && active,
    refetchInterval: (q) => {
      const data = q.state.data;
      const lag = data ? q.state.dataUpdatedAt - data.endMs : Infinity;
      return lag < NEAR_REAL_TIME_MS
        ? STATION_TRACE_REFETCH_LIVE_MS
        : STATION_TRACE_REFETCH_MS;
    },
    refetchIntervalInBackground: false,
    staleTime: STATION_TRACE_REFETCH_LIVE_MS,
    gcTime: TRACE_WINDOW_MS,
    retry: 1,
  });
  // Live stream on top of the poll (datalink.ts): packets append to the
  // polled trace; the poll's next answer replaces the whole thing, which
  // is fine — both describe the same seconds. `polledRef` carries the
  // poll's latest answer without restarting the stream on every refetch.
  const polled = query.data ?? null;
  const polledRef = useRef<StationTrace | null>(null);
  useEffect(() => {
    polledRef.current = polled;
  }, [polled]);
  const [live, setLive] = useState<{ trace: StationTrace; at: number } | null>(null);
  const streamable = station !== null && active && canStream(station);
  const stationId = station?.id ?? null;
  useEffect(() => {
    if (!station || !streamable) return undefined;
    let current: StationTrace | null = null;
    const close = openStationStream(
      station,
      (segment) => {
        const base = current ?? polledRef.current;
        if (!base) return;
        current = appendSegment(base, segment, TRACE_WINDOW_MS);
        setLive({ trace: current, at: Date.now() });
      },
      () => setLive(null),
    );
    return () => {
      close();
      // The next station starts from its own poll, never from this one.
      setLive(null);
    };
    // The station object is re-created by every catalogue render; its id
    // is its identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stationId, streamable]);

  if (!station) return withoutTrace("idle");
  const useLive = live !== null && (!polled || live.trace.endMs >= polled.endMs);
  const trace = useLive ? live.trace : polled;
  if (!trace) {
    if (query.isError) return withoutTrace("error");
    if (!query.isPending) return withoutTrace("empty", "silent");
    return withoutTrace(query.fetchStatus === "paused" ? "offline" : "loading");
  }
  // The clock moves in steps; an answer that has just come in is newer.
  const now = Math.max(clock, query.dataUpdatedAt, live?.at ?? 0);
  return {
    status: "ready",
    trace,
    freshness: classifyFreshness(trace.endMs, now, liveMaxAgeMs(station.service)),
    lagMs: now - trace.endMs,
    streaming: useLive && now - live.at < STREAM_QUIET_MS,
  };
}

/** How often each station is checked again while the screen is open. */
export const STATION_PROBE_REFETCH_MS = 120_000;
/** A check older than this says nothing about now: two were missed. */
const PROBE_VALID_MS = 2.5 * STATION_PROBE_REFETCH_MS;
const PROBE_CONCURRENCY = 4;

/** Lets `limit` jobs run at a time. A job whose signal is aborted while it
 * still waits is never started. */
function createLimiter(limit: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(signal: AbortSignal, job: () => Promise<T>): Promise<T> {
    if (running >= limit) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      running += 1;
    }
    try {
      if (signal.aborted) throw new Error("no longer needed");
      return await job();
    } finally {
      // Hand the place straight to the next one, or give it back.
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}

export interface UseStationFreshnessResult {
  /** "unknown" for a station nobody has got an answer about yet. */
  tiers: Record<string, StationFreshness>;
  /** True while stations are being checked. */
  checking: boolean;
  /** True when checks are due but there is no connection. */
  offline: boolean;
}

/**
 * Freshness of every station: each one checked on its own (one small request,
 * a few at a time, nearest first), its answer shown as soon as it is there.
 * Nothing is claimed about a station before its check, nor from a check that
 * failed or has become old. For a station without current data the
 * catalogue's last sighting decides between "Delayed" and "No data".
 */
export function useStationFreshness(
  stations: readonly LiveStation[],
  {
    transport = FdsnStationTraceTransport,
    active = true,
  }: StationQueryOptions = {},
): UseStationFreshnessResult {
  const clock = useClock(AGE_STEP_MS, active);
  const [limited] = useState(() => createLimiter(PROBE_CONCURRENCY));
  // No observers while the tab is not on screen: React Query then also
  // aborts the checks still under way. The answers stay in its memory.
  const checks = useQueries({
    queries: (active ? stations : []).map((station) => ({
      queryKey: ["station-probe", station.id],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        limited(signal, () => transport.probeRecent(station, Date.now(), signal)),
      refetchInterval: STATION_PROBE_REFETCH_MS,
      refetchIntervalInBackground: false,
      staleTime: STATION_PROBE_REFETCH_MS,
      gcTime: TRACE_WINDOW_MS,
      retry: 0,
    })),
  });

  const tiers: Record<string, StationFreshness> = {};
  stations.forEach((station, index) => {
    const check = checks[index];
    const at = check?.dataUpdatedAt ?? 0;
    if (check?.data === undefined || clock - at > PROBE_VALID_MS) {
      tiers[station.id] = "unknown";
    } else {
      tiers[station.id] = check.data
        ? "live"
        : freshnessFromCatalog(station.lastSeenAt, Math.max(clock, at));
    }
  });
  return {
    tiers,
    checking: checks.some((check) => check.fetchStatus === "fetching"),
    offline: checks.some((check) => check.fetchStatus === "paused"),
  };
}
