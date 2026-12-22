// Earthquakes just outside the home region that still matter here. The live
// channels ask for REGION_BBOX (channels.ts); a strong earthquake a few
// kilometres past its edge was only registered when the SHAKEmap worker's own
// schedule found it (M5.8 near Van, 2026-12-19: 71 minutes). So the USGS and
// EMSC channels send a second, wider request (M >= BORDER_MIN_MAGNITUDE) and
// keep what the worker's own rule wants a map for.
//
// `isWantedForShakemap` mirrors `public.shake_worker_wanted` (migration
// 0072), itself a mirror of the engine's trigger policy: no new rule, the
// same earthquakes registered sooner. The behaviour test
// `0095-border-alerts.behaviour.mjs` compares the two on a grid of points.
//
// Pure, no runtime imports: runs under Deno, Jest and plain Node.

import type { ChannelFetchResult, RawSourceRecord } from "./types.ts";
import type { RegionBbox } from "./usgs-adapter.ts";

/** Contains every place `isWantedForShakemap` can accept (checked by a test). */
export const BORDER_BBOX: RegionBbox = {
  minLat: 29.0,
  maxLat: 41.5,
  minLon: 37.0,
  maxLon: 52.5,
};

export const BORDER_MIN_MAGNITUDE = 4.0;

/** All of Iraq: any epicentre in it is wanted (engine IRAQ_BBOX). */
const IRAQ_BBOX: RegionBbox = { minLat: 29.0, maxLat: 37.5, minLon: 38.8, maxLon: 48.8 };
const EARTH_RADIUS_KM = 6371.0088;

export function isInside(bbox: RegionBbox, lat: number, lon: number): boolean {
  return (
    lat >= bbox.minLat && lat <= bbox.maxLat && lon >= bbox.minLon && lon <= bbox.maxLon
  );
}

function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) *
      Math.cos(lat2 * rad) *
      Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function reachKm(magnitude: number): number {
  if (magnitude >= 6.5) return 300;
  if (magnitude >= 5.0) return 200;
  return 100;
}

/** True when the SHAKEmap worker would make a map: an epicentre in Iraq, or
 * one whose footprint reaches the home region. */
export function isWantedForShakemap(
  region: RegionBbox,
  lat: number,
  lon: number,
  magnitude: number,
): boolean {
  if (isInside(IRAQ_BBOX, lat, lon)) return true;
  const nearestLat = Math.min(Math.max(lat, region.minLat), region.maxLat);
  const nearestLon = Math.min(Math.max(lon, region.minLon), region.maxLon);
  return distanceKm(lat, lon, nearestLat, nearestLon) <= reachKm(magnitude);
}

/** The wide answer without what the home request already covers and without
 * what no map is wanted for. */
export function selectBorderRecords(
  region: RegionBbox,
  records: readonly RawSourceRecord[],
): RawSourceRecord[] {
  return records.filter(
    (r) =>
      r.magnitude >= BORDER_MIN_MAGNITUDE &&
      !isInside(region, r.lat, r.lon) &&
      isWantedForShakemap(region, r.lat, r.lon, r.magnitude),
  );
}

/**
 * Runs both requests at the same time and joins them. The home request
 * decides whether the run succeeded, exactly as before; a failed border
 * request is only reported (`border.error`), and the next run is its retry.
 */
export async function fetchWithBorder(
  region: RegionBbox,
  fetchHome: () => Promise<ChannelFetchResult>,
  fetchBorder: () => Promise<ChannelFetchResult>,
): Promise<ChannelFetchResult> {
  const [home, border] = await Promise.allSettled([fetchHome(), fetchBorder()]);
  if (home.status === "rejected") {
    throw home.reason;
  }
  if (border.status === "rejected") {
    const reason: unknown = border.reason;
    return {
      ...home.value,
      border: {
        kept: 0,
        error: reason instanceof Error ? reason.message : String(reason),
      },
    };
  }
  const known = new Set(home.value.records.map((r) => r.providerEventId));
  const kept = selectBorderRecords(region, border.value.records).filter(
    (r) => !known.has(r.providerEventId),
  );
  return {
    ...home.value,
    records: [...home.value.records, ...kept],
    border: { kept: kept.length, error: null },
  };
}
