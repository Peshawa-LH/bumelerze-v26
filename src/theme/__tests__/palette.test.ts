import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  dangerDark,
  damageGradeOnFillDark,
  damageGradeOnFillLight,
  damageGradePalette,
  intensityOnFillDark,
  intensityOnFillLight,
  intensityRamp,
  logoBrand,
  neutral,
  magnitudeBandPalette,
  status,
} from "../palette";
import { darkColors, lightColors } from "../semantic";

/**
 * Standalone WCAG 2.x relative-luminance/contrast-ratio helpers, reimplemented
 * here (not imported from app code — there is no shared contrast utility
 * yet) so this test independently verifies the "per-swatch on-fill color
 * chosen for contrast" invariant rather than just re-asserting the same
 * hand-picked values the palette file already hardcodes.
 */
function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return [r, g, b];
}

function channelLuminance(channel255: number): number {
  const c = channel255 / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return (
    0.2126 * channelLuminance(r) +
    0.7152 * channelLuminance(g) +
    0.0722 * channelLuminance(b)
  );
}

function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

const LIGHT_DARK_TEXT = "#1E1E1E"; // neutral[1000], intensityOnFillLight's dark option
const LIGHT_LIGHT_TEXT = "#FFFFFF"; // intensityOnFillLight's white option
const DARK_DARK_TEXT = "#161616"; // intensityOnFillDark's dark option
const DARK_LIGHT_TEXT = "#F2F2F3"; // intensityOnFillDark's white option
const DARK_SURFACE = "#141414"; // colors.surface.raised, dark theme
const LIGHT_SURFACE = "#FFFFFF"; // colors.surface.base, light theme

describe("intensity ramp — toolkit provenance (the UI backlog item 8)", () => {
  it("has exactly 13 entries (index 0 unused placeholder + I..XII)", () => {
    expect(intensityRamp).toHaveLength(13);
    expect(intensityOnFillLight).toHaveLength(13);
    expect(intensityOnFillDark).toHaveLength(13);
    expect(intensityRamp[0]).toBe("");
  });

  it("matches the toolkit's ems_colors extraction verbatim for levels I-X", () => {
    // The SHAKEmaps toolkit's modules/utils/SHAKEtools.py, contour_scale(...,
    // scale_type="ems"), the `ems_colors` list — see palette.ts's provenance
    // comment for the full citation. XI/XII are NOT toolkit-verbatim as of
    // the 2026-08-17 light/dark unification wave (see palette.ts's own
    // [REVIEW visual] comment) — checked separately below.
    expect(intensityRamp.slice(0, 11)).toEqual([
      "",
      "#FFFFFF",
      "#EDEFF3",
      "#ACB4CE",
      "#A1D7E3",
      "#8FC891",
      "#F9EC33",
      "#EEB509",
      "#E9872D",
      "#DF532A",
      "#D9262A",
    ]);
  });

  it("does NOT merge II and III into a shared swatch (the old placeholder's convention) — the toolkit gives each its own color", () => {
    expect(intensityRamp[2]).not.toBe(intensityRamp[3]);
  });

  it("clears a 3:1 contrast floor against the dark theme's card background (#141414) for every level, including XI/XII", () => {
    for (let level = 1; level <= 12; level += 1) {
      const fill = intensityRamp[level];
      expect(fill).toBeDefined();
      expect(contrastRatio(fill!, DARK_SURFACE)).toBeGreaterThanOrEqual(3);
    }
  });

  it("XI/XII clear a 3:1 contrast floor against the light theme's surface (#FFFFFF) — the other requirement the unification had to hold simultaneously (level I is deliberately white-on-white, see the array's own doc comment, so this is scoped to the two changed levels, not all 12)", () => {
    for (const level of [11, 12]) {
      const fill = intensityRamp[level];
      expect(fill).toBeDefined();
      expect(contrastRatio(fill!, LIGHT_SURFACE)).toBeGreaterThanOrEqual(3);
    }
  });

  it("XI/XII (2026-08-17 unification): pins the exact unified hex values so a future change is caught, not silently accepted", () => {
    expect(intensityRamp[11]).toBe("#DB0000");
    expect(intensityRamp[12]).toBe("#CC0000");
  });

  it("XI/XII stay ordered as increasing severity after X (each level darker/lower-luminance than the last)", () => {
    const lumX = relativeLuminance(intensityRamp[10]!);
    const lumXI = relativeLuminance(intensityRamp[11]!);
    const lumXII = relativeLuminance(intensityRamp[12]!);
    expect(lumXI).toBeLessThan(lumX);
    expect(lumXII).toBeLessThan(lumXI);
  });

  it("XI/XII pin their exact measured contrast figures against both surfaces", () => {
    expect(contrastRatio(intensityRamp[11]!, DARK_SURFACE)).toBeCloseTo(3.52, 1);
    expect(contrastRatio(intensityRamp[11]!, LIGHT_SURFACE)).toBeCloseTo(5.23, 1);
    expect(contrastRatio(intensityRamp[12]!, DARK_SURFACE)).toBeCloseTo(3.13, 1);
    expect(contrastRatio(intensityRamp[12]!, LIGHT_SURFACE)).toBeCloseTo(5.89, 1);
  });
});

