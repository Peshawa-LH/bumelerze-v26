import { REGION_BBOX } from "@/features/events";

import type { RegionBbox } from "./marker-helpers";

/**
 * "Home" on the Map tab (owner, 2026-09-27): about 150 km around the
 * reader's own location, when a fix is already known. Fixed half-spans in
 * degrees rather than a projection: at this latitude 0.7° of latitude and
 * 0.9° of longitude are both about 75–80 km, and Home is a framing, not a
 * measurement. Shared by the web and the phone map.
 */
export function homeBboxAround(lat: number, lon: number): RegionBbox {
  return { minLat: lat - 0.7, maxLat: lat + 0.7, minLon: lon - 0.9, maxLon: lon + 0.9 };
}

/**
 * What "Home" frames: the reader's own area, or all of Kurdistan when their
 * location is unknown or outside the region (review MP-7: from Germany it
 * opened a map without a single pin).
 */
export function homeBbox(reader: { lat: number; lon: number } | null): RegionBbox {
  const inRegion =
    reader !== null &&
    reader.lat >= REGION_BBOX.minLat &&
    reader.lat <= REGION_BBOX.maxLat &&
    reader.lon >= REGION_BBOX.minLon &&
    reader.lon <= REGION_BBOX.maxLon;
  return inRegion ? homeBboxAround(reader.lat, reader.lon) : REGION_BBOX;
}
