import { __resetReserveForTests, fetchReserveList, parseReserveList } from "../reserve";

const NOW = 1_797_900_000_000;
const HOUR = 3_600_000;
const row = (id: string, ago = HOUR) => [
  id,
  NOW - ago,
  36.2,
  44.0,
  10,
  3.4,
  "ml",
  "ERBIL",
  NOW - ago + 60_000,
];
const file = (parts: object) => ({ v: 1, builtAt: NOW, parts });

describe("parseReserveList", () => {
  it("makes the same kind of event the agency's own answer makes", () => {
    const list = parseReserveList(
      file({ emsc: { checkedAt: NOW - 60_000, rows: [row("20261223_0000017")] } }),
      NOW,
    );
    expect(list.usgs).toBeUndefined();
    expect(list.emsc?.events).toEqual([
      {
        id: "20261223_0000017",
        bumelerzeId: null,
        originTime: NOW - HOUR,
        lat: 36.2,
        lon: 44.0,
        depthKm: 10,
        magnitude: { value: 3.4, type: "ml" },
        placeName: "ERBIL",
        provenance: {
          provider: "emsc",
          providerId: "20261223_0000017",
          fetchedAt: NOW - 60_000,
          providerUpdatedAt: NOW - HOUR + 60_000,
        },
        sig: 340,
        isRegional: true,
        url: "https://www.seismicportal.eu/eventdetails.html?unid=20261223_0000017",
      },
    ]);
  });

  it("leaves out bad rows, too old earthquakes, and parts never or long ago checked", () => {
    const list = parseReserveList(
      file({
        emsc: {
          checkedAt: NOW,
          rows: [["x"], null, row("old", 181 * 24 * HOUR), row("ok")],
        },
        usgs: { checkedAt: null, rows: [row("never")] },
        geofon: { checkedAt: NOW - 8 * 24 * HOUR, rows: [row("stale")] },
      }),
      NOW,
    );
    expect(Object.keys(list)).toEqual(["emsc"]);
    expect(list.emsc?.events.map((event) => event.id)).toEqual(["ok"]);
  });

  it("refuses a file of another version", () => {
    expect(() => parseReserveList({ v: 2, parts: {} }, NOW)).toThrow();
  });
});

describe("fetchReserveList", () => {
  const originalFetch = global.fetch;
  const originalUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const fetchMock = jest.fn();
  let clock: jest.SpyInstance<number, []>;

  beforeEach(() => {
    __resetReserveForTests();
    process.env.EXPO_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    clock = jest.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    global.fetch = originalFetch;
    if (originalUrl === undefined) {
      delete process.env.EXPO_PUBLIC_SUPABASE_URL;
    } else {
      process.env.EXPO_PUBLIC_SUPABASE_URL = originalUrl;
    }
    clock.mockRestore();
  });
  const answer = () => ({
    ok: true,
    json: async () => file({ usgs: { checkedAt: NOW, rows: [row("us1")] } }),
  });

  it("reads the public file once, then keeps it for five minutes", async () => {
    fetchMock.mockImplementation(async () => answer());
    const [first] = await Promise.all([fetchReserveList(), fetchReserveList()]);
    expect(first?.usgs?.events[0]?.id).toBe("us1");
    clock.mockReturnValue(NOW + 4 * 60_000);
    await fetchReserveList();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://example.supabase.co/storage/v1/object/public/public-lists/region.json",
    );
    clock.mockReturnValue(NOW + 6 * 60_000);
    await fetchReserveList();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("answers null, never throws, when the file cannot be had, and asks again next time", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await expect(fetchReserveList()).resolves.toBeNull();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404 });
    await expect(fetchReserveList()).resolves.toBeNull();
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => "nonsense" });
    await expect(fetchReserveList()).resolves.toBeNull();
    fetchMock.mockImplementation(async () => answer());
    await expect(fetchReserveList()).resolves.not.toBeNull();
  });
});
