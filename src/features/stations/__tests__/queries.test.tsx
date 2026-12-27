import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react-native";
import type { ReactNode } from "react";

import type { LiveStation, StationTrace, StationTraceTransport } from "../index";
import {
  STATION_PROBE_REFETCH_MS,
  STREAM_QUIET_MS,
  useStationFreshness,
  useStationTrace,
} from "../queries";

let sendPacket: ((segment: object) => void) | null = null;
const mockCloseStream = jest.fn();
jest.mock("../datalink", () => ({
  ...jest.requireActual("../datalink"),
  openStationStream: (_station: unknown, onSegment: (segment: object) => void) => {
    sendPacket = onSegment;
    return () => {
      sendPacket = null;
      mockCloseStream();
    };
  },
}));

function station(id: string, lastSeenAt: string | null = null): LiveStation {
  const [net, sta] = id.split(".") as [string, string];
  return {
    id,
    net,
    sta,
    name: id,
    channel: "HHZ",
    sps: 100,
    lat: 36,
    lon: 44,
    elevM: 0,
    service: "koeri",
    country: "TR",
    operator: "x",
    credit: "x",
    distanceKmFromErbil: 10,
    lastSeenAt,
  };
}
const earthscope: LiveStation = { ...station("MP.KIR1"), service: "earthscope" };
const shake: LiveStation = {
  ...station("AM.R079D"),
  loc: "00",
  channel: "EHZ",
  service: "raspberryshake",
};

function traceEndingAgo(id: string, agoMs: number): StationTrace {
  const endMs = Date.now() - agoMs;
  return {
    stationId: id,
    channel: "HHZ",
    sps: 100,
    startMs: endMs - 20,
    endMs,
    samples: [1, 2, 3],
  };
}

let client: QueryClient;
function Wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
const cleanups: (() => unknown)[] = [];

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(Date.parse("2026-12-27T20:00:00Z"));
  mockCloseStream.mockClear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  onlineManager.setOnline(true);
  client.clear();
  jest.useRealTimers();
});

const pass = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

async function renderFreshness(
  stations: LiveStation[],
  transport: StationTraceTransport,
  active = true,
) {
  const hook = await renderHook(
    (props: { active: boolean }) =>
      useStationFreshness(stations, { transport, active: props.active }),
    { wrapper: Wrapper, initialProps: { active } },
  );
  cleanups.push(hook.unmount);
  return hook;
}

async function renderTrace(
  target: LiveStation,
  transport: StationTraceTransport,
  active = true,
) {
  const hook = await renderHook(
    (props: { active: boolean }) =>
      useStationTrace(target, { transport, active: props.active }),
    { wrapper: Wrapper, initialProps: { active } },
  );
  cleanups.push(hook.unmount);
  return hook;
}

function transportWith(parts: Partial<StationTraceTransport>): StationTraceTransport {
  return { probeRecent: async () => false, fetchTrace: async () => null, ...parts };
}

