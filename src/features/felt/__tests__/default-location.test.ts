import { DEFAULT_PLACE_ID } from "@/features/geo";

import {
  setReportPlace,
  useFeltQueueStore,
  type FeltTransport,
  type QueueItem,
} from "../queue";
import { SupabaseTransport, buildFeltReportInsert } from "../supabase-transport";
import type { Tier1Report } from "../types";
import { placeQualityWithoutFix, type PlaceWithoutFix } from "../use-felt-location";

/**
 * A felt report sent without any location (migration 0093, first-visitor
 * walk F-1): "default" when only the silent fallback town stands behind it,
 * kept off the felt map until the person names the town on "Thank you".
 */

const mockRpc = jest.fn();
jest.mock("@/lib/supabase", () => ({
  getSupabaseClient: () => ({ rpc: (...args: unknown[]) => mockRpc(...args) }),
  signInAnonymously: jest.fn(() => Promise.resolve()),
  isSupabaseConfigured: () => false,
}));

const UNTOUCHED: PlaceWithoutFix = {
  placeChosen: false,
  placeId: DEFAULT_PLACE_ID,
  referencePlaceId: DEFAULT_PLACE_ID,
  referenceSource: "auto",
  referenceCheckedAt: null,
  referenceOutOfRange: false,
};

describe("which quality a report without a fix gets", () => {
  it("is default when nothing but the fallback town stands behind the place", () => {
    expect(placeQualityWithoutFix(UNTOUCHED)).toBe("default");
    expect(placeQualityWithoutFix({ ...UNTOUCHED, referencePlaceId: null })).toBe(
      "default",
    );
  });

  it("is default when a fix found the phone outside every town", () => {
    expect(
      placeQualityWithoutFix({
        ...UNTOUCHED,
        referenceCheckedAt: 1,
        referenceOutOfRange: true,
      }),
    ).toBe("default");
  });

  it("is manual when the person chose a place here, even Hawler itself", () => {
    expect(placeQualityWithoutFix({ ...UNTOUCHED, placeChosen: true })).toBe("manual");
  });

  it("is manual when the person set their place in settings", () => {
    expect(placeQualityWithoutFix({ ...UNTOUCHED, referenceSource: "manual" })).toBe(
      "manual",
    );
  });

  it("is manual when an earlier fix put the phone near a town (Hawler or another)", () => {
    expect(placeQualityWithoutFix({ ...UNTOUCHED, referenceCheckedAt: 1 })).toBe(
      "manual",
    );
    expect(
      placeQualityWithoutFix({
        ...UNTOUCHED,
        placeId: "duhok",
        referencePlaceId: "duhok",
        referenceCheckedAt: 1,
      }),
    ).toBe("manual");
  });
});

const TIER1: Tier1Report = {
  reportId: "r1",
  deviceId: "device-abcdef1234567890",
  eventId: "usgs:us1",
  eventRegistration: null,
  cartoonLevel: 4,
  location: { quality: "default", lat: 36.19, lon: 44.01, placeId: DEFAULT_PLACE_ID },
  feltAt: 1_700_000_000_000,
  createdAt: 1_700_000_000_000,
  submittedAt: null,
};

const DUHOK = { id: "duhok", lat: 36.8667, lon: 42.9885 };

function item(
  overrides: Partial<QueueItem> = {},
  tier1: Partial<Tier1Report> = {},
): QueueItem {
  return {
    tier1: { ...TIER1, ...tier1 },
    tier2: null,
    state: "submitted",
    attempts: 0,
    lastAttemptAt: 1_700_000_000_500,
    nextRetryAt: null,
    photoState: null,
    ...overrides,
  };
}

function transport(overrides: Partial<FeltTransport> = {}): jest.Mocked<FeltTransport> {
  return {
    submitTier1: jest.fn(),
    submitTier2: jest.fn(),
    setReportPlace: jest.fn(async () => "moved" as const),
    ...overrides,
  } as jest.Mocked<FeltTransport>;
}

function stored(): QueueItem | undefined {
  return useFeltQueueStore
    .getState()
    .items.find((entry) => entry.tier1.reportId === "r1");
}

