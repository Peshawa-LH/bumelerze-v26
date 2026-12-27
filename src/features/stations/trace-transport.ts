import { Platform } from "react-native";

import { FDSN_SERVICE_BASE } from "./catalog";
import { appendSegment } from "./datalink";
import { liveMaxAgeMs } from "./freshness";
import type { DecodedSegment } from "./miniseed";
import { decodeMiniSeedNative } from "./native-decoders";
import type { LiveStation, StationTrace } from "./types";

/** Window fetched per refresh. Ten minutes at 100 sps is ~40 KB of
 * miniSEED — cheap enough to poll every half minute on the one station a
 * person is looking at. */
export const TRACE_WINDOW_MS = 10 * 60 * 1000;

/** The map probe (`probeRecent`) asks for this slice at the far edge of the
 * station's live allowance: data there mean the newest sample is younger
 * than the allowance. On 2026-12-27 it gave the same answer as the whole
 * window for all 38 stations, for 127 KB a round instead of 776 KB. */
export const PROBE_SLICE_MS = 60_000;

/** How long a service may take to answer. Raspberry Shake's archive sends
 * its first byte after 12 to 25 s, also for a small question (measured
 * 2026-12-27), so it gets longer; nobody else waits for it. */
function timeLimitMs(kind: "probe" | "trace", station: LiveStation): number {
  const slow = station.service === "raspberryshake";
  if (kind === "probe") return slow ? 60_000 : 25_000;
  return slow ? 120_000 : 60_000;
}

/** Runs `work`, and gives up after `limitMs` or when `outer` is aborted.
 * Raced, not only aborted: the limit also has to hold for a request that
 * ignores its signal. */
async function withTimeLimit<T>(
  limitMs: number,
  outer: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  outer?.addEventListener("abort", abort);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort();
      reject(new Error("the station's service did not answer in time"));
    }, limitMs);
  });
  try {
    return await Promise.race([work(controller.signal), tooLate]);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", abort);
  }
}

export interface StationTraceTransport {
  /** The station's newest `TRACE_WINDOW_MS`. `previous` is the last answer
   * for the same station: a delayed-archive service (Raspberry Shake) then
   * asks only for what came after it. */
  fetchTrace(
    station: LiveStation,
    now?: number,
    previous?: StationTrace | null,
    signal?: AbortSignal,
  ): Promise<StationTrace | null>;
  /** True when the station has any data within its live allowance — the
   * map's "live" test, one small request per station, no decoding. Rejects
   * when the service refuses or does not answer: that is not "no data". */
  probeRecent(station: LiveStation, now?: number, signal?: AbortSignal): Promise<boolean>;
}

/**
 * How far back a trace request reaches: the ten minutes on screen, or the
 * station's whole live allowance when that is longer. Raspberry Shake's
 * archive is ~30 min behind, so the last ten minutes of the clock are
 * empty; asking for the last hour finds its newest data, of which the
 * newest ten minutes are shown, like every other station.
 */
export function traceLookbackMs(service: LiveStation["service"]): number {
  return Math.max(TRACE_WINDOW_MS, liveMaxAgeMs(service));
}

/** Services that serve only the long FDSN parameter names. Raspberry
 * Shake's server answers `net=…&sta=…` with 404 and `network=…&station=…`
 * with data (checked 2026-10-21); the others keep the short form they were
 * built and checked with. */
const LONG_PARAMETER_SERVICES: ReadonlySet<LiveStation["service"]> = new Set([
  "raspberryshake",
]);

function fdsnTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19);
}

export function buildDataselectUrl(
  station: LiveStation,
  startMs: number,
  endMs: number,
): string {
  const base = FDSN_SERVICE_BASE[station.service];
  const long = LONG_PARAMETER_SERVICES.has(station.service);
  const q = new URLSearchParams();
  q.set(long ? "network" : "net", station.net);
  q.set(long ? "station" : "sta", station.sta);
  if (station.loc !== undefined) q.set(long ? "location" : "loc", station.loc);
  q.set(long ? "channel" : "cha", station.channel);
  q.set(long ? "starttime" : "start", fdsnTime(startMs));
  q.set(long ? "endtime" : "end", fdsnTime(endMs));
  return `${base}/dataselect/1/query?${q.toString()}`;
}

/** The newest `windowMs` of a trace (whole samples). Pure. */
export function trimTraceToWindow(trace: StationTrace, windowMs: number): StationTrace {
  const stepMs = 1000 / trace.sps;
  const keep = Math.floor(windowMs / stepMs) + 1;
  const dropped = Math.max(0, trace.samples.length - keep);
  if (dropped === 0) return trace;
  return {
    ...trace,
    samples: trace.samples.slice(dropped),
    startMs: trace.startMs + dropped * stepMs,
  };
}

