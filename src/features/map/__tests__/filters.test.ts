import type { Event } from "@/features/events";
import {
  computeDateBoundsMs,
  computeMagnitudeBounds,
  filterEventsByMagnitudeAndDate,
  isDateRangeNarrowed,
  isMagnitudeRangeNarrowed,
  openDateSelection,
  openMagnitudeSelection,
  resolveDateSelection,
  resolveMagnitudeSelection,
} from "../filters";

const NOW = Date.UTC(2026, 7, 17, 12, 0, 0);

function makeEvent(
  id: string,
  overrides: { mag?: number; originTime?: number } = {},
): Event {
  return {
    id,
    bumelerzeId: null,
    originTime: overrides.originTime ?? NOW,
    lat: 35.56,
    lon: 45.43,
    depthKm: 10,
    magnitude: { value: overrides.mag ?? 4.0, type: "mb" },
    placeName: "test place",
    provenance: {
      provider: "usgs",
      providerId: id,
      fetchedAt: NOW,
      providerUpdatedAt: NOW,
    },
    sig: 400,
    isRegional: true,
    url: `https://example.test/${id}`,
  };
}

describe("computeMagnitudeBounds", () => {
  it("returns a fixed fallback span for an empty event set", () => {
    expect(computeMagnitudeBounds([])).toEqual({ min: 0, max: 7 });
  });

  it("rounds outward to the nearest half-magnitude step, never clipping a real event", () => {
    const events = [makeEvent("a", { mag: 3.14 }), makeEvent("b", { mag: 5.81 })];
    expect(computeMagnitudeBounds(events)).toEqual({ min: 3, max: 6 });
  });

  it("keeps a non-zero span even when every event rounds to the same step", () => {
    const events = [makeEvent("a", { mag: 4.0 }), makeEvent("b", { mag: 4.1 })];
    const bounds = computeMagnitudeBounds(events);
    expect(bounds.max).toBeGreaterThan(bounds.min);
  });

  it("adapts to the World scope's higher natural floor (M4.5+ feed) rather than a fixed constant", () => {
    const worldEvents = [makeEvent("a", { mag: 4.6 }), makeEvent("b", { mag: 6.9 })];
    expect(computeMagnitudeBounds(worldEvents)).toEqual({ min: 4.5, max: 7 });
  });
});

describe("computeDateBoundsMs", () => {
  it("falls back to a one-day window ending now for an empty event set", () => {
    expect(computeDateBoundsMs([], NOW)).toEqual({
      startMs: NOW - 24 * 60 * 60 * 1000,
      endMs: NOW,
    });
  });

  it("spans from the oldest event's origin time to now, not the newest event's time", () => {
    const oldest = NOW - 10 * 24 * 60 * 60 * 1000;
    const events = [
      makeEvent("a", { originTime: oldest }),
      makeEvent("b", { originTime: NOW - 60_000 }),
    ];
    expect(computeDateBoundsMs(events, NOW)).toEqual({ startMs: oldest, endMs: NOW });
  });
});

describe("filterEventsByMagnitudeAndDate", () => {
  const events = [
    makeEvent("low", { mag: 2.9, originTime: NOW - 1000 }),
    makeEvent("atMin", { mag: 3.0, originTime: NOW - 1000 }),
    makeEvent("mid", { mag: 4.5, originTime: NOW - 1000 }),
    makeEvent("atMax", { mag: 6.0, originTime: NOW - 1000 }),
    makeEvent("high", { mag: 6.1, originTime: NOW - 1000 }),
    makeEvent("tooOld", { mag: 4.5, originTime: NOW - 100_000 }),
    makeEvent("atStart", { mag: 4.5, originTime: NOW - 50_000 }),
    makeEvent("atEnd", { mag: 4.5, originTime: NOW }),
    makeEvent("future", { mag: 4.5, originTime: NOW + 1000 }),
  ];
  const magnitudeRange = { min: 3.0, max: 6.0 };
  const dateRange = { startMs: NOW - 50_000, endMs: NOW };

  it("includes events exactly on either magnitude boundary (inclusive both ends)", () => {
    const ids = filterEventsByMagnitudeAndDate(events, magnitudeRange, dateRange).map(
      (e) => e.id,
    );
    expect(ids).toContain("atMin");
    expect(ids).toContain("atMax");
    expect(ids).not.toContain("low");
    expect(ids).not.toContain("high");
  });

  it("includes events exactly on either date boundary (inclusive both ends)", () => {
    const ids = filterEventsByMagnitudeAndDate(events, magnitudeRange, dateRange).map(
      (e) => e.id,
    );
    expect(ids).toContain("atStart");
    expect(ids).toContain("atEnd");
    expect(ids).not.toContain("tooOld");
    expect(ids).not.toContain("future");
  });

  it("returns every event unfiltered when the range equals the full bounds", () => {
    const bounds = computeMagnitudeBounds(events);
    const dates = computeDateBoundsMs(events, NOW + 1000);
    const result = filterEventsByMagnitudeAndDate(events, bounds, dates);
    expect(result).toHaveLength(events.length);
  });
});