describe("useStationFreshness", () => {
  it("says live, delayed or no data once a station has answered", async () => {
    const stations = [
      station("MP.KIR1"),
      station("MP.DHK1"),
      station("KO.AKDM", new Date(Date.now() - 3_600_000).toISOString()),
    ];
    const { result } = await renderFreshness(
      stations,
      transportWith({ probeRecent: async (s) => s.id === "MP.KIR1" }),
    );
    await pass(1);
    expect(result.current.tiers).toEqual({
      "MP.KIR1": "live",
      "MP.DHK1": "silent",
      "KO.AKDM": "recent",
    });
    expect(result.current.checking).toBe(false);
  });

  // Sensor review, 2026-12-27: Kirkuk read "Delayed" before anyone had asked,
  // and one station without an answer held back all the others.
  it("claims nothing before the check, and shows each answer when it comes", async () => {
    const stations = [
      station("KO.HANGS", new Date().toISOString()),
      ...Array.from({ length: 8 }, (_, i) => station(`KO.S${i}`)),
    ];
    const { result } = await renderFreshness(
      stations,
      transportWith({
        probeRecent: (s) =>
          s.id === "KO.HANGS" ? new Promise(() => {}) : Promise.resolve(true),
      }),
    );
    expect(result.current.tiers["KO.HANGS"]).toBe("unknown");
    await pass(1);
    expect(result.current.tiers["KO.S7"]).toBe("live");
    expect(result.current.tiers["KO.HANGS"]).toBe("unknown");
    expect(result.current.checking).toBe(true);
  });

  it("asks at most four stations at a time", async () => {
    let open = 0;
    let most = 0;
    const { result } = await renderFreshness(
      Array.from({ length: 12 }, (_, i) => station(`KO.S${i}`)),
      transportWith({
        probeRecent: async () => {
          open += 1;
          most = Math.max(most, open);
          await new Promise((resolve) => setTimeout(resolve, 100));
          open -= 1;
          return true;
        },
      }),
    );
    await pass(1000);
    expect(most).toBe(4);
    expect(Object.values(result.current.tiers)).toEqual(Array(12).fill("live"));
  });

  it("does not turn a failed check into 'no data'", async () => {
    const { result } = await renderFreshness(
      [station("KO.A")],
      transportWith({ probeRecent: () => Promise.reject(new Error("503")) }),
    );
    await pass(1);
    expect(result.current.tiers["KO.A"]).toBe("unknown");
    expect(result.current.checking).toBe(false);
  });

  it("stops calling a station live when the checks stop coming through", async () => {
    const { result } = await renderFreshness(
      [station("KO.A")],
      transportWith({ probeRecent: async () => true }),
    );
    await pass(1);
    expect(result.current.tiers["KO.A"]).toBe("live");
    onlineManager.setOnline(false);
    await pass(3 * STATION_PROBE_REFETCH_MS);
    expect(result.current.tiers["KO.A"]).toBe("unknown");
    expect(result.current.offline).toBe(true);
    expect(result.current.checking).toBe(false);
  });

  it("asks nobody while the tab is not on screen, and goes on when it is", async () => {
    const probeRecent = jest.fn(async () => true);
    const { result, rerender } = await renderFreshness(
      [station("KO.A"), station("KO.B")],
      transportWith({ probeRecent }),
    );
    await pass(1);
    expect(probeRecent).toHaveBeenCalledTimes(2);
    await rerender({ active: false });
    await pass(3 * STATION_PROBE_REFETCH_MS);
    expect(probeRecent).toHaveBeenCalledTimes(2);
    await rerender({ active: true });
    await pass(1);
    expect(probeRecent).toHaveBeenCalledTimes(4);
    expect(result.current.tiers["KO.B"]).toBe("live");
  });

  it("drops the checks still waiting when the tab is left", async () => {
    const probeRecent = jest.fn(
      () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 100)),
    );
    const { rerender } = await renderFreshness(
      Array.from({ length: 12 }, (_, i) => station(`KO.S${i}`)),
      transportWith({ probeRecent }),
    );
    await pass(10);
    expect(probeRecent).toHaveBeenCalledTimes(4);
    await rerender({ active: false });
    await pass(5000);
    expect(probeRecent).toHaveBeenCalledTimes(4);
  });
});

