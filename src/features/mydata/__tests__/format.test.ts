import i18n from "@/i18n";
import type {
  EventRegistration,
  QueueItem,
  Tier1Report,
  Tier2Report,
} from "@/features/felt";

import {
  buildContributionRow,
  formatContributorId,
  formatMonthYear,
  resolveSyncStatus,
} from "../format";

/**
 * Pure view-model logic for the My Data screen (D26 item 7). No rendering
 * here — `ContributionRow.test.tsx` covers the component that consumes
 * this output.
 */

const SAMPLE_TIER1: Tier1Report = {
  reportId: "report-1",
  deviceId: "abcdef1234567890",
  eventId: null,
  eventRegistration: null,
  cartoonLevel: 4,
  location: { quality: "gps", lat: 36.19, lon: 44.01 },
  feltAt: 1_700_000_000_000,
  createdAt: 1_700_000_000_000,
  submittedAt: null,
};

const SAMPLE_EVENT_REGISTRATION: EventRegistration = {
  provider: "usgs",
  providerId: "us1000abcd",
  originTime: 1_699_999_000_000,
  lat: 35.56,
  lon: 45.43,
  depthKm: 10,
  magnitude: 5.4,
  magType: "mww",
  placeName: "32 km SE of Halabja, Iraq",
};

function makeQueueItem(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    tier1: SAMPLE_TIER1,
    tier2: null,
    state: "queued",
    attempts: 0,
    lastAttemptAt: null,
    nextRetryAt: null,
    photoState: null,
    ...overrides,
  };
}

const SAMPLE_TIER2: Tier2Report = {
  detailId: "detail-1",
  feltReportId: "report-1",
  deviceId: "abcdef1234567890",
  answers: {
    situation: "inside",
    felt: "yes",
    othersFelt: "most",
    motion: "strong",
    reaction: "noticed",
    stand: "no",
    shelf: "no",
    picture: "no",
    furniture: "no",
    buildingDamageLevel: 3,
    damageTypology: "lowrise",
    roadDamageLevel: 0,
    comment: null,
  },
  photoUri: null,
  createdAt: 1_700_000_001_000,
};

describe("formatContributorId", () => {
  it("shows the device fingerprint upper-cased, 8 characters", () => {
    expect(formatContributorId("ee5be487")).toBe("EE5BE487");
    expect(formatContributorId("abcdef1234567890")).toBe("ABCDEF12");
  });

  it("keeps a short value as it is", () => {
    expect(formatContributorId("abc")).toBe("ABC");
  });
});

describe("resolveSyncStatus", () => {
  it("reports 'submitted' only for the submitted queue state", () => {
    expect(resolveSyncStatus(makeQueueItem({ state: "submitted" }))).toBe("submitted");
  });

  it.each(["queued", "syncing", "awaiting-backend", "failed"] as const)(
    "reports 'on-device' for the %s queue state",
    (state) => {
      expect(resolveSyncStatus(makeQueueItem({ state }))).toBe("on-device");
    },
  );
});

