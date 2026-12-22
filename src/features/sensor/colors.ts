import type { SemanticColors } from "@/theme";
import type { AxisKey } from "./types";

/**
 * Axis→color mapping derived from the app's existing `status.*` semantic
 * tokens (already used elsewhere, e.g. `EventCard`'s magnitude accent
 * stripe) rather than inventing new palette entries: three visually distinct
 * hues (red / blue / green), never reusing the reserved `action.felt` red
 * (that token is exclusively the felt-report CTA). Lines and dots on the
 * page; the red is a little lighter in the dark theme (`status.danger`).
 * A filled chip with white text uses `axisFillColor`.
 */
export function axisColor(colors: SemanticColors, axis: AxisKey): string {
  switch (axis) {
    case "x":
      return colors.status.danger;
    case "y":
      return colors.status.info;
    case "z":
      return colors.status.success;
  }
}

/** The axis color for a filled chip: the fill shades (`status.*Fill`), the
 * same in both themes. */
export function axisFillColor(colors: SemanticColors, axis: AxisKey): string {
  switch (axis) {
    case "x":
      return colors.status.dangerFill;
    case "y":
      return colors.status.infoFill;
    case "z":
      return colors.status.successFill;
  }
}

/** Text on a filled axis chip: white on the red and the blue, dark ink on the
 * green (white read only 3.41:1 there; 5.31 now, colour note C2). */
export function axisChipTextColor(colors: SemanticColors, axis: AxisKey): string {
  return axis === "z" ? colors.status.onFillInk : AXIS_CHIP_ON_FILL_TEXT;
}

/**
 * Text color used on top of a *filled* axis chip (see `AxisToggleChips`).
 * Deliberately not `colors.text.inverse` — that token flips per color
 * scheme (near-white in light mode, near-black in dark mode) because it's
 * designed to sit on `colors.brand.primary`, which itself flips lightness
 * per scheme. The three chip fills (`axisFillColor`) do not flip — they're
 * the same dark, saturated hex in both themes (palette.ts) — so a single
 * white always reads correctly on top of them. Same placeholder-palette caveat as
 * the rest of `palette.ts`: exact contrast is owner-review territory, not
 * locked here.
 */
export const AXIS_CHIP_ON_FILL_TEXT = "#FFFFFF";
