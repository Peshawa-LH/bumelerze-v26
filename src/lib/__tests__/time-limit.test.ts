import {
  createTimeLimitedFetch,
  REQUEST_TIME_LIMIT_MS,
  UPLOAD_TIME_LIMIT_MS,
} from "../fetch-time-limit";
import { keepRetrying, QUEUE_RETRY_EVERY_MS } from "../queue-retry";
import { TimeLimitError, withTimeLimit } from "../time-limit";
import { onlineManager } from "@tanstack/react-query";
import { AppState } from "react-native";

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  onlineManager.setOnline(true);
});

describe("withTimeLimit", () => {
  it("passes an answer and an error through", async () => {
    await expect(withTimeLimit(Promise.resolve(3), 10)).resolves.toBe(3);
    await expect(withTimeLimit(Promise.reject(new Error("no")), 10)).rejects.toThrow(
      "no",
    );
  });

  it("fails when no answer comes", async () => {
    const result = withTimeLimit(new Promise(() => {}), 1_000);
    const check = expect(result).rejects.toBeInstanceOf(TimeLimitError);
    await jest.advanceTimersByTimeAsync(1_000);
    await check;
  });
});

describe("requests to the server", () => {
  /** Like a real fetch: never answers, and stops when its signal says so. */
  const hanging: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });

  it("stops one that never answers", async () => {
    const check = expect(
      createTimeLimitedFetch(hanging)("https://x.supabase.co/rest/v1/rpc/a"),
    ).rejects.toThrow("aborted");
    await jest.advanceTimersByTimeAsync(REQUEST_TIME_LIMIT_MS);
    await check;
  });

  it("gives an upload more time", async () => {
    let failed = false;
    createTimeLimitedFetch(hanging)("https://x.supabase.co/storage/v1/object/a/b", {
      method: "POST",
    }).catch(() => {
      failed = true;
    });
    await jest.advanceTimersByTimeAsync(REQUEST_TIME_LIMIT_MS + 1);
    expect(failed).toBe(false);
    await jest.advanceTimersByTimeAsync(UPLOAD_TIME_LIMIT_MS);
    expect(failed).toBe(true);
  });

  it("still stops when the caller does", async () => {
    const own = new AbortController();
    const check = expect(
      createTimeLimitedFetch(hanging)("https://x.supabase.co/rest/v1/a", {
        signal: own.signal,
      }),
    ).rejects.toThrow("aborted");
    own.abort();
    await check;
  });
});

describe("keepRetrying", () => {
  const state = (value: string) =>
    Object.defineProperty(AppState, "currentState", { value, configurable: true });

  it("tries again on its own while the app is open and online, until stopped", () => {
    state("active");
    const retry = jest.fn();
    const stop = keepRetrying(retry);
    expect(retry).not.toHaveBeenCalled();
    jest.advanceTimersByTime(QUEUE_RETRY_EVERY_MS * 2);
    expect(retry).toHaveBeenCalledTimes(2);

    onlineManager.setOnline(false);
    jest.advanceTimersByTime(QUEUE_RETRY_EVERY_MS);
    onlineManager.setOnline(true);
    state("background");
    jest.advanceTimersByTime(QUEUE_RETRY_EVERY_MS);
    expect(retry).toHaveBeenCalledTimes(2);

    state("active");
    stop();
    jest.advanceTimersByTime(QUEUE_RETRY_EVERY_MS);
    expect(retry).toHaveBeenCalledTimes(2);
  });
});
