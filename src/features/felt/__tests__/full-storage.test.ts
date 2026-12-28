import AsyncStorage from "@react-native-async-storage/async-storage";

import { __resetDeviceIdCacheForTests } from "../device-id";
import { enqueueTier1Report, useFeltQueueStore } from "../queue";
import { EMPTY_TIER2_ANSWERS, type FeltLocation } from "../types";

/** A browser gives a site about 5 MB. A report is worth more than the saved
 * earthquake list, which is only a copy of what the agencies publish. */
jest.mock("expo-crypto", () => {
  let n = 0;
  return { randomUUID: () => `full-${++n}` };
});

const KEY = "bumelerze.felt.queue";
const LIST = "bumelerze.react-query-cache";
const LOCATION: FeltLocation = { quality: "gps", lat: 36.19, lon: 44.01 };
const setItem = AsyncStorage.setItem as jest.Mock;
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const real = setItem.getMockImplementation() as (
  key: string,
  value: string,
) => Promise<void>;

beforeEach(async () => {
  useFeltQueueStore.setState({ items: [] });
  await AsyncStorage.clear();
});

afterEach(() => {
  setItem.mockImplementation(real);
});

it("makes room by dropping the saved list when a report does not fit", async () => {
  await AsyncStorage.setItem(LIST, "x".repeat(100));
  setItem.mockImplementation(async (key: string, value: string) => {
    if ((await AsyncStorage.getItem(LIST)) !== null) {
      throw new Error("QuotaExceededError");
    }
    return real(key, value);
  });
  await enqueueTier1Report({ cartoonLevel: 7, location: LOCATION, eventId: "a" });
  await settle();
  expect(await AsyncStorage.getItem(KEY)).toContain('"cartoonLevel":7');
});

it("still takes and sends a report when nothing at all can be saved", async () => {
  __resetDeviceIdCacheForTests();
  setItem.mockRejectedValue(new Error("QuotaExceededError"));
  const submitTier1 = jest.fn(async () => ({
    outcome: "submitted" as const,
    serverReportId: "x",
  }));
  await enqueueTier1Report(
    { cartoonLevel: 7, location: LOCATION, eventId: "a" },
    { submitTier1, submitTier2: submitTier1 },
  );
  await settle();
  expect(submitTier1).toHaveBeenCalledTimes(1);
});

it("does not keep the bytes of a photo that is on the server", async () => {
  const { reportId } = await enqueueTier1Report({
    cartoonLevel: 7,
    location: LOCATION,
    eventId: "a",
  });
  useFeltQueueStore.getState()._patchItem(reportId, {
    state: "submitted",
    photoState: "uploaded",
    tier2: {
      detailId: "d",
      feltReportId: reportId,
      deviceId: "x",
      answers: EMPTY_TIER2_ANSWERS,
      photoUri: "data:image/jpeg;base64,PHOTOBYTES",
      createdAt: 1,
    },
  });
  await settle();
  const saved = await AsyncStorage.getItem(KEY);
  expect(saved).not.toContain("PHOTOBYTES");
  // My reports still says a photo was attached.
  expect(JSON.parse(saved!).state.items[0].tier2.photoUri).toBeTruthy();
});
