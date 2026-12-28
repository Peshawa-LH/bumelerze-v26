import { act, renderHook } from "@testing-library/react-native";

import type { FeltLocation, Tier1Report } from "../types";
import {
  enqueueTier1Report,
  processQueue,
  type TransportResult,
  useFeltQueueStore,
  useOwnQueueItemForEvent,
} from "../queue";

/**
 * A second answer for the same earthquake replaces the first (review of the
 * felt report, 2026-12-24). The server keeps one live report per phone and
 * earthquake; before, it refused the second one and the phone showed it as
 * sent.
 */
let mockId = 0;
jest.mock("expo-crypto", () => ({ randomUUID: () => `changed-${++mockId}` }));

const LOCATION: FeltLocation = { quality: "gps", lat: 36.19, lon: 44.01 };
const answer = (cartoonLevel: Tier1Report["cartoonLevel"], eventId: string | null) => ({
  cartoonLevel,
  eventId,
  location: LOCATION,
});

function transport(outcome: "submitted" | "failed") {
  const sent: number[] = [];
  const submitTier1 = async (report: Tier1Report): Promise<TransportResult> => {
    sent.push(report.cartoonLevel);
    return outcome === "submitted"
      ? { outcome, serverReportId: report.reportId }
      : { outcome, retryable: true };
  };
  return { sent, transport: { submitTier1, submitTier2: jest.fn() } };
}
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const shown = () =>
  useFeltQueueStore
    .getState()
    .items.filter((item) => !item.withdrawnAt)
    .map((item) => item.tier1.cartoonLevel);

beforeEach(() => useFeltQueueStore.setState({ items: [] }));

it("the older answer is hidden and the newer one is the person's report", async () => {
  const online = transport("submitted");
  await enqueueTier1Report(answer(3, "quake"), online.transport);
  await settle();
  await enqueueTier1Report(answer(6, "quake"), online.transport);
  await settle();
  expect(online.sent).toEqual([3, 6]);
  expect(shown()).toEqual([6]);
  const { result } = await renderHook(() => useOwnQueueItemForEvent("quake"));
  expect(result.current?.tier1.cartoonLevel).toBe(6);
});

it("an answer that never left the phone is not sent once it is replaced", async () => {
  await enqueueTier1Report(answer(3, "quake"), transport("failed").transport);
  await settle();
  // Its next try is due right now.
  useFeltQueueStore.setState((state) => ({
    items: state.items.map((item) => ({ ...item, nextRetryAt: null })),
  }));
  const online = transport("submitted");
  await enqueueTier1Report(answer(6, "quake"), online.transport);
  await settle();
  await processQueue(online.transport);
  expect(online.sent).toEqual([6]);
});

it("reports without an earthquake, or for another one, stay", async () => {
  const online = transport("submitted");
  await enqueueTier1Report(answer(2, null), online.transport);
  await enqueueTier1Report(answer(3, null), online.transport);
  await enqueueTier1Report(answer(4, "first"), online.transport);
  await enqueueTier1Report(answer(5, "second"), online.transport);
  await settle();
  expect(shown()).toEqual([2, 3, 4, 5]);
});

it("two answers saved by an older version: the newest one is shown", async () => {
  const online = transport("submitted");
  await enqueueTier1Report(answer(3, "quake"), online.transport);
  await settle();
  const [first] = useFeltQueueStore.getState().items;
  useFeltQueueStore.setState({
    items: [
      first!,
      {
        ...first!,
        tier1: {
          ...first!.tier1,
          reportId: "later",
          cartoonLevel: 6,
          createdAt: first!.tier1.createdAt + 1000,
        },
      },
    ],
  });
  const { result } = await renderHook(() => useOwnQueueItemForEvent("quake"));
  expect(result.current?.tier1.cartoonLevel).toBe(6);
});

describe("[HE-5] the same earthquake under another agency's id", () => {
  const facts = {
    originTime: Date.UTC(2026, 11, 20, 10, 0, 0),
    lat: 35.5,
    lon: 45.4,
    depthKm: 10,
    magType: "mb",
    placeName: "near Halabja",
  };
  const emsc = { ...facts, provider: "emsc", providerId: "emsc-1", magnitude: 4.4 };
  const usgs = {
    ...facts,
    provider: "usgs",
    providerId: "usgs-1",
    originTime: facts.originTime + 3_000,
    lat: 35.6,
    magnitude: 4.6,
  };
  const seen = (quake: typeof usgs) => ({
    originTime: quake.originTime,
    lat: quake.lat,
    lon: quake.lon,
    magnitude: { value: quake.magnitude },
  });

  it("is recognised as the person's own report", async () => {
    await enqueueTier1Report(
      { ...answer(4, "emsc-1"), eventRegistration: emsc },
      transport("submitted").transport,
    );
    await settle();
    const same = await renderHook(() => useOwnQueueItemForEvent("usgs-1", seen(usgs)));
    expect(same.result.current?.tier1.cartoonLevel).toBe(4);
    const aftershock = { ...usgs, originTime: usgs.originTime + 60_000 };
    const other = await renderHook(() =>
      useOwnQueueItemForEvent("usgs-2", seen(aftershock)),
    );
    expect(other.result.current).toBeNull();
  });

  it("is replaced by the second answer", async () => {
    const online = transport("submitted");
    await enqueueTier1Report(
      { ...answer(4, "emsc-1"), eventRegistration: emsc },
      online.transport,
    );
    await enqueueTier1Report(
      { ...answer(6, "usgs-1"), eventRegistration: usgs },
      online.transport,
    );
    await settle();
    expect(shown()).toEqual([6]);
  });
});
