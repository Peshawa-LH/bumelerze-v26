import {
  NOTABLE_TAIL_MIN_MAGNITUDE,
  NOTABLE_TAIL_WINDOW_DAYS,
  REGION_FEED_WINDOW_DAYS,
} from "../config";
import {
  fetchUsgsEventById,
  fetchUsgsNotableTailEvents,
  fetchUsgsRegionEvents,
} from "../usgs";

/**
 * Regression coverage for the event-deeplink-hang bug
 * (the debug log): `fdsnws/event/1/query?eventid=...` returns a bare
 * GeoJSON `Feature` (`type: "Feature"`), never a `FeatureCollection` — an
 * earlier version of `fetchUsgsEventById` parsed it with
 * `usgsFeatureCollectionSchema`/`parseFeatureCollection`, whose `.parse()`
 * call threw on every real response outside any try/catch, turning every
 * cold-start deep link to a real event into React Query retries that
 * always ended in a false "not found".
 */
describe("fetchUsgsEventById", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  function mockFetchOnce(payload: unknown, ok = true, status = 200) {
    global.fetch = jest.fn().mockResolvedValue({
      ok,
      status,
      json: () => Promise.resolve(payload),
    }) as unknown as typeof fetch;
  }

  const REAL_SINGLE_FEATURE_PAYLOAD = {
    type: "Feature",
    id: "us2000bmcg",
    properties: {
      mag: 7.3,
      place: "30km S of Halabja, Iraq",
      time: 1510510687000,
      updated: 1722471960000,
      url: "https://earthquake.usgs.gov/earthquakes/eventpage/us2000bmcg",
      alert: null,
      sig: 1435,
      ids: ",us2000bmcg,",
      magType: "mww",
      type: "earthquake",
    },
    geometry: {
      type: "Point",
      coordinates: [45.959, 34.911, 19],
    },
  };

  it("parses a real single-Feature fdsnws eventid response (not a FeatureCollection) and returns the event", async () => {
    mockFetchOnce(REAL_SINGLE_FEATURE_PAYLOAD);

    const event = await fetchUsgsEventById("us2000bmcg");

    expect(event).not.toBeNull();
    expect(event?.id).toBe("us2000bmcg");
    expect(event?.magnitude.value).toBe(7.3);
    expect(event?.lat).toBe(34.911);
    expect(event?.lon).toBe(45.959);
  });

  it("returns null (not a throw) when USGS has no such event (empty/malformed payload)", async () => {
    mockFetchOnce({ type: "FeatureCollection", features: [] });

    await expect(fetchUsgsEventById("does-not-exist")).resolves.toBeNull();
  });

  it.each([400, 404, 409, 410])(
    "HTTP %i: USGS does not have it, so null",
    async (status) => {
      mockFetchOnce(null, false, status);

      await expect(fetchUsgsEventById("gfz2026xtre")).resolves.toBeNull();
    },
  );

  it("HTTP 204: null", async () => {
    mockFetchOnce(null, true, 204);

    await expect(fetchUsgsEventById("us2000bmcg")).resolves.toBeNull();
  });

  it.each([429, 500, 503])(
    "HTTP %i is no answer about the id: it throws",
    async (status) => {
      mockFetchOnce(null, false, status);

      await expect(fetchUsgsEventById("us2000bmcg")).rejects.toThrow(String(status));
    },
  );

  it("a lost connection throws", async () => {
    global.fetch = jest.fn().mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(fetchUsgsEventById("us2000bmcg")).rejects.toThrow("Failed to fetch");
  });

  it("returns null (not a throw) for a structurally unrecognizable payload", async () => {
    mockFetchOnce({ unexpected: "shape" });

    await expect(fetchUsgsEventById("us2000bmcg")).resolves.toBeNull();
  });
});

describe("region query window/floor (the August 2026 update plan §1.1 adaptive Home-feed policy)", () => {
  const originalFetch = global.fetch;
  let capturedUrl: string | undefined;

  beforeEach(() => {
    capturedUrl = undefined;
    global.fetch = jest.fn((url: string) => {
      capturedUrl = url;
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({ type: "FeatureCollection", features: [], metadata: {} }),
      });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("fetchUsgsRegionEvents queries REGION_FEED_WINDOW_DAYS back with no minmagnitude floor", async () => {
    await fetchUsgsRegionEvents();

    expect(capturedUrl).toBeDefined();
    const url = new URL(capturedUrl as string);
    expect(url.searchParams.has("minmagnitude")).toBe(false);

    const startTime = new Date(url.searchParams.get("starttime") as string).getTime();
    const expectedStartTime = Date.now() - REGION_FEED_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    // Within a few seconds of the expected start time (both computed via
    // Date.now(), a hair apart in wall-clock time).
    expect(Math.abs(startTime - expectedStartTime)).toBeLessThan(5_000);
  });

  it("fetchUsgsNotableTailEvents queries NOTABLE_TAIL_WINDOW_DAYS back with the NOTABLE_TAIL_MIN_MAGNITUDE floor, server-side", async () => {
    await fetchUsgsNotableTailEvents();

    expect(capturedUrl).toBeDefined();
    const url = new URL(capturedUrl as string);
    expect(url.searchParams.get("minmagnitude")).toBe(String(NOTABLE_TAIL_MIN_MAGNITUDE));

    const startTime = new Date(url.searchParams.get("starttime") as string).getTime();
    const expectedStartTime = Date.now() - NOTABLE_TAIL_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    expect(Math.abs(startTime - expectedStartTime)).toBeLessThan(5_000);
  });
});
