import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { Platform, StyleSheet } from "react-native";

import i18n from "@/i18n";

import { MapOverlayInfoCard } from "../components/MapOverlayInfoCard";
import { MapOverlayLegend } from "../components/MapOverlayLegend";

describe("map overlay legend and card", () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage("en");
    });
  });

  it("[MP-8] always explains the pins: period, paler ones and the magnitude colours", async () => {
    await render(<MapOverlayLegend active={[]} compact={false} periodDays={180} />);
    expect(screen.getByText("Last 180 days. Paler: older than 30 days")).toBeTruthy();
    for (const band of ["<4", "4", "5", "6", "7+"]) {
      expect(screen.getByText(band)).toBeTruthy();
    }
  });

  it("[MP-8] World: a week, nothing older to explain; digits of the reader's language", async () => {
    await act(async () => {
      await i18n.changeLanguage("ckb");
    });
    await render(<MapOverlayLegend active={[]} compact={false} periodDays={7} />);
    expect(screen.getByText(/٧ ڕۆژ/)).toBeTruthy();
    expect(screen.queryByText(/٣٠/)).toBeNull();
  });

  it("shows only the sections of active layers", async () => {
    await render(
      <MapOverlayLegend
        active={["faults-afead", "site-vs30"]}
        compact={false}
        periodDays={180}
      />,
    );
    expect(screen.getByText(i18n.t("map.legend.faults"))).toBeTruthy();
    expect(screen.getByText(i18n.t("map.legend.afeadConfidence"))).toBeTruthy();
    expect(screen.getByText(i18n.t("map.legend.site"))).toBeTruthy();
    expect(screen.queryByText(i18n.t("map.legend.quakes"))).toBeNull();
  });

  it("[A2-10] on the web sits at the bottom left in Sorani too, clear of the map's (i) button", async () => {
    await act(async () => {
      await i18n.changeLanguage("ckb");
    });
    const original = Platform.OS;
    Platform.OS = "web";
    try {
      await render(<MapOverlayLegend active={["site-vs30"]} compact periodDays={180} />);
      const style = StyleSheet.flatten(
        screen.getByTestId("map-overlay-legend").props.style,
      );
      expect(style.left).toBe(8);
      expect(style.right).toBeUndefined();
    } finally {
      Platform.OS = original;
    }
  });

  it("on the phones keeps the reading-start side in Sorani (the layout mirrors it)", async () => {
    await act(async () => {
      await i18n.changeLanguage("ckb");
    });
    await render(<MapOverlayLegend active={["site-vs30"]} compact periodDays={180} />);
    const style = StyleSheet.flatten(
      screen.getByTestId("map-overlay-legend").props.style,
    );
    expect(style.right).toBe(8);
  });

  it("starts collapsed on a phone and opens on tap", async () => {
    await render(
      <MapOverlayLegend active={["historical-quakes"]} compact periodDays={180} />,
    );
    expect(screen.queryByText(i18n.t("map.legend.quakes"))).toBeNull();
    await act(async () => {
      fireEvent.press(screen.getByRole("button", { name: i18n.t("map.legend.title") }));
    });
    expect(screen.getByText(i18n.t("map.legend.eraHistorical"))).toBeTruthy();
  });

  it("describes an AFEAD fault with its source named", async () => {
    const onClose = jest.fn();
    await render(
      <MapOverlayInfoCard
        onClose={onClose}
        info={{
          kind: "fault",
          source: "afead",
          name: "Chalderan",
          zone: null,
          primary: "dextral",
          secondary: "reverse",
          slipRate: null,
          rateRank: "1",
          confidence: "A",
          references: "Trifonov et al., 1994",
          catalog: null,
        }}
      />,
    );
    expect(screen.getByText("Chalderan")).toBeTruthy();
    expect(
      screen.getByText("Right-lateral strike-slip fault, with a reverse component"),
    ).toBeTruthy();
    expect(screen.getByText(i18n.t("map.overlayInfo.rateRank1"))).toBeTruthy();
    expect(screen.getByText(i18n.t("map.overlayInfo.sourceAfead"))).toBeTruthy();
    await act(async () => {
      fireEvent.press(
        screen.getByRole("button", { name: i18n.t("map.overlayInfo.close") }),
      );
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("describes a historical earthquake with its uncertainty note, in Sorani digits", async () => {
    await act(async () => {
      await i18n.changeLanguage("ckb");
    });
    await render(
      <MapOverlayInfoCard
        onClose={() => {}}
        info={{
          kind: "quake",
          id: "bml08720001",
          year: 872,
          timeMs: null,
          magnitude: 6.8,
          magType: "Mw",
          depthKm: null,
          source: "EMME",
          era: "historical",
        }}
      />,
    );
    expect(screen.getByText(/٨٧٢/)).toBeTruthy();
    expect(screen.getByText(i18n.t("map.overlayInfo.era.historical"))).toBeTruthy();
    expect(screen.getByText(/EMME · bml08720001/)).toBeTruthy();
  });
});
