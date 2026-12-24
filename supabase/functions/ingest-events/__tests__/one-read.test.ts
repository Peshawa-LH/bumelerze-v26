/**
 * The collector asks for the records it already knows in one read, with the
 * real Supabase client. Before this it sent one request per record and run,
 * about 14,700 a day, 45 % of everything the server logged (2026-12-24).
 */
import { createClient } from "@supabase/supabase-js";

import {
  applyDerivedFields,
  createSourceRecordViaEventRegistry,
  fetchSourceRecordsForEvent,
  findSourceRecord,
  findSourceRecords,
  updateSourceRecord,
} from "../db";
import { ingestChannel, type Db } from "../ingest-channel";
import type { RawSourceRecord } from "../types";

type Row = Record<string, unknown>;

const T0 = Date.parse("2026-12-24T09:00:00Z");

function record(n: number, overrides: Partial<RawSourceRecord> = {}): RawSourceRecord {
  return {
    provider: "emsc",
    providerEventId: `20261224_${String(n).padStart(7, "0")}`,
    rawPayload: {},
    originTimeMs: T0 + n * 60_000,
    lat: 36,
    lon: 44,
    depthKm: 10,
    magnitude: 3,
    magType: "ml",
    place: "Hawler",
    authorAgency: "EMSC",
    magnitudeAuthor: "EMSC",
    reviewStatus: "automatic",
    providerUpdatedAtMs: T0,
    ...overrides,
  };
}

/** The two tables behind a REST address, with the live limits: at most 1,000
 * rows an answer, and no address over 8,000 characters. */
function server() {
  const rows: Row[] = [];
  const requests: string[] = [];
  let refuseLists = false;

  const store = (r: RawSourceRecord, eventId = `event-${r.providerEventId}`) =>
    rows.push({
      source_record_id: `src-${rows.length + 1}`,
      event_id: eventId,
      provider: r.provider,
      provider_event_id: r.providerEventId,
      parsed_origin_time: new Date(r.originTimeMs).toISOString(),
      parsed_lat: r.lat,
      parsed_lon: r.lon,
      parsed_depth_km: r.depthKm,
      parsed_magnitude: r.magnitude,
      parsed_mag_type: r.magType,
      parsed_place: r.place,
      author_agency: r.authorAgency,
      magnitude_author: r.magnitudeAuthor,
      review_status: r.reviewStatus,
      verified_at: "2026-12-24T09:00:00Z",
      fetched_at: "2026-12-24T09:00:00Z",
    });

  const fetch = async (input: unknown, init: { method?: string; body?: unknown } = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const name = url.pathname.split("/").pop() ?? "";
    const body = init.body ? (JSON.parse(String(init.body)) as Row) : {};
    const reply = (status: number, answer: unknown) =>
      new Response(answer === null ? null : JSON.stringify(answer), {
        status,
        headers: { "content-type": "application/json" },
      });
    requests.push(`${method} ${name}`);

    if (name === "upsert_event_from_client") {
      const eventId = `event-${String(body.p_provider_event_id)}`;
      const known = rows.some((row) => row.provider_event_id === body.p_provider_event_id);
      if (!known) {
        store(record(0, { providerEventId: String(body.p_provider_event_id) }), eventId);
      }
      return reply(200, eventId);
    }
    const filters = [...url.searchParams].filter(([column]) => column !== "select");
    if (refuseLists && filters.some(([, value]) => value.startsWith("in."))) {
      return reply(500, { message: "no lists today" });
    }
    if (url.href.length > 8_000) {
      return reply(400, { message: "address too long" });
    }
    const found = rows.filter((row) =>
      filters.every(([column, value]) =>
        value.startsWith("in.(")
          ? value.slice(4, -1).split(",").includes(String(row[column]))
          : String(row[column]) === value.slice(3),
      ),
    );
    if (method === "PATCH") {
      if (name === "event_source_records") found.forEach((row) => Object.assign(row, body));
      return reply(204, null);
    }
    return reply(200, found.slice(0, 1000));
  };

  return {
    rows,
    requests,
    store,
    fetch,
    refuseLists: () => {
      refuseLists = true;
    },
  };
}

