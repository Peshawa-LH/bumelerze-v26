import { render, screen } from "@testing-library/react-native";

import { isolateNumeric } from "@/features/events";
import i18n from "@/i18n";
import { HandbookResultTable } from "../components/HandbookResultTable";
import { formatNearbySoilSummary, formatNearestSoilPoint } from "../format";
import type { HandbookLookupResult } from "../types";

const NEAREST_POINT = {
  point: {
    id: "SP10-RC878-2022",
    method: "hvsr" as const,
    lat: 35.5763,
    lon: 45.4196,
    ec8: "C",
    nehrp: "D",
    vs30EstimateMS: 467,
  },
  distanceKm: 1.9,
};

const SECOND_POINT = {
  point: {
    id: "SP11-RB89E-2022",
    method: "borehole" as const,
    lat: 35.5681,
    lon: 45.4133,
    ec8: "B",
    nehrp: "C",
    vs30EstimateMS: null,
  },
  distanceKm: 5.2,
};

const FULL_RESULT: HandbookLookupResult = {
  lat: 35.56,
  lon: 45.43,
  pgaZone: { zone: "V", pgaG: 0.5, ring: [] },
  vs30MS: 467,
  vs30Citation: "Index of /pub/srtm30_plus. Retrieved February 8, 2023 from https://topex.ucsd.edu/pub/srtm30_plus/",
  siteClass: { ec8: "B", nehrp: "C" },
  nearbySoilPoints: [NEAREST_POINT, SECOND_POINT],
  isc2025: {
  values: {
      ss2475: 1.22,
      s12475: 0.49,
      pga2475: 0.24,
      ss1000: 0.79,
      s11000: 0.32,
      pga1000: 0.16,
    },
    zone: { zone: "IV", ssMinG: 0.95, ssMaxG: 1.35, ring: [] },
    nearestDistrict: {
      district: {
        id: "18.4",
        nameEn: "Derbendikhan",
        nameAr: "دربندیخان",
        governorate: "Sulaymaniyah",
        lat: 35.196,
        lon: 45.733,
        ss2475G: 1.25,
        s12475G: 0.5,
        ss1000G: 0.81,
        s11000G: 0.32,
        pga2475G: 0.25,
        pga1000G: 0.16,
        zone: "IV",
      },
      distanceKm: 27.9,
    },
  },
};

const OUT_OF_COVERAGE_RESULT: HandbookLookupResult = {
  lat: 48.8566,
  lon: 2.3522,
  pgaZone: null,
  vs30MS: null,
  vs30Citation: FULL_RESULT.vs30Citation,
  siteClass: null,
  isc2025: { values: null, zone: null, nearestDistrict: null },
  nearbySoilPoints: [],
};

describe("HandbookResultTable", () => {
  const originalLanguage = i18n.language;

  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage(originalLanguage);
  });

  it("shows every populated row with its own citation, as a compact table (owner feedback 2026-08-21)", async () => {
    await render(<HandbookResultTable result={FULL_RESULT} />);

    // PGA row + citation.
    expect(screen.getByText("Design PGA")).toBeTruthy();
    expect(screen.getByText("Iraqi Seismic Code 2017, design-PGA zonation map")).toBeTruthy();

    // Vs30 row: caveat sublabel + citation (the verbatim source citation
    // string) — the exact rounded numeral is covered by format.test.ts,
    // not duplicated here.
    expect(screen.getByText("Vs30")).toBeTruthy();
    expect(screen.getByText("Global topographic-slope model, not a site measurement")).toBeTruthy();
    expect(screen.getByText(FULL_RESULT.vs30Citation)).toBeTruthy();

    // Site-class row: EC8 only, no NEHRP anywhere in the row. The value is a
    // Latin code line, isolated as one unit (B-7).
    expect(screen.getByText("Site class")).toBeTruthy();
    expect(screen.getByText(isolateNumeric("EC8 B"))).toBeTruthy();
    expect(screen.getByText("Eurocode 8 (EN 1998-1) Table 3.1")).toBeTruthy();
    expect(screen.queryByText(/NEHRP/)).toBeNull();

    // Soil section: one summarized row (nearest point), not a per-point
    // list — the whole point of this fix.
    expect(screen.getByText("Nearest measured soil/site point")).toBeTruthy();
    expect(
      screen.getByText(formatNearbySoilSummary(FULL_RESULT.nearbySoilPoints.length, "en", i18n.t)),
    ).toBeTruthy();
    expect(
      screen.getByText(formatNearestSoilPoint(NEAREST_POINT, "en", i18n.t)),
    ).toBeTruthy();
    // The second (farther) point is folded into the count, not rendered
    // as its own card.
    expect(screen.queryByText(/SP11-RB89E-2022/)).toBeNull();
    expect(
      screen.getByText(
        "Sulaimani soil/site investigation, 2024 (Peshawa L. Hasan, DAAD-Iraq / KISC field campaign)",
      ),
    ).toBeTruthy();

    // GMPE transparency row + its note; the model list is a Latin token
    // line, isolated as one unit.
    expect(screen.getByText("Ground-motion models used in this app")).toBeTruthy();
    expect(screen.getByText(isolateNumeric("CY14, ASB14, BSSA14, Kale15-Iran"))).toBeTruthy();
  });

  it("lays every row out in the app language's direction under Sorani, not by its first letter (B-7)", async () => {
    await i18n.changeLanguage("ckb");
    await render(<HandbookResultTable result={FULL_RESULT} />);

    // "Ss ١.٢٢g / S1 ٠.٤٩g / PGA ٠.٢٤g" starts with a Latin token: without
    // an explicit direction the browser laid the Sorani card out LTR.
    for (const value of screen.getAllByTestId("handbook-row-value")) {
      const style = Object.assign({}, ...[value.props.style].flat());
      expect(style.writingDirection).toBe("rtl");
      expect(style.textAlign).toBe("right");
    }
    const isc = screen.getByText(/Ss ١\.٢٢g/);
    expect(isc.props.children).toBe(isolateNumeric("Ss ١.٢٢g / S1 ٠.٤٩g / PGA ٠.٢٤g"));
  });

  it("[A2-10] keeps a Latin-only source citation in its own order inside the Sorani card", async () => {
    await i18n.changeLanguage("ckb");
    await render(<HandbookResultTable result={FULL_RESULT} />);

    // Unisolated, the right-to-left paragraph moved the closing "/" of the
    // web address to the start of the line ("/from https://…") on the web.
    expect(screen.getByText(`\u2066${FULL_RESULT.vs30Citation}\u2069`)).toBeTruthy();
    // A Sorani citation keeps the card's own direction (B-7): not isolated.
    const sorani = i18n.t("handbook.rows.siteClass.citation");
    expect(screen.getByText(sorani)).toBeTruthy();
  });

  it("shows the honest outside-zonation / unavailable states and hides the soil section entirely when out of coverage", async () => {
    await render(<HandbookResultTable result={OUT_OF_COVERAGE_RESULT} />);

    expect(
      screen.getByText("This location is outside the Iraqi Seismic Code 2017 zonation map."),
    ).toBeTruthy();
    expect(screen.getByText("No Vs30 data at this location.")).toBeTruthy();
    expect(screen.queryByText("Site class")).toBeNull();
    expect(screen.queryByText("Nearest measured soil/site point")).toBeNull();

    // The GMPE row is static and still shown even with nothing else covered.
    expect(screen.getByText("Ground-motion models used in this app")).toBeTruthy();

    // Overarching "nothing covers this" message.
    expect(screen.getByText("No bundled data covers this location.")).toBeTruthy();
  });
});
