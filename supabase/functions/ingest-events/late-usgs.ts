// USGS adds and corrects some earthquakes days or weeks later, when the
// minute-by-minute request (3 days back) no longer asks for them: the M4.4 of
// 2 December 2026 was listed 21 days after it happened. So one run a day also
// asks for the last 60 days, home region and border together (about 20
// earthquakes). Known, unchanged records cost no write. A failed request is
// only reported; the next day's asks for the same 60 days.
//
// Pure, no runtime imports: runs under Deno, Jest and plain Node.

import { isInside, selectBorderRecords } from "./border.ts";
import type { ChannelFetchResult } from "./types.ts";
import type { RegionBbox } from "./usgs-adapter.ts";

const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
export const LATE_LOOKBACK_MS = 60 * DAY_MINUTES * MINUTE_MS;
/** 03:40 UTC, a quiet minute. The USGS job runs every minute. */
const LATE_MINUTE_OF_DAY = 3 * 60 + 40;

export function isLateUsgsMinute(nowMs: number): boolean {
  return Math.floor(nowMs / MINUTE_MS) % DAY_MINUTES === LATE_MINUTE_OF_DAY;
}

export async function withLateRecords(
  region: RegionBbox,
  current: Promise<ChannelFetchResult>,
  fetchLate: () => Promise<ChannelFetchResult>,
): Promise<ChannelFetchResult> {
  const [now, late] = await Promise.allSettled([current, fetchLate()]);
  if (now.status === "rejected") {
    throw now.reason;
  }
  if (late.status === "rejected") {
    const reason: unknown = late.reason;
    return {
      ...now.value,
      late: { kept: 0, error: reason instanceof Error ? reason.message : String(reason) },
    };
  }
  const known = new Set(now.value.records.map((r) => r.providerEventId));
  const border = new Set(selectBorderRecords(region, late.value.records));
  const kept = late.value.records.filter(
    (r) =>
      !known.has(r.providerEventId) && (isInside(region, r.lat, r.lon) || border.has(r)),
  );
  return {
    ...now.value,
    records: [...now.value.records, ...kept],
    late: { kept: kept.length, error: null },
  };
}
