import type { LiveStation } from "./types";

/** Half of the smallest comfortable touch target (44 px): the triangle itself
 * is only 18 px wide. The phone app's map uses the same margin. */
export const STATION_TAP_RADIUS_PX = 22;

/** The station whose triangle is nearest to a tapped point, if one is within
 * reach of a finger. `project` gives a station's place on the map in px. */
export function nearestStation(
  point: { x: number; y: number },
  stations: readonly LiveStation[],
  project: (lngLat: [number, number]) => { x: number; y: number },
): LiveStation | null {
  let nearest: LiveStation | null = null;
  let nearestPx = STATION_TAP_RADIUS_PX;
  for (const station of stations) {
    const at = project([station.lon, station.lat]);
    const px = Math.hypot(at.x - point.x, at.y - point.y);
    if (px <= nearestPx) {
      nearest = station;
      nearestPx = px;
    }
  }
  return nearest;
}
