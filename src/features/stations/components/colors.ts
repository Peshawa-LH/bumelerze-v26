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
      // The triangle fill, the same in both themes, so the list and legend
      // keep matching the map (2026-12-22).
      return colors.status.warningFill;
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

/** Text on the details badge: white on the red, dark ink on the orange
 * (white on it read only 3.27:1; 5.53 now, colour note C2) and on grey. */
export function freshnessBadgeTextColor(
  colors: SemanticColors,
  tier: StationFreshness,
): string {
  return tier === "recent" ? colors.status.onFillInk : "#FFFFFF";
}
