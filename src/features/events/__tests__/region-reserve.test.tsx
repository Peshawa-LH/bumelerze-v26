import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";
import React from "react";

import type { Event, EventProvider } from "../types";

jest.mock("../config", () => ({
  ...jest.requireActual("../config"),
  REGION_FIRST_LOAD_GRACE_MS: 50,
}));
jest.mock("../usgs", () => ({
  ...jest.requireActual("../usgs"),
  fetchUsgsRegionEvents: jest.fn(),
}));
jest.mock("../emsc", () => ({
  ...jest.requireActual("../emsc"),
  fetchEmscRegionEvents: jest.fn(),
}));
jest.mock("../geofon", () => ({
  ...jest.requireActual("../geofon"),
  fetchGeofonRegionEvents: jest.fn(),
}));
jest.mock("@expo/vector-icons/Ionicons", () => "Ionicons");
jest.mock("../reserve", () => ({ fetchReserveList: jest.fn() }));

/* eslint-disable import/first -- imported after the mocks above */
import { OfflineBanner } from "../components/OfflineBanner";
import { fetchEmscRegionEvents } from "../emsc";
import { fetchGeofonRegionEvents } from "../geofon";
import { fetchRegionEventsMerged, useRegionEvents } from "../queries";
import { fetchReserveList } from "../reserve";
import { fetchUsgsRegionEvents } from "../usgs";
/* eslint-enable import/first */

const mockUsgs = fetchUsgsRegionEvents as jest.Mock;
const mockEmsc = fetchEmscRegionEvents as jest.Mock;
const mockGeofon = fetchGeofonRegionEvents as jest.Mock;
const mockReserve = fetchReserveList as jest.Mock;
const MINUTE = 60_000;

let nextHour = 0;
function quake(provider: EventProvider, id: string): Event {
  nextHour += 1;
  return {
    id,
    bumelerzeId: null,
    originTime: 1_797_000_000_000 + nextHour * 3_600_000,
    lat: 35.3,
    lon: 45.9,
    depthKm: 10,
    magnitude: { value: 4.2, type: "mb" },
    placeName: "Test place",
    provenance: { provider, providerId: id, fetchedAt: 1, providerUpdatedAt: 1 },
    sig: 420,
    isRegional: true,
    url: "",
  };
}
const ok = (...events: Event[]) => ({ events, skippedCount: 0, fetchedAt: Date.now() });
const part = (checkedAt: number, ...events: Event[]) => ({ events, checkedAt });
const hang = (signal?: AbortSignal) =>
  new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new Error("AbortError")));
  });
