/**
 * Many reports on one earthquake, with the real Supabase client and the
 * limits of the live server (`test-server.ts`). Before this, the map of an
 * earthquake stopped changing at about 700 reports.
 */
import { createClient } from "@supabase/supabase-js";

import { encodeGeohash } from "../felt-aggregation/index";
import { aggregateOneEvent, sweep } from "../run";
import { testServer } from "../test-server";
import type { FeltReportRow } from "../types";

const EVENT = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";

type Server = ReturnType<typeof testServer>;

const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function connect(server: Server) {
  return createClient("https://server.test", "key", {
    auth: { persistSession: false },
    global: { fetch: server.fetch as never },
  });
}

/** `count` more people, spread over the whole region, most in a cell of
 * their own. */
function send(server: Server, count: number, eventId = EVENT) {
  const start = server.reports.length;
  for (let i = start; i < start + count; i += 1) {
    const lat = 33.5 + ((i * 37) % 401) / 100;
    const lon = 41.5 + ((i * 61) % 499) / 80;
    server.reports.push({
      report_id: uuid(i),
      device_id: `device-${i}`,
      user_id: uuid(i),
      event_id: eventId,
      created_at: "2026-12-23T10:00:00+00:00",
      cartoon_level: (2 + (i % 4)) as FeltReportRow["cartoon_level"],
      lat,
      lon,
      geohash_p5: encodeGeohash(lat, lon, 5),
    });
  }
}

/** People counted on the map: the newest version of every 4-character cell. */
function onMap(server: Server, eventId = EVENT) {
  const newest = new Map<string, Server["cells"][number]>();
  for (const cell of server.cells) {
    const known = newest.get(cell.geohash);
    if (cell.event_id === eventId && cell.precision === 4 && (known?.version ?? 0) < cell.version) {
      newest.set(cell.geohash, cell);
    }
  }
  return [...newest.values()].reduce((sum, cell) => sum + cell.n_reports, 0);
}

describe("the felt map of one earthquake", () => {
  it.each([999, 1000, 1001, 5000])("counts all of %i reports", async (count) => {
    const server = testServer();
    send(server, count);
    await aggregateOneEvent(connect(server), EVENT);
    expect(onMap(server)).toBe(count);
  });

  it("uses the detailed answers of every report", async () => {
    const server = testServer();
    send(server, 1200);
    for (const report of server.reports) {
      server.details.push({
        felt_report_id: report.report_id,
        situation: "inside",
        felt_answer: "yes",
        others_felt_answer: "most",
        motion_answer: "moderate",
        reaction_answer: "excitement",
        stand_answer: "no",
        shelf_answer: "rattled",
        picture_answer: "no",
        furniture_answer: "no",
        building_damage_level: null,
        damage_typology: null,
        road_damage_level: null,
      });
    }
    await aggregateOneEvent(connect(server), EVENT);
    const detailed = server.cells
      .filter((cell) => cell.precision === 4)
      .reduce((sum, cell) => sum + cell.n_tier2, 0);
    expect(detailed).toBe(1200);
  });

  it("goes on from the stored cells when there are more than 1,000", async () => {
    const server = testServer();
    const client = connect(server);
    for (const count of [1500, 1500, 500]) {
      send(server, count);
      await aggregateOneEvent(client, EVENT);
      server.pass(5);
    }
    expect(new Set(server.cells.map((cell) => cell.geohash)).size).toBeGreaterThan(1000);
    expect(onMap(server)).toBe(3500);
  });

  it("stays at a few dozen requests for 5,000 reports", async () => {
    const server = testServer();
    send(server, 5000);
    await aggregateOneEvent(connect(server), EVENT);
    expect(server.requests.length).toBeLessThan(60);
  });

  it("writes nothing when nothing changed", async () => {
    const server = testServer();
    send(server, 1500);
    await aggregateOneEvent(connect(server), EVENT);
    server.pass(5);
    const before = server.cells.length;
    const result = await aggregateOneEvent(connect(server), EVENT);
    expect(result.cellsWritten).toBe(0);
    expect(server.cells).toHaveLength(before);
  });
});

describe("the run over all earthquakes", () => {
  function sweepServer(due: { event_id: string; signature: string }[]) {
    const server = testServer();
    const calls: { name: string; args: unknown }[] = [];
    server.functions.felt_map_due = (args) => {
      calls.push({ name: "due", args });
      return due;
    };
    server.functions.felt_map_done = (args) => void calls.push({ name: "done", args });
    server.functions.felt_map_ran = (args) => void calls.push({ name: "ran", args });
    return { server, calls };
  }
  const log = () => undefined;

  it("asks the server which earthquakes changed and marks each one done", async () => {
    const { server, calls } = sweepServer([
      { event_id: EVENT, signature: "s1" },
      { event_id: OTHER, signature: "s2" },
    ]);
    send(server, 10);
    send(server, 5, OTHER);
    await sweep(connect(server), 24, log);
    expect(onMap(server)).toBe(10);
    expect(onMap(server, OTHER)).toBe(5);
    expect(calls).toEqual([
      { name: "due", args: { p_since_hours: 24 } },
      { name: "done", args: { p_event_id: EVENT, p_signature: "s1" } },
      { name: "done", args: { p_event_id: OTHER, p_signature: "s2" } },
      { name: "ran", args: { p_failed: 0, p_error: null } },
    ]);
  });

  it("goes on after a failure, reports it, and leaves that earthquake to do", async () => {
    const { server, calls } = sweepServer([
      { event_id: EVENT, signature: "s1" },
      { event_id: OTHER, signature: "s2" },
    ]);
    send(server, 10);
    send(server, 5, OTHER);
    const answer = server.fetch;
    server.fetch = async (input, init) =>
      String(input).includes("felt_reports") && String(input).includes(EVENT)
        ? new Response("down", { status: 500 })
        : answer(input, init);
    await sweep(connect(server), 24, log);
    expect(onMap(server, OTHER)).toBe(5);
    expect(calls.filter((call) => call.name === "done")).toEqual([
      { name: "done", args: { p_event_id: OTHER, p_signature: "s2" } },
    ]);
    expect(calls.at(-1)).toEqual({
      name: "ran",
      args: { p_failed: 1, p_error: expect.stringContaining("fetchReportsForEvent") },
    });
  });

  it("does not mark an earthquake done that was worked out less than a minute ago", async () => {
    const { server, calls } = sweepServer([{ event_id: EVENT, signature: "s1" }]);
    send(server, 10);
    await aggregateOneEvent(connect(server), EVENT);
    send(server, 10);
    await sweep(connect(server), 24, log);
    expect(calls.map((call) => call.name)).toEqual(["due", "ran"]);
  });

  it("still answers when the outcome cannot be stored", async () => {
    const { server } = sweepServer([{ event_id: EVENT, signature: "s1" }]);
    delete server.functions.felt_map_ran;
    send(server, 10);
    await expect(sweep(connect(server), 24, log)).resolves.toHaveLength(1);
  });
});
