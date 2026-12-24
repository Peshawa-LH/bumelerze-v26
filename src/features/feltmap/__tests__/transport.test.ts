/**
 * `SupabaseFeltMapTransport` with the real Supabase client against a small
 * stand-in for the server, which gives at most 1,000 rows an answer like the
 * live one. No network call anywhere in this file; `getSupabaseClient` is
 * mocked at the `@/lib/supabase` seam.
 */
import { createClient } from "@supabase/supabase-js";

import { getSupabaseClient } from "@/lib/supabase";
import { SupabaseFeltMapTransport } from "../transport";
import { FELT_CELL_ROW_COLUMNS } from "../types";

jest.mock("@/lib/supabase", () => ({ getSupabaseClient: jest.fn() }));

const EVENT = "us2000bmcg";
const ROW_LIMIT = 1000;

let rows: Record<string, unknown>[] = [];
let requests: URL[] = [];
let failFrom = Infinity;

function validRow(overrides: Record<string, unknown> = {}) {
  return {
    event_id: EVENT,
    geohash: "tn263",
    precision: 5,
    n_reports: 12,
    n_tier2: 4,
    cdi: 4.5,
    version: 1,
    computed_at: "2026-08-14T02:00:00.000Z",
    ...overrides,
  };
}

const DIGITS = "0123456789bcdefghjkmnpqrstuvwxyz";
/** The nth 5-character square, in geohash order. */
const square = (n: number) =>
  `tq${DIGITS[Math.floor(n / 1024) % 32]}${DIGITS[Math.floor(n / 32) % 32]}${DIGITS[n % 32]}`;

/** `count` squares, stored in a mixed order. */
const many = (count: number) =>
  Array.from({ length: count }, (_, i) => validRow({ geohash: square((i * 7) % count) }));

async function server(input: unknown): Promise<Response> {
  const url = new URL(String(input));
  requests.push(url);
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  if (requests.length >= failFrom) {
    return reply(500, { message: "connection refused", code: "XX000" });
  }
  const eventId = url.searchParams.get("event_id")?.replace("eq.", "");
  const after = url.searchParams.get("geohash")?.replace("gt.", "") ?? "";
  let found = rows.filter(
    (row) => row.event_id === eventId && String(row.geohash) > after,
  );
  if (url.searchParams.get("order") === "geohash.asc") {
    found = [...found].sort((a, b) => (String(a.geohash) < String(b.geohash) ? -1 : 1));
  }
  const limit = Number(url.searchParams.get("limit") ?? ROW_LIMIT);
  return reply(200, found.slice(0, Math.min(limit, ROW_LIMIT)));
}

const fetchCells = () => SupabaseFeltMapTransport.fetchFeltCells(EVENT);

beforeEach(() => {
  rows = [];
  requests = [];
  failFrom = Infinity;
  jest.mocked(getSupabaseClient).mockReturnValue(
    createClient("https://server.test", "key", {
      auth: { persistSession: false },
      global: { fetch: server as never },
    }) as never,
  );
});

describe("SupabaseFeltMapTransport.fetchFeltCells", () => {
  it("reads felt_cells_public for this event, with the full contract column list", async () => {
    rows = [validRow(), validRow({ event_id: "other", geohash: "tn264" })];

    const cells = await fetchCells();

    expect(cells.map((cell) => cell.geohash)).toEqual(["tn263"]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.pathname).toBe("/rest/v1/felt_cells_public");
    expect(requests[0]?.searchParams.get("select")).toBe(FELT_CELL_ROW_COLUMNS.join(","));
  });

  it("brings every square of a very widely felt earthquake, each once", async () => {
    rows = many(2500);

    const cells = await fetchCells();

    expect(cells).toHaveLength(2500);
    expect(new Set(cells.map((cell) => cell.geohash)).size).toBe(2500);
    expect(requests).toHaveLength(3);
  });

  it("asks once more when the first answer is exactly full", async () => {
    rows = many(1000);
    expect(await fetchCells()).toHaveLength(1000);
    expect(requests).toHaveLength(2);
  });

  it("goes on after a full answer that ends in a row it cannot use", async () => {
    rows = many(1200).map((row) =>
      row.geohash === square(999) ? { ...row, n_reports: "many" } : row,
    );
    expect(await fetchCells()).toHaveLength(1199);
  });

  it("drops malformed rows and keeps the rest", async () => {
    rows = [validRow(), validRow({ geohash: "tn264", precision: "fine" })];
    expect(await fetchCells()).toHaveLength(1);
  });

  it("answers an empty list for an event without squares", async () => {
    expect(await fetchCells()).toEqual([]);
  });

  it.each([1, 2])("throws when request %i fails: never half a map", async (failing) => {
    rows = many(1500);
    failFrom = failing;
    await expect(fetchCells()).rejects.toEqual(
      expect.objectContaining({ message: "connection refused" }),
    );
  });

  it("returns an empty array without asking when unconfigured", async () => {
    jest.mocked(getSupabaseClient).mockReturnValue(null);
    expect(await fetchCells()).toEqual([]);
    expect(requests).toHaveLength(0);
  });
});
