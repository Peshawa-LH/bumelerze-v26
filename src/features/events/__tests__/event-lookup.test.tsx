import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { getSupabaseClient } from "@/lib/supabase";
import { EVENT_LOOKUP_TIMEOUT_MS, WORLD_TIMEOUT_MS } from "../config";
import { useEventById, useWorldEvents } from "../queries";
import { keepEventForBumelerzeId, useEventByBumelerzeId } from "../supabase-event";
import type { Event } from "../types";

/**
 * A link opened on a bad connection (review finding HE-3): the lookup says
 * "failed" within seconds, never "there is no such earthquake", and works
 * again on request.
 */
jest.mock("@/lib/supabase", () => ({
  ...jest.requireActual("@/lib/supabase"),
  isSupabaseConfigured: () => true,
  getSupabaseClient: jest.fn(),
}));

let answer: () => Promise<unknown>;
const originalFetch = global.fetch;
let client: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
function useAgencyIdLookup() {
  return useEventById("us6000uesx", true);
}
function useBumelerzeIdLookup() {
  return useEventByBumelerzeId("bml202603gc", true);
}
const lookups = {
  "by agency id": useAgencyIdLookup,
  "by Bumelerze id": useBumelerzeIdLookup,
};

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: 2, gcTime: Infinity } },
  });
  global.fetch = jest.fn((_url: unknown, init?: RequestInit) =>
    Promise.race([
      answer(),
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }),
    ]),
  ) as unknown as typeof fetch;
  (getSupabaseClient as jest.Mock).mockReturnValue({
    from: () => ({
      select: () => ({ eq: () => ({ retry: () => ({ maybeSingle: () => answer() }) }) }),
    }),
  });
});
afterEach(() => {
  jest.useRealTimers();
  onlineManager.setOnline(true);
  client.clear();
  global.fetch = originalFetch;
});

describe.each(Object.entries(lookups))("%s", (_name, useLookup) => {
  it("no answer at all: failed after the time limit, not loading for ever", async () => {
    jest.useFakeTimers();
    answer = () => new Promise(() => {});
    const { result } = await renderHook(useLookup, { wrapper });
    expect(result.current).toMatchObject({ isLoading: true, isError: false });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(EVENT_LOOKUP_TIMEOUT_MS + 500);
    });
    expect(result.current).toMatchObject({
      event: null,
      isLoading: false,
      isError: true,
    });
  });

  it("a failing server: one more try, then failed; asking again looks again", async () => {
    jest.useFakeTimers();
    const tries = jest.fn(() => Promise.reject(new Error("down")));
    answer = tries;
    const { result } = await renderHook(useLookup, { wrapper });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(3_000);
    });
    expect(result.current).toMatchObject({ isLoading: false, isError: true });
    expect(tries).toHaveBeenCalledTimes(2);

    answer = () => new Promise(() => {});
    await act(async () => {
      result.current.retry();
      await jest.advanceTimersByTimeAsync(10);
    });
    expect(result.current).toMatchObject({ isLoading: true, isError: false });
  });

  it("a phone that is offline: failed at once", async () => {
    onlineManager.setOnline(false);
    answer = () => Promise.reject(new Error("offline"));
    const { result } = await renderHook(useLookup, { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isLoading).toBe(false);
  });

  it("a saved 'no such earthquake' is asked again before it is believed", async () => {
    answer = async () => ({ ok: true, status: 204, data: null, error: null });
    const first = await renderHook(useLookup, { wrapper });
    await waitFor(() => expect(first.result.current.isLoading).toBe(false));
    expect(first.result.current).toMatchObject({ event: null, isError: false });
    await first.unmount();

    jest.useFakeTimers();
    answer = () => new Promise(() => {});
    const { result } = await renderHook(useLookup, { wrapper });
    expect(result.current).toMatchObject({ isLoading: true, isError: false });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(EVENT_LOOKUP_TIMEOUT_MS + 500);
    });
    expect(result.current).toMatchObject({ isLoading: false, isError: true });
  });
});

describe("the page switches from the agency's address to the Bumelerze one", () => {
  const event = {
    id: "us6000uesx",
    bumelerzeId: null,
    magnitude: { value: 4.9 },
  } as Event;

  it("the earthquake it already shows stays while the server is asked, and if it fails", async () => {
    jest.useFakeTimers();
    const asked = jest.fn(() => Promise.reject(new Error("down")));
    answer = asked;
    keepEventForBumelerzeId(client, event, "bml202603gc");
    const { result } = await renderHook(useBumelerzeIdLookup, { wrapper });
    const kept = { ...event, bumelerzeId: "bml202603gc" };
    expect(result.current).toMatchObject({ event: kept, isLoading: false });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(3_000);
    });
    expect(asked).toHaveBeenCalled();
    expect(result.current.event).toEqual(kept);
  });

  it("never replaces what the server said before", async () => {
    const saved = { ...event, bumelerzeId: "bml202603gc", magnitude: { value: 5 } };
    client.setQueryData(["events", "byBumelerzeId", "bml202603gc"], saved);
    keepEventForBumelerzeId(client, event, "bml202603gc");
    expect(client.getQueryData(["events", "byBumelerzeId", "bml202603gc"])).toBe(saved);
  });
});

it("[HE-6] World says it failed when USGS does not answer, instead of staying grey", async () => {
  jest.useFakeTimers();
  try {
    answer = () => new Promise(() => undefined);
    const { result } = await renderHook(() => useWorldEvents(), { wrapper });
    expect(result.current.isInitialLoading).toBe(true);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(WORLD_TIMEOUT_MS + 100);
    });
    expect(result.current.isInitialLoading).toBe(false);
    expect(result.current.isHardError || result.current.isOfflineIsh).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});
