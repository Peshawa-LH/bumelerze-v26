import type { SemanticColors } from "@/theme";
import type { StationFreshness } from "../types";

/** Triangle and badge colour per tier — red live, orange delayed, grey
 * none (owner, 2026-09-27); silent stations are drawn, greyed
 * (owner, 2026-09-27: every Iraqi station shown as a station and a place,
 * with no data on the figure). */
export function freshnessColor(colors: SemanticColors, tier: StationFreshness): string {
  switch (tier) {
    case "live":
      return colors.status.danger;
    case "recent":
      return colors.status.warning;
    case "silent":
      return colors.text.tertiary;
    case "unknown":
      return colors.text.secondary;
  }
}

/** The same tiers for the map triangles and the details badge (white text on
 * it): live keeps the fill red, the same in both themes. */
export function freshnessFillColor(
  colors: SemanticColors,
  tier: StationFreshness,
): string {
  return tier === "live" ? colors.status.dangerFill : freshnessColor(colors, tier);
}
