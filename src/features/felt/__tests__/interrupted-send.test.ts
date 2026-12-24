import type { FeltLocation } from "../types";

/**
 * A send cut off by the app closing (review of the felt report, 2026-12-24).
 * The item is saved as "syncing" while its request is out; when the browser
 * or the phone closed the app at that moment, nothing ever sent it again.
 * The three offline queues share the rule, so all three are checked here.
 */
jest.mock("expo-crypto", () => {
  let n = 0;
  return { randomUUID: () => `interrupted-${++n}` };
});

/* eslint-disable @typescript-eslint/no-require-imports -- each "app start" needs fresh modules */
const storage = () =>
  require("@react-native-async-storage/async-storage") as typeof import("@react-native-async-storage/async-storage").default;
const LOCATION: FeltLocation = { quality: "gps", lat: 36.19, lon: 44.01 };
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const never = () => new Promise<never>(() => {});

async function restartWith(key: string): Promise<void> {
  const saved = await storage().getItem(key);
  expect(saved).toContain('"syncing"');
  jest.resetModules();
  await storage().setItem(key, saved!);
}

beforeEach(() => {
  jest.resetModules();
});

it("felt report: sent after the restart", async () => {
  const load = () => require("../queue") as typeof import("../queue");
  const first = load();
  await first.enqueueTier1Report(
    { cartoonLevel: 7, location: LOCATION, eventId: null },
    { submitTier1: never, submitTier2: never },
  );
  await settle();
  await restartWith("bumelerze.felt.queue");

  const second = load();
  await settle();
  const submitTier1 = jest.fn(async () => ({
    outcome: "submitted" as const,
    serverReportId: "x",
  }));
  await second.processQueue({ submitTier1, submitTier2: submitTier1 });
  expect(submitTier1).toHaveBeenCalledTimes(1);
  expect(second.useFeltQueueStore.getState().items[0]?.state).toBe("submitted");
});

it("feedback: sent after the restart", async () => {
  const load = () =>
    require("@/features/feedback/queue") as typeof import("@/features/feedback/queue");
  const first = load();
  await first.enqueueFeedback(
    { kind: "bug", message: "test", screenPath: "/" } as never,
    { submit: never } as never,
  );
  await settle();
  await restartWith("bumelerze.feedback.queue");

  const second = load();
  await settle();
  const submit = jest.fn(async () => ({ outcome: "submitted" }));
  await second.processFeedbackQueue({ submit } as never);
  expect(submit).toHaveBeenCalledTimes(1);
});

it("I'm safe: sent after the restart", async () => {
  const load = () =>
    require("@/features/safe/queue") as typeof import("@/features/safe/queue");
  const first = load();
  first.enqueueCheckIn(
    { feltReportId: "report-1" } as never,
    { checkIn: never } as never,
  );
  await settle();
  await restartWith("bumelerze.safe.checkins");

  const second = load();
  await settle();
  const checkIn = jest.fn(async () => ({ outcome: "sent" }));
  await second.processCheckInQueue({ checkIn } as never);
  expect(checkIn).toHaveBeenCalledTimes(1);
});
