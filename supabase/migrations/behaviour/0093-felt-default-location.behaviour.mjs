// Migration 0093: a felt report sent without any location ("default") is
// kept, and only its own session can name the town later (first-visitor
// walk 2026-12-21, F-1 option A). What must not happen: the server refuses
// such a report; somebody else moves it; a GPS report, a report already
// named, a withdrawn or excluded one, or an old one is moved; a moved
// report keeps more precision than an inserted one; the map is not told.
import assert from "node:assert/strict";
import { test } from "node:test";

import { one, oneLine, readMigration } from "./harness.mjs";
import { refusal } from "./harness-storage.mjs";
import { addEvent, asSession, feltDatabase, sendReport } from "./harness-felt.mjs";

const MIGRATION = oneLine(readMigration("0093_felt_default_location.sql"));

const OWNER = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const DUHOK = { lat: 36.8672345, lon: 42.9887654 };

async function after() {
  const db = await feltDatabase();
  await db.exec(MIGRATION);
  return db;
}

function move(db, uid, reportId, { lat, lon } = DUHOK) {
  return asSession(db, uid, () =>
    db.query("select public.set_felt_report_place($1, $2, $3) as r", [
      reportId,
      lat,
      lon,
    ]),
  );
}

async function row(db, reportId) {
  return one(
    db,
    "select lat, lon, location_quality from public.felt_reports where report_id = $1",
    [reportId],
  );
}

test("before 0093 the server refuses a default report (the reason for the new quality)", async () => {
  const db = await feltDatabase();
  const message = await refusal(() => sendReport(db, OWNER, { quality: "default" }));
  assert.match(message ?? "", /location_quality_check/);
});

test("after 0093 a default report is accepted, and gps and manual still are", async () => {
  const db = await after();
  for (const quality of ["default", "gps", "manual"]) {
    const id = await sendReport(db, OWNER, { quality });
    assert.equal((await row(db, id)).location_quality, quality);
  }
  const message = await refusal(() => sendReport(db, OWNER, { quality: "somewhere" }));
  assert.match(message ?? "", /location_quality_check/);
});

test("the report's own session names the town: it becomes manual, rounded like an insert", async () => {
  const db = await after();
  const id = await sendReport(db, OWNER, { quality: "default" });
  const result = await move(db, OWNER, id);
  assert.deepEqual(result.rows[0].r, { report_id: id, location_quality: "manual" });
  assert.deepEqual(await row(db, id), {
    lat: 36.867,
    lon: 42.989,
    location_quality: "manual",
  });
});

test("naming the town queues the earthquake's felt cells for a refresh", async () => {
  const db = await after();
  const eventId = await addEvent(db);
  const id = await sendReport(db, OWNER, { quality: "default", eventId });
  await move(db, OWNER, id);
  const queued = await one(
    db,
    "select count(*)::int as n from public.felt_cells_refresh where event_id = $1",
    [eventId],
  );
  assert.equal(queued.n, 1);
});

test("somebody else cannot move the report, and nobody without a session can", async () => {
  const db = await after();
  const id = await sendReport(db, OWNER, { quality: "default" });
  assert.match((await refusal(() => move(db, OTHER, id))) ?? "", /not_found/);
  await db.exec("set role anon");
  try {
    const message = await refusal(() =>
      db.query("select public.set_felt_report_place($1, 1, 1)", [id]),
    );
    assert.match(message ?? "", /permission denied/);
  } finally {
    await db.exec("reset role");
  }
  assert.equal((await row(db, id)).location_quality, "default");
});

test("a gps report and a report already named are not moved; a name is given once", async () => {
  const db = await after();
  const gps = await sendReport(db, OWNER, { quality: "gps", lat: 35.5, lon: 45.4 });
  const manual = await sendReport(db, OWNER, { quality: "manual" });
  assert.match((await refusal(() => move(db, OWNER, gps))) ?? "", /not_default/);
  assert.match((await refusal(() => move(db, OWNER, manual))) ?? "", /not_default/);
  const id = await sendReport(db, OWNER, { quality: "default" });
  await move(db, OWNER, id);
  assert.match(
    (await refusal(() => move(db, OWNER, id, { lat: 37, lon: 43 }))) ?? "",
    /not_default/,
  );
  assert.deepEqual(await row(db, gps), { lat: 35.5, lon: 45.4, location_quality: "gps" });
});

test("a withdrawn, excluded or day-old report is not moved", async () => {
  const db = await after();
  const withdrawn = await sendReport(db, OWNER, { quality: "default" });
  const excluded = await sendReport(db, OWNER, { quality: "default" });
  const old = await sendReport(db, OWNER, { quality: "default" });
  await db.query(
    "update public.felt_reports set withdrawn_at = now() where report_id = $1",
    [withdrawn],
  );
  await db.query(
    "update public.felt_reports set excluded_at = now() where report_id = $1",
    [excluded],
  );
  await db.query(
    "update public.felt_reports set submitted_at = now() - interval '25 hours' where report_id = $1",
    [old],
  );
  assert.match((await refusal(() => move(db, OWNER, withdrawn))) ?? "", /not_open/);
  assert.match((await refusal(() => move(db, OWNER, excluded))) ?? "", /not_open/);
  assert.match((await refusal(() => move(db, OWNER, old))) ?? "", /too_late/);
});

test("a point off the globe is refused", async () => {
  const db = await after();
  const id = await sendReport(db, OWNER, { quality: "default" });
  for (const point of [
    { lat: 91, lon: 44 },
    { lat: 36, lon: 181 },
    { lat: Number.NaN, lon: 44 },
  ]) {
    assert.match((await refusal(() => move(db, OWNER, id, point))) ?? "", /invalid/);
  }
  assert.equal((await row(db, id)).location_quality, "default");
});

test("the migration can be pasted twice", async () => {
  const db = await after();
  await db.exec(MIGRATION);
  const id = await sendReport(db, OWNER, { quality: "default" });
  await move(db, OWNER, id);
  assert.equal((await row(db, id)).location_quality, "manual");
});
