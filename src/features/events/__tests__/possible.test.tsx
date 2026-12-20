import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";
import React from "react";

import { getSupabaseClient } from "@/lib/supabase";
import {
  parsePossibleEventRows,
  POSSIBLE_EVENT_ROW_COLUMNS,
  POSSIBLE_EVENT_SOURCES_EMBED,
  SupabasePossibleEventsTransport,
  usePossibleEvents,
  type PossibleEvent,
  type PossibleEventsTransport,
} from "../possible";

// ---------------------------------------------------------------------------
// zod contract: parsePossibleEventRows
// ---------------------------------------------------------------------------
describe("parsePossibleEventRows", () => {
  function validRow(overrides: Record<string, unknown> = {}) {
    return {
      event_id: "d290f1ee-6c54-4b01-90e6-d701748f0851",
      origin_time: "2026-08-16T10:00:00.000Z",
      lat: 35.56,
      lon: 45.43,
      created_at: "2026-08-16T10:02:00.000Z",
      ...overrides,
    };
  }

  it("maps valid rows to the PossibleEvent domain shape", () => {
    const { events, skippedCount } = parsePossibleEventRows([validRow()]);

    expect(skippedCount).toBe(0);
    expect(events).toEqual<PossibleEvent[]>([
      {
        id: "d290f1ee-6c54-4b01-90e6-d701748f0851",
        originTime: Date.parse("2026-08-16T10:00:00.000Z"),
        lat: 35.56,
        lon: 45.43,
        createdAt: Date.parse("2026-08-16T10:02:00.000Z"),
        firstReportAt: Date.parse("2026-08-16T10:00:00.000Z"),
        userCount: null,
        providerIds: [],
      },
    ]);
  });

  it("reads the crowd source id embedded in the same read (how a hidden one is found, migration 0085)", () => {
    const { events, skippedCount } = parsePossibleEventRows([
      validRow({
        event_source_records: [{ provider_event_id: "crowd-sy7d-29468400" }],
      }),
      // A junk embed never costs the row itself.
      validRow({ event_id: "e2", event_source_records: "junk" }),
      validRow({ event_id: "e3", event_source_records: [null, { nope: 1 }] }),
    ]);
    expect(skippedCount).toBe(0);
    expect(events.map((event) => event.providerIds)).toEqual([
      ["crowd-sy7d-29468400"],
      [],
      [],
    ]);
  });

  it("tolerantly drops malformed rows and counts them, without failing the whole parse", () => {
    const { events, skippedCount } = parsePossibleEventRows([
      validRow(),
      { not: "a valid row" },
      validRow({ lat: 999 }), // out of range
    ]);

    expect(events).toHaveLength(1);
    expect(skippedCount).toBe(2);
  });

  it("returns empty for a non-array response", () => {
    expect(parsePossibleEventRows(null)).toEqual({ events: [], skippedCount: 0 });
    expect(parsePossibleEventRows(undefined)).toEqual({ events: [], skippedCount: 0 });
    expect(parsePossibleEventRows({ not: "an array" })).toEqual({
      events: [],
      skippedCount: 0,
    });
  });
});

// ---------------------------------------------------------------------------
// SupabasePossibleEventsTransport — no real network call anywhere in this
// block (same discipline as feltmap/__tests__/transport.test.ts).
// ---------------------------------------------------------------------------
const mockOrder = jest.fn();
const mockGte = jest.fn(() => ({ order: mockOrder }));
const mockEq = jest.fn(() => ({ gte: mockGte }));
const mockSelect = jest.fn(() => ({ eq: mockEq }));
const mockFrom = jest.fn(() => ({ select: mockSelect }));

jest.mock("@/lib/supabase", () => ({
  getSupabaseClient: jest.fn(() => ({ from: mockFrom })),
  isSupabaseConfigured: jest.fn(() => true),
}));

const mockedGetSupabaseClient = getSupabaseClient as jest.MockedFunction<
  typeof getSupabaseClient
>;