describe("intensity on-fill text color — WCAG contrast, not eyeballed", () => {
  it("light theme: every level's chosen on-fill color is the higher-contrast of the two available text options", () => {
    // Level IX (`#DF532A`) is a documented, deliberate exception (see
    // palette.ts's on-fill comment): its best available option only
    // reaches ~4.29:1 (below the 4.5:1 AA-normal-text ratio every other
    // level clears), so it's checked against the 3:1 WCAG 1.4.11
    // "graphical object" floor instead of 4.5.
    const BORDERLINE_LEVELS = new Set([9]);

    for (let level = 1; level <= 12; level += 1) {
      const fill = intensityRamp[level];
      const chosen = intensityOnFillLight[level];
      expect(fill).toBeDefined();
      expect(chosen).toBeDefined();

      const darkOption = contrastRatio(fill!, LIGHT_DARK_TEXT);
      const lightOption = contrastRatio(fill!, LIGHT_LIGHT_TEXT);
      const expected = darkOption >= lightOption ? LIGHT_DARK_TEXT : LIGHT_LIGHT_TEXT;
      const bestRatio = Math.max(darkOption, lightOption);

      expect(chosen).toBe(expected);
      expect(bestRatio).toBeGreaterThanOrEqual(BORDERLINE_LEVELS.has(level) ? 3 : 4.5);
    }
  });

  it("pins level IX's exact borderline contrast figures so a future hex change is caught, not silently accepted", () => {
    const fill = intensityRamp[9];
    expect(fill).toBe("#DF532A");
    expect(contrastRatio(fill!, LIGHT_DARK_TEXT)).toBeCloseTo(4.293, 2);
    expect(contrastRatio(fill!, LIGHT_LIGHT_TEXT)).toBeCloseTo(3.883, 2);
  });

  it("dark theme: every level's chosen on-fill color is the higher-contrast of the two available text options", () => {
    for (let level = 1; level <= 12; level += 1) {
      const fill = intensityRamp[level];
      const chosen = intensityOnFillDark[level];
      expect(fill).toBeDefined();
      expect(chosen).toBeDefined();

      const darkOption = contrastRatio(fill!, DARK_DARK_TEXT);
      const lightOption = contrastRatio(fill!, DARK_LIGHT_TEXT);
      const expected = darkOption >= lightOption ? DARK_DARK_TEXT : DARK_LIGHT_TEXT;

      expect(chosen).toBe(expected);
      expect(Math.max(darkOption, lightOption)).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("damage-grade palette — own 5-color set, decoupled from the intensity ramp (2026-08-17 update wave §2.2b)", () => {
  it("has exactly 6 entries (index 0 unused placeholder + DG1..DG5) in every array", () => {
    expect(damageGradePalette).toHaveLength(6);
    expect(damageGradeOnFillLight).toHaveLength(6);
    expect(damageGradeOnFillDark).toHaveLength(6);
    expect(damageGradePalette[0]).toBe("");
  });

  it("matches the owner-specified hexes exactly for DG3/DG4/DG5", () => {
    expect(damageGradePalette[3]).toBe("#F9EC33");
    expect(damageGradePalette[4]).toBe("#DF532A");
    // Owner, 2026-09-21: "damage grade 5 should be red". #440001 was a
    // near-black maroon that read as a hole at the top of a green-to-
    // orange ramp and separated from DG4 by darkness alone.
    expect(damageGradePalette[5]).toBe("#B3141A");
  });

  it("DG2 (light green) reuses the intensity ramp's level V verbatim", () => {
    expect(damageGradePalette[2]).toBe(intensityRamp[5]);
  });

  it("DG1 (dark green) is a distinct new token, not a re-hue of DG2 or any status color", () => {
    expect(damageGradePalette[1]).toBe("#1B5E20");
    expect(damageGradePalette[1]).not.toBe(damageGradePalette[2]);
  });

  it("every swatch's chosen on-fill text (both themes) is the higher-contrast of the two available options", () => {
    const BORDERLINE_GRADES = new Set([4]); // #DF532A, same borderline case as the ramp's IX

    for (let grade = 1; grade <= 5; grade += 1) {
      const fill = damageGradePalette[grade];
      expect(fill).toBeDefined();

      const lightDarkOption = contrastRatio(fill!, LIGHT_DARK_TEXT);
      const lightLightOption = contrastRatio(fill!, LIGHT_LIGHT_TEXT);
      const expectedLight =
        lightDarkOption >= lightLightOption ? LIGHT_DARK_TEXT : LIGHT_LIGHT_TEXT;
      expect(damageGradeOnFillLight[grade]).toBe(expectedLight);
      expect(Math.max(lightDarkOption, lightLightOption)).toBeGreaterThanOrEqual(
        BORDERLINE_GRADES.has(grade) ? 3 : 4.5,
      );

      const darkDarkOption = contrastRatio(fill!, DARK_DARK_TEXT);
      const darkLightOption = contrastRatio(fill!, DARK_LIGHT_TEXT);
      const expectedDark =
        darkDarkOption >= darkLightOption ? DARK_DARK_TEXT : DARK_LIGHT_TEXT;
      expect(damageGradeOnFillDark[grade]).toBe(expectedDark);
      expect(Math.max(darkDarkOption, darkLightOption)).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("text.tertiary — WCAG-AA contrast against surface.base (Phase 5 accessibility audit)", () => {
  // Real screen content uses this token at normal (not "large") text sizes
  // — notificationSettings.fatigueFooter,
  // sensor.gravityNote — plus the always-visible bottom-tab-bar inactive
  // icon/label color, so it needs the full 4.5:1 normal-text floor, not
  // just the 3:1 large-text/graphical-object floor.
  const AA_NORMAL_TEXT_FLOOR = 4.5;

  it("light theme: text.tertiary on surface.base clears 4.5:1 (previously neutral[500] at ~2.43:1 — a real AA failure)", () => {
    expect(lightColors.text.tertiary).toBe(neutral[650]);
    expect(
      contrastRatio(lightColors.text.tertiary, lightColors.surface.base),
    ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT_FLOOR);
  });

  it("dark theme: text.tertiary on surface.base clears 4.5:1 (previously neutral[700] at ~3.1:1 — a real AA failure)", () => {
    expect(darkColors.text.tertiary).toBe(neutral[600]);
    expect(
      contrastRatio(darkColors.text.tertiary, darkColors.surface.base),
    ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT_FLOOR);
  });

  it("keeps text.tertiary visibly distinct from text.secondary in both themes (a hierarchy, not a duplicate)", () => {
    expect(lightColors.text.tertiary).not.toBe(lightColors.text.secondary);
    expect(darkColors.text.tertiary).not.toBe(darkColors.text.secondary);
  });
});

describe("brand.onPrimary (dark theme) — WCAG-AA contrast against brand.primary (Phase 5 accessibility audit)", () => {
  // This pair is the primary CTA button text/fill combo used on nearly
  // every onboarding + felt-report screen — a real, high-traffic failure,
  // not an edge case.
  it("dark theme: brand.onPrimary on brand.primary clears 4.5:1 (previously neutral[1100] at ~3.89:1 — a real AA failure)", () => {
    expect(darkColors.brand.onPrimary).toBe(neutral[0]);
    expect(
      contrastRatio(darkColors.brand.onPrimary, darkColors.brand.primary),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

describe("logoBrand — must never drift from the logo package's own tokens", () => {
  // palette.ts's `logoBrand` is a hand-copy (React Native has no runtime
  // filesystem access to read the JSON file directly) — this test is the
  // guard against that copy going stale, reading the same JSON file this
  // Node/Jest process CAN see.
  const tokensPath = join(
    __dirname,
    "../../../assets/brand/tokens/bumelerze-colors.json",
  );
  const tokens = JSON.parse(readFileSync(tokensPath, "utf8")) as {
    colors: Record<string, { hex: string }>;
  };

  it.each([
    ["signalRed", "signal-red"],
    ["warmIvory", "warm-ivory"],
    ["endpointGold", "endpoint-gold"],
    ["wordmarkInk", "wordmark-ink"],
    ["approvedNavy", "approved-navy"],
    ["presentationOffWhite", "presentation-off-white"],
  ] as const)("logoBrand.%s matches the logo package's colors['%s']", (key, tokenKey) => {
    expect(logoBrand[key]).toBe(tokens.colors[tokenKey]?.hex);
  });
});

/** The event-card magnitude stripe (owner directive 2026-09-23). A stripe
 * is a graphical object, so the bar is WCAG's 3:1 non-text floor, and it
 * has to clear it on BOTH themes because this ramp is theme-independent. */
describe("magnitudeBandPalette", () => {
  const bands = ["minor", "light", "moderate", "strong", "major"] as const;

  it.each(bands)("keeps %s legible on both theme surfaces", (band) => {
    const hex = magnitudeBandPalette[band];
    expect(contrastRatio(hex, DARK_SURFACE)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(hex, LIGHT_SURFACE)).toBeGreaterThanOrEqual(3);
  });

  it("borrows no color from the IMS-25 intensity ramp", () => {
    // The design language §3.2: magnitude must never be colored as
    // intensity. Sharing the cool-to-hot ORDER is the point; sharing a hex
    // would make a size hint look like a shaking measurement.
    const ems = new Set(intensityRamp.filter(Boolean));
    for (const band of bands) {
      expect(ems.has(magnitudeBandPalette[band])).toBe(false);
    }
  });

  it("is theme-independent — one ramp, not a light/dark pair", () => {
    expect(lightColors.magnitudeBand).toBe(darkColors.magnitudeBand);
  });

  it("has five distinct colors", () => {
    expect(new Set(bands.map((b) => magnitudeBandPalette[b])).size).toBe(5);
  });
});

describe("link text — WCAG AA (4.5:1) on every surface it sits on", () => {
  // Phase 5 accessibility audit #18: the dark link (then the brand blue
  // #3E7C93) read 3.96:1 on cards and 3.58:1 on sunken panels.
  it.each([
    ["light", lightColors],
    ["dark", darkColors],
  ] as const)("%s theme", (_name, colors) => {
    for (const surface of [
      colors.surface.base,
      colors.surface.raised,
      colors.surface.sunken,
    ]) {
      expect(contrastRatio(colors.text.link, surface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("the dark link stays the brand blue's hue, only lighter; the brand fill is unchanged", () => {
    expect(darkColors.text.link).not.toBe(darkColors.brand.primary);
    expect(darkColors.brand.primary).toBe("#3E7C93");
  });
});

describe("danger red — readable on the dark theme too (2026-12-05)", () => {
  const THEMES = [
    ["light", lightColors],
    ["dark", darkColors],
  ] as const;

  it.each(THEMES)(
    "%s theme: error text, borders and icons reach 4.5:1 on the page, cards and panels",
    (_name, colors) => {
      for (const surface of [
        colors.surface.base,
        colors.surface.raised,
        colors.surface.sunken,
      ]) {
        expect(contrastRatio(colors.status.danger, surface)).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it.each(THEMES)("%s theme: white text on a red fill reaches 4.5:1", (_name, colors) => {
    expect(contrastRatio("#FFFFFF", colors.status.dangerFill)).toBeGreaterThanOrEqual(
      4.5,
    );
  });

  it("[regression] the one red used to read 3.56 / 3.12 / 2.83 on the dark page, cards and panels", () => {
    expect(contrastRatio(status.danger, "#000000")).toBeCloseTo(3.56, 1);
    expect(contrastRatio(status.danger, "#141414")).toBeCloseTo(3.12, 1);
    expect(contrastRatio(status.danger, "#1E1E1E")).toBeCloseTo(2.83, 1);
    expect(darkColors.status.danger).toBe(dangerDark);
  });

  it("fills and map symbols keep today's red, the same in both themes; the light theme is unchanged", () => {
    expect(lightColors.status.danger).toBe("#C3202B");
    expect(lightColors.status.dangerFill).toBe("#C3202B");
    expect(darkColors.status.dangerFill).toBe("#C3202B");
  });

  it("white on the lighter red would fail, which is why fills keep the darker red", () => {
    expect(contrastRatio("#FFFFFF", dangerDark)).toBeLessThan(4.5);
  });
});
