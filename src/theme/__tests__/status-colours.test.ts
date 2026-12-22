import { contrastRatio } from "@/features/badges/tones";
import { damageBandColor } from "@/features/shakemap/components/RiskDamageBandTag";
import { axisChipTextColor, axisColor, axisFillColor } from "@/features/sensor/colors";
import {
  freshnessBadgeTextColor,
  freshnessColor,
  freshnessFillColor,
} from "@/features/stations/components/colors";

import { status } from "../palette";
import { darkColors, lightColors } from "../semantic";

/**
 * Green, amber and info blue readable in both themes (owner's OK 2026-12-22,
 * colour note of 2026-12-06: C1 and C2). Text, borders, icons and chart lines
 * take the readable shade of the theme; filled shapes and scale symbols keep
 * today's colours in both themes; two filled labels get dark text.
 */

const LIGHT_GROUNDS = ["#FFFFFF", "#F7F7F8", "#EDEDEF"]; // page, cards, panels
const DARK_GROUNDS = ["#000000", "#141414", "#1E1E1E"];
const AA_TEXT = 4.5;

describe("C1: the readable shades pass as text on every ground of their theme", () => {
  it.each([
    ["light", lightColors, LIGHT_GROUNDS],
    ["dark", darkColors, DARK_GROUNDS],
  ] as const)("%s theme: green, amber and info blue reach 4.5:1 on page, cards and panels", (_, colors, grounds) => {
    for (const ground of grounds) {
      expect(contrastRatio(colors.status.success, ground)).toBeGreaterThanOrEqual(AA_TEXT);
      expect(contrastRatio(colors.status.warning, ground)).toBeGreaterThanOrEqual(AA_TEXT);
      expect(contrastRatio(colors.status.info, ground)).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it("pins the chosen shades and the theme each one changes", () => {
    expect(lightColors.status.success).toBe("#217342");
    expect(lightColors.status.warning).toBe("#8D590D");
    expect(lightColors.status.info).toBe(status.info);
    expect(darkColors.status.success).toBe(status.success);
    expect(darkColors.status.warning).toBe(status.warning);
    expect(darkColors.status.info).toBe("#4B94CB");
  });

  it("the old values were the ones that failed (the reason for the change)", () => {
    expect(contrastRatio(status.success, "#EDEDEF")).toBeLessThan(3);
    expect(contrastRatio(status.warning, "#EDEDEF")).toBeLessThan(3);
    expect(contrastRatio(status.info, "#1E1E1E")).toBeLessThan(AA_TEXT);
  });
});

describe("fills keep today's colours in both themes", () => {
  it.each([
    ["light", lightColors],
    ["dark", darkColors],
  ] as const)("%s theme", (_, colors) => {
    expect(colors.status.successFill).toBe(status.success);
    expect(colors.status.warningFill).toBe(status.warning);
    expect(colors.status.infoFill).toBe(status.info);
  });

  it("station triangles (map, list, legend) and the badge keep the orange, so the legend matches the map", () => {
    for (const colors of [lightColors, darkColors]) {
      expect(freshnessColor(colors, "recent")).toBe(status.warning);
      expect(freshnessFillColor(colors, "recent")).toBe(status.warning);
    }
  });

  it("damage-band squares keep their scale colours", () => {
    for (const colors of [lightColors, darkColors]) {
      expect(damageBandColor("green", colors)).toBe(status.success);
      expect(damageBandColor("yellow", colors)).toBe(status.warning);
    }
  });

  it("sensor: lines take the readable shade, the tour's filled chips the fill", () => {
    expect(axisColor(lightColors, "z")).toBe("#217342");
    expect(axisColor(darkColors, "y")).toBe("#4B94CB");
    for (const colors of [lightColors, darkColors]) {
      expect(axisFillColor(colors, "y")).toBe(status.info);
      expect(axisFillColor(colors, "z")).toBe(status.success);
    }
  });
});

describe("C2: text on the filled labels", () => {
  it("the orange station badge and the green Z chip get dark text (5.53 and 5.31; white was 3.27 and 3.41)", () => {
    for (const colors of [lightColors, darkColors]) {
      const badgeInk = freshnessBadgeTextColor(colors, "recent");
      expect(contrastRatio(badgeInk, freshnessFillColor(colors, "recent"))).toBeGreaterThanOrEqual(AA_TEXT);
      const chipInk = axisChipTextColor(colors, "z");
      expect(contrastRatio(chipInk, axisFillColor(colors, "z"))).toBeGreaterThanOrEqual(AA_TEXT);
    }
    expect(contrastRatio("#FFFFFF", status.warning)).toBeLessThan(AA_TEXT);
    expect(contrastRatio("#FFFFFF", status.success)).toBeLessThan(AA_TEXT);
  });

  it("the blue Y chip and the red badge keep white text, which already passes", () => {
    for (const colors of [lightColors, darkColors]) {
      expect(axisChipTextColor(colors, "y")).toBe("#FFFFFF");
      expect(contrastRatio("#FFFFFF", axisFillColor(colors, "y"))).toBeGreaterThanOrEqual(AA_TEXT);
      expect(freshnessBadgeTextColor(colors, "live")).toBe("#FFFFFF");
    }
  });
});