const ids = (events: Event[]) => events.map((event) => event.id).sort();
const refused = new Error("USGS request failed: 429");

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  mockReserve.mockResolvedValue(null);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe("fetchRegionEventsMerged with the reserve copy", () => {
  it("never asks for it while every agency answers", async () => {
    mockUsgs.mockResolvedValue(ok(quake("usgs", "u")));
    mockEmsc.mockResolvedValue(ok());
    mockGeofon.mockResolvedValue(ok());
    const result = await fetchRegionEventsMerged();
    expect(ids(result.events)).toEqual(["u"]);
    expect(mockReserve).not.toHaveBeenCalled();
    expect(result.reserveAsOf).toBeUndefined();
  });

  it("fills only the part of the agency that failed", async () => {
    mockUsgs.mockResolvedValue(ok(quake("usgs", "u-live")));
    mockEmsc.mockRejectedValue(refused);
    mockGeofon.mockResolvedValue(ok());
    mockReserve.mockResolvedValue({
      usgs: part(1, quake("usgs", "u-copy")),
      emsc: part(1, quake("emsc", "e-copy")),
      geofon: part(1, quake("geofon", "g-copy")),
    });
    const result = await fetchRegionEventsMerged();
    expect(ids(result.events)).toEqual(["e-copy", "u-live"]);
    expect(result.reserveAsOf).toBeUndefined();
    expect(result.partial).toBeUndefined();
  });

  it("shows the copy, with its time, when no agency answers", async () => {
    for (const mock of [mockUsgs, mockEmsc, mockGeofon]) {
      mock.mockRejectedValue(refused);
    }
    mockReserve.mockResolvedValue({
      usgs: part(1_000, quake("usgs", "u")),
      emsc: part(2_000, quake("emsc", "e")),
    });
    const result = await fetchRegionEventsMerged();
    expect(ids(result.events)).toEqual(["e", "u"]);
    expect(result.reserveAsOf).toBe(2_000);
  });

  it("still fails when neither an agency nor the copy can be had", async () => {
    for (const mock of [mockUsgs, mockEmsc, mockGeofon]) {
      mock.mockRejectedValue(refused);
    }
    await expect(fetchRegionEventsMerged()).rejects.toBe(refused);
  });

  it("first load: shows the copy when the agencies hang, and asks again", async () => {
    for (const mock of [mockUsgs, mockEmsc, mockGeofon]) {
      mock.mockImplementation(hang);
    }
    mockReserve.mockResolvedValue({ emsc: part(1_000, quake("emsc", "e")) });
    const started = Date.now();
    const result = await fetchRegionEventsMerged({ firstAnswerGraceMs: 50 });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(ids(result.events)).toEqual(["e"]);
    expect(result.partial).toBe(true);
  });

  it("first load: a slow copy never holds back an answered list past the grace", async () => {
    mockUsgs.mockResolvedValue(ok(quake("usgs", "u")));
    mockEmsc.mockRejectedValue(refused);
    mockGeofon.mockResolvedValue(ok());
    mockReserve.mockReturnValue(new Promise(() => {}));
    const result = await fetchRegionEventsMerged({ firstAnswerGraceMs: 50 });
    expect(ids(result.events)).toEqual(["u"]);
    expect(result.partial).toBe(true);
  });

  it.each([[null], [{}]])(
    "first load: without a copy (%p) the agencies keep their full time",
    async (copy) => {
      mockReserve.mockResolvedValue(copy);
      mockUsgs.mockImplementation((signal?: AbortSignal) =>
        Promise.race([
          hang(signal),
          new Promise((resolve) =>
            setTimeout(() => resolve(ok(quake("usgs", "u"))), 200),
          ),
        ]),
      );
      mockEmsc.mockImplementation(hang);
      mockGeofon.mockImplementation(hang);
      const result = await fetchRegionEventsMerged({ firstAnswerGraceMs: 50 });
      expect(ids(result.events)).toEqual(["u"]);
    },
  );
});

describe("what the screen is told", () => {
  async function since(age: number) {
    for (const mock of [mockUsgs, mockEmsc, mockGeofon]) {
      mock.mockRejectedValue(refused);
    }
    const checkedAt = Date.now() - age;
    mockReserve.mockResolvedValue({ usgs: part(checkedAt, quake("usgs", "u")) });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result, unmount } = await renderHook(() => useRegionEvents(), { wrapper });
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    const { reserveSince, isOfflineIsh, isHardError } = result.current;
    unmount();
    client.clear();
    expect([isOfflineIsh, isHardError]).toEqual([false, false]);
    return { reserveSince, checkedAt };
  }

  it("says nothing about a recent copy", async () => {
    expect((await since(10 * MINUTE)).reserveSince).toBeNull();
  });

  it("gives the copy's time once it is older than half an hour", async () => {
    const { reserveSince, checkedAt } = await since(40 * MINUTE);
    expect(reserveSince).toBe(checkedAt);
  });

  it("does not call that being offline", async () => {
    await render(<OfflineBanner dataUpdatedAt={1_797_000_000_000} reason="agencies" />);
    expect(screen.getByText(/agencies aren't answering/)).toBeTruthy();
    expect(screen.queryByText(/offline/)).toBeNull();
  });
});
