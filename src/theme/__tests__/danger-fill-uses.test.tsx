import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { AccountButton } from "@/features/account/components/AccountButton";
import { contrastRatio } from "@/features/badges/tones";
import { axisColor, axisFillColor } from "@/features/sensor/colors";
import {
  freshnessColor,
  freshnessFillColor,
} from "@/features/stations/components/colors";
import { useThemePreferencesStore } from "@/theme";
import { darkColors, lightColors } from "@/theme/semantic";

/**
 * The dark theme's red got lighter so error text is readable (4.5:1). Shapes
 * filled red with white text on them, and map symbols, keep the darker red:
 * white on the lighter red would read only 3.30:1.
 */

const DARK_TEXT_RED = darkColors.status.danger;
const FILL_RED = darkColors.status.dangerFill;

afterEach(() => {
  useThemePreferencesStore.setState({ preference: "auto" });
});

describe("which red each use takes", () => {
  it("station triangles: the list and legend take the readable red, the map and badge the fill red", () => {
    expect(freshnessColor(darkColors, "live")).toBe(DARK_TEXT_RED);
    expect(freshnessFillColor(darkColors, "live")).toBe(FILL_RED);
    expect(freshnessFillColor(lightColors, "live")).toBe(lightColors.status.danger);
    // Other tiers are not red: both helpers agree.
    for (const tier of ["recent", "silent", "unknown"] as const) {
      expect(freshnessFillColor(darkColors, tier)).toBe(freshnessColor(darkColors, tier));
    }
  });

  it("sensor X axis: lines take the readable red, the tour's filled chip the fill red", () => {
    expect(axisColor(darkColors, "x")).toBe(DARK_TEXT_RED);
    expect(axisFillColor(darkColors, "x")).toBe(FILL_RED);
    // Y and Z chips keep their fill shades too (2026-12-22, status-colours.test.ts).
    expect(axisFillColor(darkColors, "y")).toBe(darkColors.status.infoFill);
    expect(axisFillColor(darkColors, "z")).toBe(darkColors.status.successFill);
  });
});

describe("the Delete buttons on the dark theme", () => {
  beforeEach(() => {
    useThemePreferencesStore.setState({ preference: "dark" });
  });

  it("[regression] the outline Delete writes its label in the readable red", async () => {
    await render(<AccountButton label="Delete" tone="destructive" onPress={() => {}} />);
    const label = StyleSheet.flatten(screen.getByText("Delete").props.style);
    expect(label.color).toBe(DARK_TEXT_RED);
    // Was 3.56:1 on the dark page.
    expect(
      contrastRatio(String(label.color), darkColors.surface.base),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("the solid Delete keeps the fill red under its white label", async () => {
    await render(
      <AccountButton
        label="Delete permanently"
        tone="destructiveSolid"
        onPress={() => {}}
        testID="solid-delete"
      />,
    );
    const button = StyleSheet.flatten(screen.getByTestId("solid-delete").props.style);
    expect(button.backgroundColor).toBe(FILL_RED);
    const label = StyleSheet.flatten(screen.getByText("Delete permanently").props.style);
    expect(label.color).toBe("#FFFFFF");
  });
});