/**
 * miniSEED → segments. On the web via `seisplotjs`, loaded lazily (it is
 * large, and the Sensor tab must not pay for it until a station is
 * opened). On iOS and Android via `./miniseed`: seisplotjs registers a
 * custom element the moment it is imported, which Hermes has no DOM for;
 * that decoder is a port of the parts used here, tested against
 * seisplotjs's own output.
 */
async function decodeMiniSeed(buffer: ArrayBuffer): Promise<DecodedSegment[]> {
  if (Platform.OS !== "web") {
    return decodeMiniSeedNative(buffer);
  }
  const sp = await import("seisplotjs");
  const records = sp.miniseed.parseDataRecords(buffer);
  const seismograms = sp.miniseed.seismogramPerChannel(records);
  const segments: DecodedSegment[] = [];
  for (const seis of seismograms) {
    for (const seg of seis.segments) {
      segments.push({
        sampleRate: seg.sampleRate,
        startMs: seg.startTime.toMillis(),
        y: seg.y,
      });
    }
  }
  return segments;
}

/**
 * Merges decoded segments into one evenly sampled series, bridging gaps
 * with the last value so the plot's time axis stays honest (a gap shows as
 * a flat line, not as a jump in time). Pure; unit-tested.
 */
export function mergeSegments(
  segments: DecodedSegment[],
): Omit<StationTrace, "stationId" | "channel"> | null {
  const ordered = [...segments]
    .filter((s) => s.y.length > 0)
    .sort((a, b) => a.startMs - b.startMs);
  const first = ordered[0];
  if (!first) return null;
  const sps = first.sampleRate;
  const stepMs = 1000 / sps;
  const samples: number[] = [];
  let cursorMs = first.startMs;
  let last = 0;
  for (const seg of ordered) {
    if (seg.sampleRate !== sps) continue;
    const missing = Math.round((seg.startMs - cursorMs) / stepMs) - samples.length;
    for (let i = 0; i < missing; i += 1) samples.push(last);
    for (let i = 0; i < seg.y.length; i += 1) {
      last = Number(seg.y[i]);
      samples.push(last);
    }
    cursorMs = first.startMs;
  }
  return {
    sps,
    startMs: first.startMs,
    endMs: first.startMs + (samples.length - 1) * stepMs,
    samples,
  };
}

/** The body of a dataselect answer, or null when the service has nothing for
 * the window (204, or 404 from some services). Throws on a refusal. */
async function fetchRecords(
  url: string,
  signal: AbortSignal,
): Promise<ArrayBuffer | null> {
  const response = await fetch(url, { signal });
  if (response.status === 204 || response.status === 404) return null;
  if (!response.ok) throw new Error(`dataselect ${response.status}`);
  const buffer = await response.arrayBuffer();
  return buffer.byteLength > 0 ? buffer : null;
}

export const FdsnStationTraceTransport: StationTraceTransport = {
  async probeRecent(station, now = Date.now(), signal) {
    const startMs = now - traceLookbackMs(station.service);
    const url = buildDataselectUrl(station, startMs, startMs + PROBE_SLICE_MS);
    const records = await withTimeLimit(
      timeLimitMs("probe", station),
      signal,
      (limited) => fetchRecords(url, limited),
    );
    return records !== null;
  },
  async fetchTrace(station, now = Date.now(), previous = null, signal) {
    const lookback = traceLookbackMs(station.service);
    const delayed = lookback > TRACE_WINDOW_MS;
    // Delayed archive, already showing a recent answer: ask only from its
    // last sample on (a few KB per poll instead of the hour).
    const resume =
      delayed &&
      previous &&
      previous.stationId === station.id &&
      previous.endMs >= now - lookback
        ? previous
        : null;
    const url = buildDataselectUrl(station, resume ? resume.endMs : now - lookback, now);
    const buffer = await withTimeLimit(timeLimitMs("trace", station), signal, (limited) =>
      fetchRecords(url, limited),
    );
    if (!buffer) return resume;
    const segments = await decodeMiniSeed(buffer);
    if (resume) {
      let trace = resume;
      for (const segment of [...segments].sort((a, b) => a.startMs - b.startMs)) {
        trace = appendSegment(trace, segment, TRACE_WINDOW_MS);
      }
      return trace;
    }
    const merged = mergeSegments(segments);
    if (!merged) return null;
    const trace = { stationId: station.id, channel: station.channel, ...merged };
    return delayed ? trimTraceToWindow(trace, TRACE_WINDOW_MS) : trace;
  },
};