function connect(target: ReturnType<typeof server>): Db {
  const client = createClient("https://server.test", "key", {
    auth: { persistSession: false },
    global: { fetch: target.fetch as never },
  });
  return {
    findSourceRecord: (provider, id) => findSourceRecord(client, provider, id),
    findSourceRecords: (provider, ids) => findSourceRecords(client, provider, ids),
    updateSourceRecord: (id, r) => updateSourceRecord(client, id, r),
    createSourceRecordViaEventRegistry: (r) => createSourceRecordViaEventRegistry(client, r),
    fetchSourceRecordsForEvent: (id) => fetchSourceRecordsForEvent(client, id),
    applyDerivedFields: (id, derived) => applyDerivedFields(client, id, derived),
  };
}

const run = (target: ReturnType<typeof server>, records: RawSourceRecord[]) =>
  ingestChannel({ channel: "emsc", records, skippedCount: 0 }, connect(target));

const many = (count: number) => Array.from({ length: count }, (_, i) => record(i));

describe("reading what the collector already knows", () => {
  it("asks once for ten known earthquakes and writes nothing", async () => {
    const target = server();
    many(10).forEach((r) => target.store(r));

    const summary = await run(target, many(10));

    expect(summary).toMatchObject({ unchanged: 10, created: 0, updated: 0, errors: 0 });
    expect(target.requests).toEqual(["GET event_source_records"]);
  });

  it("asks nothing when the agency lists nothing", async () => {
    const target = server();
    expect(await run(target, [])).toMatchObject({ fetched: 0, errors: 0 });
    expect(target.requests).toEqual([]);
  });

  it("finds all of 1,500 earthquakes, in a few reads", async () => {
    const target = server();
    many(1500).forEach((r) => target.store(r));

    expect(await run(target, many(1500))).toMatchObject({ unchanged: 1500, errors: 0 });
    expect(target.requests).toHaveLength(15);
  });

  it("keeps two agencies with the same id apart", async () => {
    const target = server();
    target.store(record(1, { provider: "usgs", magnitude: 5 }));
    target.store(record(1));

    expect(await run(target, [record(1)])).toMatchObject({ unchanged: 1 });
    const found = await connect(target).findSourceRecords("emsc", [record(1).providerEventId]);
    expect(found.map((stored) => stored.provider)).toEqual(["emsc"]);
  });

  it("still writes a revision, and only that one", async () => {
    const target = server();
    many(5).forEach((r) => target.store(r));
    const revised = many(5).map((r, i) => (i === 3 ? { ...r, magnitude: 4.4 } : r));

    expect(await run(target, revised)).toMatchObject({ unchanged: 4, updated: 1, errors: 0 });
    expect(target.rows.map((row) => row.parsed_magnitude)).toEqual([3, 3, 3, 4.4, 3]);
    expect(await run(target, revised)).toMatchObject({ unchanged: 5, updated: 0 });
  });

  it("still registers a new earthquake among known ones", async () => {
    const target = server();
    many(4).forEach((r) => target.store(r));

    expect(await run(target, many(5))).toMatchObject({ unchanged: 4, created: 1, errors: 0 });
    expect(target.rows).toHaveLength(5);
  });

  it("falls back to single reads when the list is refused, and says so", async () => {
    const target = server();
    many(3).forEach((r) => target.store(r));
    target.refuseLists();

    const summary = await run(target, many(3));

    expect(summary).toMatchObject({ unchanged: 3, created: 0, errors: 0 });
    expect(summary.lookupError).toContain("no lists today");
  });
});

describe("the same earthquake twice in one answer", () => {
  it("a new one is registered once", async () => {
    const target = server();
    expect(await run(target, [record(1), record(1)])).toMatchObject({
      created: 1,
      unchanged: 1,
      errors: 0,
    });
    expect(target.rows).toHaveLength(1);
  });

  it("the second entry is compared with what the first one wrote", async () => {
    const target = server();
    target.store(record(1));
    const revised = record(1, { magnitude: 4.4 });

    expect(await run(target, [revised, revised])).toMatchObject({ updated: 1, unchanged: 1 });
  });

  it("the later entry wins, also when it says the old value again", async () => {
    const target = server();
    target.store(record(1));

    await run(target, [record(1, { magnitude: 4.4 }), record(1)]);

    expect(target.rows[0]?.parsed_magnitude).toBe(3);
  });
});