describe("naming the town after sending", () => {
  beforeEach(() => {
    useFeltQueueStore.setState({ items: [], hasHydrated: true });
  });

  it("moves a sent report on the server, then the phone's copy follows", async () => {
    useFeltQueueStore.setState({ items: [item()] });
    const t = transport();
    expect(await setReportPlace("r1", DUHOK, t)).toBe("moved");
    expect(t.setReportPlace).toHaveBeenCalledWith("r1", 36.8667, 42.9885);
    expect(stored()?.tier1.location).toEqual({
      quality: "manual",
      lat: 36.8667,
      lon: 42.9885,
      placeId: "duhok",
    });
  });

  it("changes nothing when the server cannot be asked (the person can try again)", async () => {
    useFeltQueueStore.setState({ items: [item()] });
    const t = transport({ setReportPlace: jest.fn(async () => "failed" as const) });
    expect(await setReportPlace("r1", DUHOK, t)).toBe("failed");
    expect(stored()?.tier1.location.quality).toBe("default");
  });

  it("says so when the server will not move it, and changes nothing", async () => {
    useFeltQueueStore.setState({ items: [item()] });
    const t = transport({ setReportPlace: jest.fn(async () => "not_open" as const) });
    expect(await setReportPlace("r1", DUHOK, t)).toBe("not_open");
    expect(stored()?.tier1.location.quality).toBe("default");
  });

  it("a report still on the phone leaves as manual with the new place, without a server call", async () => {
    useFeltQueueStore.setState({
      items: [item({ state: "queued", lastAttemptAt: null })],
    });
    const t = transport();
    expect(await setReportPlace("r1", DUHOK, t)).toBe("moved");
    expect(t.setReportPlace).not.toHaveBeenCalled();
    expect(stored()?.tier1.location.quality).toBe("manual");
    const row = buildFeltReportInsert(stored()!.tier1, null, "u1");
    expect(row).toMatchObject({ location_quality: "manual", lat: 36.867, lon: 42.989 });
  });

  it("does not move a report with a real place, or a withdrawn one", async () => {
    useFeltQueueStore.setState({
      items: [item({}, { location: { quality: "gps", lat: 35.5, lon: 45.4 } })],
    });
    const t = transport();
    expect(await setReportPlace("r1", DUHOK, t)).toBe("not_open");
    useFeltQueueStore.setState({ items: [item({ withdrawnAt: 5 })] });
    expect(await setReportPlace("r1", DUHOK, t)).toBe("not_open");
    expect(t.setReportPlace).not.toHaveBeenCalled();
  });

  it("fails (and changes nothing) with a server that cannot move reports", async () => {
    useFeltQueueStore.setState({ items: [item()] });
    const { setReportPlace: _unused, ...t } = transport();
    expect(await setReportPlace("r1", DUHOK, t)).toBe("failed");
    expect(stored()?.tier1.location.quality).toBe("default");
  });
});

describe("the server calls", () => {
  beforeEach(() => mockRpc.mockReset());

  it("sends a default report as default", () => {
    expect(buildFeltReportInsert(TIER1, null, "u1").location_quality).toBe("default");
  });

  it("names the town with the report id and a point rounded like a report", async () => {
    mockRpc.mockResolvedValue({ data: { location_quality: "manual" }, error: null });
    expect(await SupabaseTransport.setReportPlace?.("r1", 36.8667, 42.9885)).toBe(
      "moved",
    );
    expect(mockRpc).toHaveBeenCalledWith("set_felt_report_place", {
      p_report_id: "r1",
      p_lat: 36.867,
      p_lon: 42.989,
    });
  });

  it("reads every refusal as not open, and anything else as failed", async () => {
    for (const message of ["not_default", "not_open", "too_late"]) {
      mockRpc.mockResolvedValueOnce({
        data: null,
        error: { code: "22023", message: `set_felt_report_place: ${message}` },
      });
      expect(await SupabaseTransport.setReportPlace?.("r1", 1, 1)).toBe("not_open");
    }
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0002", message: "set_felt_report_place: not_found" },
    });
    expect(await SupabaseTransport.setReportPlace?.("r1", 1, 1)).toBe("not_open");
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "PGRST202", message: "no function" },
    });
    expect(await SupabaseTransport.setReportPlace?.("r1", 1, 1)).toBe("failed");
    mockRpc.mockRejectedValueOnce(new Error("Failed to fetch"));
    expect(await SupabaseTransport.setReportPlace?.("r1", 1, 1)).toBe("failed");
  });
});
