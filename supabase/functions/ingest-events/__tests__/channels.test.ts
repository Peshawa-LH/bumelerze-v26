/**
 * The ISC window starts at max(ISC_START, now - 450 days) and never in the
 * future (owner decision 2026-11-20: ISC from now on only, no backfill);
 * the live channels keep their 72-hour window.
 */
import { CHANNELS, ISC_START_MS, iscWindowStartMs } from "../channels";

const DAY = 24 * 60 * 60 * 1000;

describe("ISC window", () => {
  it("starts on 2026-11-21 00:00 UTC", () => {
    expect(ISC_START_MS).toBe(Date.parse("2026-11-21T00:00:00Z"));
  });

  it.each([
    ["the first daily run", "2026-11-21T03:17:00Z"],
    ["a month later", "2026-12-21T03:17:00Z"],
    ["a year later", "2027-11-21T03:17:00Z"],
    ["the last day before 450 days have passed", "2028-02-13T23:59:59Z"],
  ])("asks from ISC_START on %s (no backfill)", (_label, now) => {
    expect(iscWindowStartMs(Date.parse(now))).toBe(ISC_START_MS);
  });

  it("once ISC_START is more than 450 days behind, keeps the rolling 450-day window", () => {
    const now = ISC_START_MS + 500 * DAY;
    expect(iscWindowStartMs(now)).toBe(now - 450 * DAY);
    expect(iscWindowStartMs(now)).toBeGreaterThan(ISC_START_MS);
  });

  it("never starts in the future (a run before ISC_START asks from now)", () => {
    const now = Date.parse("2026-11-20T21:00:00Z");
    expect(iscWindowStartMs(now)).toBe(now);
  });
});

describe("the channels' requests", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  function capture() {
    const fetchMock = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 204, text: async () => "" });
    global.fetch = fetchMock as unknown as typeof fetch;
    return () => new URL(String(fetchMock.mock.calls[0]?.[0]));
  }

  it("ISC sends starttime=2026-11-21T00:00:00 on the first run, and 204 is zero events", async () => {
    const url = capture();
    const result = await CHANNELS.isc.fetch(Date.parse("2026-11-21T03:17:00Z"));
    expect(url().searchParams.get("starttime")).toBe("2026-11-21T00:00:00");
    expect(result).toEqual({
      channel: "isc",
      records: [],
      skippedCount: 0,
      emptyBody: true,
    });
  });

  it("ISC still sends ISC_START a year later", async () => {
    const url = capture();
    await CHANNELS.isc.fetch(Date.parse("2027-11-30T03:17:00Z"));
    expect(url().searchParams.get("starttime")).toBe("2026-11-21T00:00:00");
  });

  it("GEOFON keeps its 72-hour window (only ISC changed)", async () => {
    const url = capture();
    const now = Date.parse("2026-11-21T03:17:00Z");
    await CHANNELS.geofon.fetch(now);
    expect(Date.parse(url().searchParams.get("starttime") ?? "")).toBe(now - 3 * DAY);
  });
});

/**
 * USGS adds or corrects some earthquakes weeks later (M4.4 of 2 December:
 * listed 21 days after). Once a day the USGS run also asks for the last 60
 * days, so they reach us too.
 */
describe("late USGS records", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });
  const DAILY = Date.parse("2026-12-27T03:40:12Z");

  function feature(id: string, lat: number, lon: number, mag: number) {
    return {
      type: "Feature",
      id,
      properties: {
        mag,
        place: null,
        time: DAILY - 25 * DAY,
        updated: DAILY,
        magType: "mb",
        net: "us",
        status: "reviewed",
      },
      geometry: { type: "Point", coordinates: [lon, lat, 10] },
    };
  }
  function answer(late: () => unknown) {
    const urls: URL[] = [];
    global.fetch = jest.fn(async (input: unknown) => {
      const url = new URL(String(input));
      urls.push(url);
      const start = Date.parse(url.searchParams.get("starttime") ?? "");
      const body =
        start < DAILY - 30 * DAY
          ? late()
          : { type: "FeatureCollection", features: [feature("us-new", 36.2, 44, 4.1)] };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    }) as unknown as typeof fetch;
    return urls;
  }
  const lateList = () => ({
    type: "FeatureCollection",
    features: [
      feature("us6000uf1b", 33.3753, 46.6928, 4.4),
      feature("us-new", 36.2, 44, 4.1),
      feature("us-near-van", 38.7936, 44.7738, 4.4),
      feature("us-far", 40.5772, 48.8419, 4.2),
    ],
  });

  it("are asked for once a day, home region and border together", async () => {
    const urls = answer(lateList);
    const result = await CHANNELS.usgs.fetch(DAILY);
    expect(urls).toHaveLength(3);
    const late = urls.find(
      (u) => Date.parse(u.searchParams.get("starttime") ?? "") === DAILY - 60 * DAY,
    );
    expect(late?.searchParams.get("minlatitude")).toBe("29");
    expect(result.records.map((r) => r.providerEventId)).toEqual([
      "us-new",
      "us6000uf1b",
      "us-near-van",
    ]);
    expect(result.late).toEqual({ kept: 2, error: null });
  });

  it.each(["2026-12-27T03:39:59Z", "2026-12-27T03:41:00Z", "2026-12-27T15:40:00Z"])(
    "not at %s",
    async (at) => {
      const urls = answer(lateList);
      const result = await CHANNELS.usgs.fetch(Date.parse(at));
      expect(urls).toHaveLength(2);
      expect(result.late).toBeUndefined();
    },
  );

  it("never fail the run", async () => {
    answer(() => {
      throw new Error("slow");
    });
    const result = await CHANNELS.usgs.fetch(DAILY);
    expect(result.records.map((r) => r.providerEventId)).toEqual(["us-new"]);
    expect(result.late).toEqual({ kept: 0, error: expect.stringContaining("slow") });
  });
});