describe("isMagnitudeRangeNarrowed / isDateRangeNarrowed", () => {
  it("is false when the range exactly equals the bounds", () => {
    expect(isMagnitudeRangeNarrowed({ min: 3, max: 7 }, { min: 3, max: 7 })).toBe(false);
    expect(
      isDateRangeNarrowed({ startMs: 0, endMs: 100 }, { startMs: 0, endMs: 100 }),
    ).toBe(false);
  });

  it("is true when either end is narrower than the bounds", () => {
    expect(isMagnitudeRangeNarrowed({ min: 3.5, max: 7 }, { min: 3, max: 7 })).toBe(true);
    expect(isMagnitudeRangeNarrowed({ min: 3, max: 6 }, { min: 3, max: 7 })).toBe(true);
    expect(
      isDateRangeNarrowed({ startMs: 10, endMs: 100 }, { startMs: 0, endMs: 100 }),
    ).toBe(true);
    expect(
      isDateRangeNarrowed({ startMs: 0, endMs: 90 }, { startMs: 0, endMs: 100 }),
    ).toBe(true);
  });
});

describe("open-ended filter selections (an untouched end keeps following the feed)", () => {
  const HOUR = 60 * 60 * 1000;

  it("a raised minimum still shows a bigger earthquake that arrives later", () => {
    const before = { min: 2, max: 5 };
    const selection = openMagnitudeSelection({ min: 4, max: 5 }, before);
    expect(selection).toEqual({ min: 4, max: null });
    // The feed then brings an M6.2: the bounds grow, the untouched end follows.
    expect(resolveMagnitudeSelection(selection, { min: 2, max: 6.5 })).toEqual({
      min: 4,
      max: 6.5,
    });
  });

  it("a lowered maximum stays where the reader put it", () => {
    const selection = openMagnitudeSelection({ min: 2, max: 4 }, { min: 2, max: 5 });
    expect(selection).toEqual({ min: null, max: 4 });
    expect(resolveMagnitudeSelection(selection, { min: 1.5, max: 6.5 })).toEqual({
      min: 1.5,
      max: 4,
    });
  });

  it("dragging an end back to its bound opens it again, also with float dust", () => {
    expect(
      openMagnitudeSelection({ min: 2.0000000001, max: 4.9999999 }, { min: 2, max: 5 }),
    ).toEqual({ min: null, max: null });
    // One 0.1 step away is a real choice.
    expect(openMagnitudeSelection({ min: 2.1, max: 4.9 }, { min: 2, max: 5 })).toEqual({
      min: 2.1,
      max: 4.9,
    });
  });

  it("never hands out an upside-down range when the feed shrinks below the choice", () => {
    expect(
      resolveMagnitudeSelection({ min: 5, max: null }, { min: 2, max: 4.5 }),
    ).toEqual({ min: 5, max: 5 });
    expect(
      resolveMagnitudeSelection({ min: null, max: 2 }, { min: 3, max: 4.5 }),
    ).toEqual({ min: 2, max: 2 });
  });

  it("no selection means the full bounds", () => {
    expect(resolveMagnitudeSelection(null, { min: 2, max: 5 })).toEqual({
      min: 2,
      max: 5,
    });
    expect(resolveDateSelection(null, { startMs: 1, endMs: 9 })).toEqual({
      startMs: 1,
      endMs: 9,
    });
  });

  it("a chosen start date still shows an earthquake that happens later", () => {
    const bounds = { startMs: NOW - 100 * HOUR, endMs: NOW };
    const selection = openDateSelection({ startMs: NOW - 24 * HOUR, endMs: NOW }, bounds);
    expect(selection).toEqual({ startMs: NOW - 24 * HOUR, endMs: null });
    const later = resolveDateSelection(selection, { ...bounds, endMs: NOW + HOUR });
    expect(
      filterEventsByMagnitudeAndDate(
        [makeEvent("new", { originTime: NOW + HOUR / 2 })],
        { min: 0, max: 7 },
        later,
      ),
    ).toHaveLength(1);
  });

  it("the end handle counts as 'now' at its last one-hour step", () => {
    // The slider moves in whole hours from the start, so its last position is
    // up to an hour short of now and can never equal it.
    const bounds = { startMs: NOW - 10.6 * HOUR, endMs: NOW };
    expect(
      openDateSelection(
        { startMs: bounds.startMs, endMs: bounds.startMs + 10 * HOUR },
        bounds,
      ),
    ).toEqual({ startMs: null, endMs: null });
    expect(
      openDateSelection(
        { startMs: bounds.startMs, endMs: bounds.startMs + 9 * HOUR },
        bounds,
      ).endMs,
    ).toBe(bounds.startMs + 9 * HOUR);
  });
});