describe("buildContributionRow", () => {
  const originalLanguage = i18n.language;

  afterEach(async () => {
    await i18n.changeLanguage(originalLanguage);
  });

  it("builds a row with no event/damage for a bare tier-1-only, unassigned report", () => {
    const row = buildContributionRow(makeQueueItem(), "en", i18n.t.bind(i18n));

    expect(row.reportId).toBe("report-1");
    expect(row.eventLabel).toBeNull();
    expect(row.level).toBe(4);
    expect(row.levelLabel).toBe("4 - Felt by many");
    expect(row.damage).toBeNull();
    expect(row.syncStatus).toBe("on-device");
    expect(row.syncStatusText).toBe("On this device");
    expect(row.dateText.length).toBeGreaterThan(0);
  });

  it("surfaces OUR place line for the registered epicentre, not the provider sentence", () => {
    const item = makeQueueItem({
      tier1: {
        ...SAMPLE_TIER1,
        eventId: "us1000abcd",
        eventRegistration: SAMPLE_EVENT_REGISTRATION,
      },
    });
    const row = buildContributionRow(item, "en", i18n.t.bind(i18n));

    // 35.56 N 45.43 E is Sulaimani itself; the snapshot's USGS-style
    // `placeName` ("32 km SE of Halabja, Iraq") must not be shown.
    expect(row.eventLabel).toContain("Slemani");
    expect(row.eventLabel).toContain("Kurdistan (Iraq)");
    expect(row.eventLabel).not.toContain("Halabja");
  });

  it("names a far-field registered event by its F-E region", () => {
    const item = makeQueueItem({
      tier1: {
        ...SAMPLE_TIER1,
        eventId: "us1000zzzz",
        eventRegistration: {
          ...SAMPLE_EVENT_REGISTRATION,
          lat: -4.35,
          lon: 152.27,
          placeName: "55 km ESE of Kokopo, Papua New Guinea",
        },
      },
    });
    const row = buildContributionRow(item, "en", i18n.t.bind(i18n));

    expect(row.eventLabel).toBe("New Britain region, Papua New Guinea");
  });

  it("surfaces the damage grade/typology once tier-2 has been attached", () => {
    const item = makeQueueItem({ tier2: SAMPLE_TIER2, state: "submitted" });
    const row = buildContributionRow(item, "en", i18n.t.bind(i18n));

    expect(row.damage).toEqual({
      typology: "lowrise",
      grade: 3,
      label: "Large wall cracks, some fallen plaster or masonry",
      typologyLabel: "Single-storey or low-rise building (Iraqi-typical)",
    });
    expect(row.syncStatus).toBe("submitted");
    expect(row.syncStatusText).toBe("Submitted");
  });

  it("omits the damage row for the generic 'no damage' shortcut (grade 1, no typology)", () => {
    const item = makeQueueItem({
      tier2: {
        ...SAMPLE_TIER2,
        answers: {
          ...SAMPLE_TIER2.answers,
          buildingDamageLevel: 1,
          damageTypology: null,
        },
      },
    });
    const row = buildContributionRow(item, "en", i18n.t.bind(i18n));

    expect(row.damage).toBeNull();
  });

  it("localizes the level numeral for Sorani (Eastern Arabic-Indic digits)", async () => {
    await i18n.changeLanguage("ckb");
    const row = buildContributionRow(makeQueueItem(), "ckb", i18n.t.bind(i18n));

    expect(row.levelLabel.startsWith("٤")).toBe(true);
  });

  it('says "Not counted" instead of "Submitted" for a sent report a reviewer left out (3.22)', () => {
    const t = i18n.t.bind(i18n);
    const counted = buildContributionRow(makeQueueItem({ state: "submitted" }), "en", t);
    expect(counted.notCounted).toBe(false);
    expect(counted.syncStatusText).toBe("Submitted");

    const left = buildContributionRow(
      makeQueueItem({ state: "submitted", notCounted: true }),
      "en",
      t,
    );
    expect(left.notCounted).toBe(true);
    expect(left.syncStatus).toBe("submitted");
    expect(left.syncStatusText).toBe("Not counted");
    expect(left.canWithdraw).toBe(true);

    // Only a sent report can be not counted; an item saved before the flag
    // existed reads as counted.
    expect(
      buildContributionRow(makeQueueItem({ notCounted: true }), "en", t).notCounted,
    ).toBe(false);
    expect(
      buildContributionRow(
        makeQueueItem({ state: "submitted", notCounted: false }),
        "en",
        t,
      ).syncStatusText,
    ).toBe("Submitted");
  });
});

describe("formatMonthYear (Member since)", () => {
  const OCT_2026 = new Date(2026, 9, 15).getTime();

  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("uses the app's own month table and Latin digits in English and Kurmanji", async () => {
    await i18n.changeLanguage("en");
    expect(formatMonthYear(OCT_2026, "en", i18n.t)).toBe("Oct 2026");
    await i18n.changeLanguage("kmr");
    expect(formatMonthYear(OCT_2026, "kmr", i18n.t)).toMatch(/ 2026$/);
  });

  it("localizes the year digits in Sorani and Arabic", async () => {
    await i18n.changeLanguage("ckb");
    expect(formatMonthYear(OCT_2026, "ckb", i18n.t)).toMatch(/٢٠٢٦$/);
    await i18n.changeLanguage("ar");
    expect(formatMonthYear(OCT_2026, "ar", i18n.t)).toMatch(/٢٠٢٦$/);
  });
});