describe("SupabasePossibleEventsTransport.fetchPossibleEvents", () => {
  function validRow(overrides: Record<string, unknown> = {}) {
    return {
      event_id: "d290f1ee-6c54-4b01-90e6-d701748f0851",
      origin_time: "2026-08-16T10:00:00.000Z",
      lat: 35.56,
      lon: 45.43,
      created_at: "2026-08-16T10:02:00.000Z",
      ...overrides,
    };
  }

  beforeEach(() => {
    mockFrom.mockClear();
    mockSelect.mockClear();
    mockEq.mockClear();
    mockGte.mockClear();
    mockOrder.mockReset();
    mockedGetSupabaseClient.mockReturnValue({ from: mockFrom } as never);
  });

  it("queries events filtered to status=possible, selecting the full contract column list, newest first", async () => {
    mockOrder.mockResolvedValue({ data: [validRow()], error: null });

    const rows = await SupabasePossibleEventsTransport.fetchPossibleEvents();

    expect(mockFrom).toHaveBeenCalledWith("events");
    expect(mockSelect).toHaveBeenCalledWith(
      [...POSSIBLE_EVENT_ROW_COLUMNS, POSSIBLE_EVENT_SOURCES_EMBED].join(", "),
    );
    // Named relationship: the bare embed is ambiguous on the live database
    // (five links between the two tables) and is refused with PGRST201.
    expect(POSSIBLE_EVENT_SOURCES_EMBED).toBe(
      "event_source_records!event_source_records_event_id_fkey(provider_event_id)",
    );
    expect(mockEq).toHaveBeenCalledWith("status", "possible");
    expect(mockGte).toHaveBeenCalledWith("created_at", expect.any(String));
    expect(mockOrder).toHaveBeenCalledWith("created_at", { ascending: false });
    expect(rows).toHaveLength(1);
  });

  it("throws (no silent catch) when PostgREST returns an error", async () => {
    mockOrder.mockResolvedValue({
      data: null,
      error: { message: "connection refused", code: "ECONNREFUSED" },
    });

    await expect(SupabasePossibleEventsTransport.fetchPossibleEvents()).rejects.toEqual(
      expect.objectContaining({ message: "connection refused" }),
    );
  });

  it("returns an empty array without querying when unconfigured (defensive-only branch)", async () => {
    mockedGetSupabaseClient.mockReturnValue(null);

    const rows = await SupabasePossibleEventsTransport.fetchPossibleEvents();

    expect(rows).toEqual([]);
    expect(mockFrom).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// usePossibleEvents hook gating — same "unconfigured hidden / configured
// fires the transport" contract as feltmap/__tests__/queries.test.tsx.
// ---------------------------------------------------------------------------
function fixtureTransport(events: PossibleEvent[]): PossibleEventsTransport {
  return { fetchPossibleEvents: jest.fn(async () => events) };
}

const sampleEvent: PossibleEvent = {
  id: "possible-1",
  originTime: Date.now() - 60_000,
  lat: 35.56,
  lon: 45.43,
  createdAt: Date.now() - 30_000,
  firstReportAt: Date.now() - 90_000,
  userCount: 8,
};

async function renderPossibleEvents(transport: PossibleEventsTransport) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return renderHook(() => usePossibleEvents(transport), { wrapper });
}

describe("usePossibleEvents", () => {
  it("resolves not-ready and never calls the transport when Supabase is unconfigured", async () => {
    const { isSupabaseConfigured } = jest.requireMock("@/lib/supabase") as {
      isSupabaseConfigured: jest.Mock;
    };
    isSupabaseConfigured.mockReturnValue(false);

    const transport = fixtureTransport([sampleEvent]);
    const { result } = await renderPossibleEvents(transport);

    expect(result.current.isReady).toBe(false);
    expect(result.current.events).toEqual([]);
    expect(transport.fetchPossibleEvents).not.toHaveBeenCalled();
  });

  it("resolves ready with the transport's events once configured", async () => {
    const { isSupabaseConfigured } = jest.requireMock("@/lib/supabase") as {
      isSupabaseConfigured: jest.Mock;
    };
    isSupabaseConfigured.mockReturnValue(true);

    const transport = fixtureTransport([sampleEvent]);
    const { result } = await renderPossibleEvents(transport);

    await waitFor(() => expect(result.current.isReady).toBe(true));
    await waitFor(() => expect(result.current.events).toEqual([sampleEvent]));
    expect(transport.fetchPossibleEvents).toHaveBeenCalled();
  });
});

describe("parsePossibleEventRows (crowd detection v2 fields)", () => {
  it("reads the first report time and the number of people when present", () => {
    const { events } = parsePossibleEventRows([
      {
        event_id: "e1",
        origin_time: "2026-10-04T10:00:00.000Z",
        lat: 36.2,
        lon: 44.0,
        created_at: "2026-10-04T10:04:00.000Z",
        crowd_first_report_at: "2026-10-04T09:58:30.000Z",
        crowd_user_count: 11,
      },
    ]);
    expect(events[0]?.firstReportAt).toBe(Date.parse("2026-10-04T09:58:30.000Z"));
    expect(events[0]?.userCount).toBe(11);
  });
});