describe("useStationTrace", () => {
  it("calls a Raspberry Shake 30 minutes behind live and reports the delay", async () => {
    const { result } = await renderTrace(
      shake,
      transportWith({ fetchTrace: async (s) => traceEndingAgo(s.id, 30 * 60_000) }),
    );
    await pass(1);
    expect(result.current.freshness).toBe("live");
    expect(Math.round((result.current.lagMs ?? 0) / 60_000)).toBe(30);
  });

  it("[regression guard] keeps 30 minutes behind as Delayed for the other services", async () => {
    const { result } = await renderTrace(
      station("KO.CUKT"),
      transportWith({ fetchTrace: async (s) => traceEndingAgo(s.id, 30 * 60_000) }),
    );
    await pass(1);
    expect(result.current.freshness).toBe("recent");
  });

  it("hands the previous answer to the next poll, so only new data is asked for", async () => {
    const first = traceEndingAgo("AM.R079D", 30 * 60_000);
    const fetchTrace = jest.fn<
      ReturnType<StationTraceTransport["fetchTrace"]>,
      Parameters<StationTraceTransport["fetchTrace"]>
    >(async () => first);
    await renderTrace(shake, transportWith({ fetchTrace }));
    await pass(1);
    expect(fetchTrace.mock.calls[0]?.[2]).toBeNull();
    await act(async () => {
      await client.refetchQueries({ queryKey: ["station-trace", "AM.R079D"] });
    });
    expect(fetchTrace).toHaveBeenCalledTimes(2);
    expect(fetchTrace.mock.calls[1]?.[2]).toEqual(first);
  });

  // Sensor review, 2026-12-27: readings three hours old said "Live, last
  // sample 5 s ago" without a connection.
  it("counts the age of the last sample from now, not from the last download", async () => {
    const { result } = await renderTrace(
      station("KO.CUKT"),
      transportWith({ fetchTrace: async (s) => traceEndingAgo(s.id, 5_000) }),
    );
    await pass(1);
    expect(result.current.freshness).toBe("live");
    onlineManager.setOnline(false);
    await pass(60_000);
    expect(result.current.lagMs).toBeGreaterThanOrEqual(60_000);
    await pass(11 * 60_000);
    expect(result.current.freshness).toBe("recent");
    expect(result.current.trace).not.toBeNull();
  });

  it("keeps the readings, with their age, when a refresh fails", async () => {
    let fail = false;
    const { result } = await renderTrace(
      station("KO.CUKT"),
      transportWith({
        fetchTrace: async (s) => {
          if (fail) throw new Error("503");
          return traceEndingAgo(s.id, 5_000);
        },
      }),
    );
    await pass(1);
    fail = true;
    await pass(60_000);
    expect(result.current.status).toBe("ready");
    expect(result.current.lagMs).toBeGreaterThanOrEqual(60_000);
  });

  it("says 'streaming' only while packets keep coming", async () => {
    const { result } = await renderTrace(
      earthscope,
      transportWith({ fetchTrace: async (s) => traceEndingAgo(s.id, 5_000) }),
    );
    await pass(1);
    await act(async () =>
      sendPacket?.({ sampleRate: 100, startMs: Date.now() - 1000, y: [1, 2, 3] }),
    );
    expect(result.current.streaming).toBe(true);
    onlineManager.setOnline(false);
    await pass(STREAM_QUIET_MS + 10_000);
    expect(result.current.streaming).toBe(false);
    expect(result.current.lagMs).toBeGreaterThan(STREAM_QUIET_MS);
  });

  it("says there is no connection instead of loading without end", async () => {
    onlineManager.setOnline(false);
    const { result } = await renderTrace(station("KO.CUKT"), transportWith({}));
    await pass(1);
    expect(result.current.status).toBe("offline");
    await act(async () => onlineManager.setOnline(true));
    await pass(1);
    expect(result.current.status).toBe("empty");
  });

  it("stops downloading and closes the stream while the tab is not on screen", async () => {
    const fetchTrace = jest.fn(async (s: LiveStation) => traceEndingAgo(s.id, 5_000));
    const { result, rerender } = await renderTrace(
      earthscope,
      transportWith({ fetchTrace }),
    );
    await pass(1);
    expect(fetchTrace).toHaveBeenCalledTimes(1);
    expect(sendPacket).not.toBeNull();

    await rerender({ active: false });
    expect(mockCloseStream).toHaveBeenCalledTimes(1);
    await pass(5 * 60_000);
    expect(fetchTrace).toHaveBeenCalledTimes(1);

    await rerender({ active: true });
    await pass(1);
    expect(fetchTrace).toHaveBeenCalledTimes(2);
    expect(sendPacket).not.toBeNull();
    expect(result.current.status).toBe("ready");
  });
});
