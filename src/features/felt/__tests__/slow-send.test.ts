import {
  enqueueTier1Report,
  FELT_SEND_TIME_LIMIT_MS,
  processQueue,
  useFeltQueueStore,
  type TransportResult,
} from "../queue";
import type { FeltLocation } from "../types";

/** One request that never answers held every later report back: the queue
 * sends one at a time and had no time limit (review finding FR-7). */
jest.mock("expo-crypto", () => {
  let n = 0;
  return { randomUUID: () => `slow-${++n}` };
});

const LOCATION: FeltLocation = { quality: "gps", lat: 36.19, lon: 44.01 };
const states = () => useFeltQueueStore.getState().items.map((item) => item.state);

beforeEach(() => {
  jest.useFakeTimers();
  useFeltQueueStore.setState({ items: [] });
});

afterEach(() => {
  jest.useRealTimers();
});

it("gives up on a send that never answers, sends the next report, and tries the first one again", async () => {
  const sent: number[] = [];
  let hang = true;
  const transport = {
    submitTier1: jest.fn((report: { cartoonLevel: number }) => {
      if (report.cartoonLevel === 5 && hang) {
        return new Promise<TransportResult>(() => {});
      }
      sent.push(report.cartoonLevel);
      return Promise.resolve({ outcome: "submitted" as const, serverReportId: "x" });
    }),
    submitTier2: jest.fn(),
  };
  await enqueueTier1Report(
    { cartoonLevel: 5, location: LOCATION, eventId: "a" },
    transport,
  );
  await enqueueTier1Report(
    { cartoonLevel: 6, location: LOCATION, eventId: "b" },
    transport,
  );
  expect(sent).toEqual([]);

  await jest.advanceTimersByTimeAsync(FELT_SEND_TIME_LIMIT_MS + 1);
  expect(sent).toEqual([6]);
  expect(states()).toEqual(["failed", "submitted"]);

  hang = false;
  await jest.advanceTimersByTimeAsync(60_000);
  await processQueue(transport);
  expect(sent).toEqual([6, 5]);
});
