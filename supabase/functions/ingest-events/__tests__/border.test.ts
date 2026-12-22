/**
 * The second, wider request of USGS and EMSC (border.ts), with the real
 * earthquakes that were registered late in December 2026. That its rule equals
 * the database's `shake_worker_wanted` is tested in
 * `supabase/migrations/behaviour/0095-border-alerts.behaviour.mjs`.
 */
import {
  BORDER_BBOX,
  BORDER_MIN_MAGNITUDE,
  fetchWithBorder,
  isWantedForShakemap,
  selectBorderRecords,
} from "../border";
import { CHANNELS, REGION_BBOX } from "../channels";
import type { ChannelFetchResult, RawSourceRecord } from "../types";

const NOW = Date.parse("2026-12-19T21:45:00Z");

function record(
  id: string,
  lat: number,
  lon: number,
  magnitude: number,
): RawSourceRecord {
  return {
    provider: "usgs",
    providerEventId: id,
    rawPayload: {},
    originTimeMs: NOW - 9 * 60_000,
    lat,
    lon,
    depthKm: 10,
    magnitude,
    magType: "mww",
    place: null,
    authorAgency: "us",
    magnitudeAuthor: "us",
    reviewStatus: "automatic",
    providerUpdatedAtMs: NOW,
  };
}
const answer = (...records: RawSourceRecord[]): ChannelFetchResult => ({
  channel: "usgs",
  records,
  skippedCount: 0,
  emptyBody: records.length === 0,
});

const VAN = record("van", 38.91, 43.7259, 5.8);
const IRAN = record("iran", 32.0558, 48.2911, 4.5);
const HOME = record("home", 36.2, 44.0, 2.1);

describe("which border earthquakes are kept", () => {
  it.each([
    ["M5.8 near Van, 19 December", 38.91, 43.7259, 5.8, true],
    ["M5.3 near Van, 21 December", 38.866, 43.6766, 5.3, true],
    ["M4.5 by the Iraqi border, 20 December", 32.0558, 48.2911, 4.5, true],
    ["southern Iraq, any size", 30.5, 47.8, 4.0, true],
    ["M4.8 at Yerevan", 40.2, 44.5, 4.8, false],
    ["M5.2 at Yerevan", 40.2, 44.5, 5.2, true],
    ["M6.4 on the Black Sea coast", 41.3, 39.5, 6.4, false],
  ])("%s", (_name, lat, lon, magnitude, wanted) => {
    expect(isWantedForShakemap(REGION_BBOX, lat, lon, magnitude)).toBe(wanted);
  });

  it("drops what the home request covers, what is unwanted and what is too small", () => {
    const small = record("small", 38.91, 43.7, 3.9);
    const yerevan = record("yerevan", 40.2, 44.5, 4.8);
    const strongHome = record("strong-home", 36.2, 44.0, 5.5);
    expect(
      selectBorderRecords(REGION_BBOX, [VAN, IRAN, small, yerevan, strongHome]),
    ).toEqual([VAN, IRAN]);
  });
});

describe("joining the two requests", () => {
  it("adds the border earthquakes after the home ones", async () => {
    const result = await fetchWithBorder(
      REGION_BBOX,
      async () => answer(HOME),
      async () => answer(VAN),
    );
    expect(result.records).toEqual([HOME, VAN]);
    expect(result.border).toEqual({ kept: 1, error: null });
  });

  it("a failed border request never fails the run", async () => {
    const result = await fetchWithBorder(
      REGION_BBOX,
      async () => answer(HOME),
      async () => {
        throw new Error("request failed: 502");
      },
    );
    expect(result.records).toEqual([HOME]);
    expect(result.border).toEqual({ kept: 0, error: "request failed: 502" });
  });

  it("a failed home request fails the run, as before", async () => {
    await expect(
      fetchWithBorder(
        REGION_BBOX,
        async () => {
          throw new Error("home down");
        },
        async () => answer(VAN),
      ),
    ).rejects.toThrow("home down");
  });

  it("does not send the same agency record twice (moved between the two answers)", async () => {
    const result = await fetchWithBorder(
      REGION_BBOX,
      async () => answer({ ...VAN, lat: 38.49 }),
      async () => answer(VAN),
    );
    expect(result.records).toHaveLength(1);
    expect(result.border?.kept).toBe(0);
  });
});

describe("the live channels", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  const NAMES = {
    usgs: {
      mag: "minmagnitude",
      box: ["minlatitude", "maxlatitude", "minlongitude", "maxlongitude"],
    },
    emsc: { mag: "minmag", box: ["minlat", "maxlat", "minlon", "maxlon"] },
  } as const;

  it.each(["usgs", "emsc"] as const)(
    "%s asks twice: the home region unchanged, and the wide one from M4.0",
    async (id) => {
      const mock = jest
        .fn()
        .mockResolvedValue({ ok: true, status: 204, text: async () => "" });
      global.fetch = mock as unknown as typeof fetch;
      const result = await CHANNELS[id].fetch(NOW);
      const [home, wide] = mock.mock.calls.map((c) => new URL(String(c[0])).searchParams);
      expect(mock).toHaveBeenCalledTimes(2);
      const { mag, box } = NAMES[id];
      const read = (p?: URLSearchParams) => box.map((k) => Number(p?.get(k)));
      expect(read(home)).toEqual(Object.values(REGION_BBOX));
      expect(home?.has(mag)).toBe(false);
      expect(read(wide)).toEqual(Object.values(BORDER_BBOX));
      expect(Number(wide?.get(mag))).toBe(BORDER_MIN_MAGNITUDE);
      expect(result.border).toEqual({ kept: 0, error: null });
    },
  );

  it("the border request is tried once: its retry is the next run", async () => {
    const mock = jest.fn((url: string) =>
      new URL(url).searchParams.has("minmagnitude")
        ? Promise.reject(new Error("slow"))
        : Promise.resolve({ ok: true, status: 204, text: async () => "" }),
    );
    global.fetch = mock as unknown as typeof fetch;
    const result = await CHANNELS.usgs.fetch(NOW);
    expect(mock).toHaveBeenCalledTimes(2);
    expect(result.border?.error).toBe("slow");
  });

  it.each(["geofon", "isc"] as const)("%s keeps its single request", async (id) => {
    const mock = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 204, text: async () => "" });
    global.fetch = mock as unknown as typeof fetch;
    const result = await CHANNELS[id].fetch(NOW);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(result.border).toBeUndefined();
  });
});
