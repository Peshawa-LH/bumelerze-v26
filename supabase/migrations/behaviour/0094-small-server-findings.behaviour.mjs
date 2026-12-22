// Migration 0094 (status check 2026-12-15, S-06, S-10, S-11). What must not
// happen: an earthquake the team removed is still served; a duplicate or an
// ordinary one disappears with it; the comment stays inside the answers; a
// person who changes the device id for every report gets no warning.
import assert from "node:assert/strict";
import { test } from "node:test";

import { one, oneLine, readMigration, slice } from "./harness.mjs";
import { asSession } from "./harness-felt.mjs";
import { findingsDatabase, publicReads } from "./harness-findings.mjs";

const MIGRATION = oneLine(readMigration("0094_small_server_findings.sql"));
const ANA = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const BEN = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const SHOWN = {
  events: 1, events_with_sources: 1, source_records: 1, shakemaps: 1, felt_cells: 1,
  felt_cells_public: 1, hub_people: 1, hub_comments: 1, hub_featured: 1, towns: 1, timeline: 1,
};
const GONE = Object.fromEntries(Object.keys(SHOWN).map((key) => [key, 0]));

/** The live rules before 0094; the database closes with its test. */
async function database(t) {
  const db = await findingsDatabase();
  t.after(() => db.close());
  return db;
}

/** An earthquake with something behind every public read. */
async function quake(db) {
  const { event_id: id } = await one(
    db,
    "insert into public.events (origin_time, lat, lon, magnitude, hub_featured) values (now() - interval '1 hour', 36.2, 44, 4.5, true) returning event_id",
  );
  await db.query("insert into public.event_source_records (event_id, provider, provider_event_id) values ($1, 'usgs', $2)", [id, id]);
  await db.query("insert into public.shakemap_products (event_id) values ($1)", [id]);
  await db.query("insert into public.felt_cells (event_id, geohash, n_reports) values ($1, 'tp8qn', 4)", [id]);
  await db.query("insert into public.event_comments (event_id) values ($1)", [id]);
  await report(db, { user: BEN, device: `d-${id}`, event: id });
  return id;
}

async function report(db, { user, device, event = null, ago = "10 minutes", withdrawn = false }) {
  const row = await one(
    db,
    `insert into public.felt_reports (device_id, user_id, event_id, lat, lon, created_at, submitted_at, withdrawn_at)
     values ($1, $2, $3, 36.19, 44.01, now() - $4::interval, now() - $4::interval, case when $5 then now() end) returning report_id`,
    [device, user, event, ago, withdrawn],
  );
  return row.report_id;
}

async function warned(db, devices = null) {
  const result = await db.query(
    "select report_id from public.felt_review_set($1) where 'repeat' = any (warnings)",
    [devices],
  );
  return new Set(result.rows.map((row) => row.report_id));
}

test("S-06: a removed earthquake leaves every public read, an ordinary one and a duplicate stay, and it comes back", async (t) => {
  const db = await database(t);
  const ids = {};
  for (const key of ["plain", "kept", "duplicate", "notReal", "other"]) ids[key] = await quake(db);
  await db.query(
    `insert into public.hidden_events values ($1, 'duplicate', $2), ($3, 'not_real', null), ($4, 'other', null)`,
    [ids.duplicate, ids.kept, ids.notReal, ids.other],
  );
  // before: the finding
  assert.deepEqual(await publicReads(db, ids.notReal), SHOWN);
  await db.exec(MIGRATION);
  assert.deepEqual(await publicReads(db, ids.notReal), GONE);
  assert.deepEqual(await publicReads(db, ids.other), GONE);
  for (const key of ["plain", "kept", "duplicate"]) {
    assert.deepEqual(await publicReads(db, ids[key]), SHOWN, key);
  }
  await db.query("delete from public.hidden_events where event_id = $1", [ids.notReal]);
  assert.deepEqual(await publicReads(db, ids.notReal), SHOWN);
});

test("S-06: with nothing hidden everything is served, and the older rules still hold", async (t) => {
  const db = await database(t);
  const id = await quake(db);
  await db.exec(MIGRATION);
  assert.deepEqual(await publicReads(db, id), SHOWN);
  await db.query("update public.events set status = 'unconfirmed' where event_id = $1", [id]);
  await db.query("update public.event_source_records set review_status = 'deleted' where event_id = $1", [id]);
  await db.query("insert into public.felt_cells (event_id, geohash, n_reports, version) values ($1, 'tp8qn', 2, 2)", [id]);
  const reads = await publicReads(db, id);
  assert.deepEqual(
    [reads.events, reads.source_records, reads.felt_cells, reads.felt_cells_public],
    [0, 0, 0, 0],
  );
});

test("S-06: the list itself stays closed, and server rights still read a removed earthquake", async (t) => {
  const db = await database(t);
  const id = await quake(db);
  await db.exec(MIGRATION);
  await db.query("insert into public.hidden_events values ($1, 'not_real', null)", [id]);
  await db.exec("set role anon");
  await assert.rejects(db.query("select * from public.hidden_events"), /permission denied/);
  await db.exec("reset role");
  assert.equal((await one(db, "select count(*)::int as n from public.events where event_id = $1", [id])).n, 1);
});

test("S-06: a felt report naming a removed earthquake is kept and only loses its link", async (t) => {
  const db = await database(t);
  await db.exec(MIGRATION);
  await db.exec(
    slice("0086_felt_report_review.sql", "create or replace function public.felt_reports_server_times()", "-- 6. Warnings"),
  );
  await db.exec("create trigger t before insert on public.felt_reports for each row execute function public.felt_reports_server_times()");
  const id = await quake(db);
  await db.query("insert into public.hidden_events values ($1, 'not_real', null)", [id]);
  await asSession(db, ANA, () =>
    db.query("insert into public.felt_reports (device_id, user_id, event_id, lat, lon) values ('phone-a', $1, $2, 36.19, 44.01)", [ANA, id]),
  );
  const row = await one(db, "select event_id from public.felt_reports where user_id = $1", [ANA]);
  assert.equal(row.event_id, null);
});

test("S-10: the comment never stays in the answers: send, retry, update, and rows from before", async (t) => {
  const db = await database(t);
  const id = await report(db, { user: ANA, device: "phone-a" });
  const send = (answers) =>
    asSession(db, ANA, () =>
      db.query("select public.submit_felt_report_details($1, null, $2)", [
        id,
        { situation: "inside", raw_answers: answers },
      ]),
    );
  const stored = async () => (await one(db, "select raw_answers as r from public.felt_report_details where felt_report_id = $1", [id])).r;
  await send({ felt: "yes", comment: "my words" });
  assert.equal((await stored()).comment, "my words"); // before: the finding
  await db.exec(MIGRATION);
  assert.deepEqual(await stored(), { felt: "yes" });
  await send({ felt: "no", comment: "again" }); // a queue retry replaces the row
  assert.deepEqual(await stored(), { felt: "no" });
  await db.query("update public.felt_report_details set raw_answers = $1", [{ felt: "yes", comment: "x" }]);
  assert.deepEqual(await stored(), { felt: "yes" });
  await db.query("delete from public.felt_report_details");
  await send({ felt: "yes", comment: null, shelf: "rattled" });
  assert.deepEqual(await stored(), { felt: "yes", shelf: "rattled" });
  // answers of an unexpected shape are kept, not refused
  await db.query(`update public.felt_report_details set raw_answers = '"text"'`);
  assert.deepEqual(await stored(), "text");
});

test("S-11: three reports in a day under three device ids are one person's", async (t) => {
  const db = await database(t);
  const ids = [];
  for (const [i, ago] of ["20 hours", "10 hours", "1 hour"].entries()) {
    ids.push(await report(db, { user: ANA, device: `fake-${i}`, ago }));
  }
  const alone = await report(db, { user: BEN, device: "ben" });
  assert.equal((await warned(db)).size, 0); // before: the finding
  await db.exec(MIGRATION);
  assert.deepEqual(await warned(db), new Set(ids));
  // a list page names only the phones on it: the person's other phones count
  assert.ok((await warned(db, ["fake-2"])).has(ids[2]));
  assert.ok((await warned(db, ["fake-0"])).has(ids[0]));
  assert.ok((await warned(db, ["fake-1"])).has(ids[1]));
  assert.ok(!(await warned(db, ["ben"])).has(alone));
});

test("S-11: two reports for one earthquake under two device ids, any age apart", async (t) => {
  const db = await database(t);
  await db.exec(MIGRATION);
  const event = await quake(db);
  const first = await report(db, { user: ANA, device: "one", event, ago: "9 days" });
  const second = await report(db, { user: ANA, device: "two", event, ago: "1 day" });
  assert.deepEqual(await warned(db), new Set([first, second]));
  assert.ok((await warned(db, ["two"])).has(second));
});

test("S-11: the phone rule stays: one phone, three guest sessions", async (t) => {
  const db = await database(t);
  await db.exec(MIGRATION);
  const people = [ANA, BEN, "cccccccc-3333-4333-8333-cccccccccccc"];
  const ids = [];
  for (const user of people) ids.push(await report(db, { user, device: "shared" }));
  assert.deepEqual(await warned(db), new Set(ids));
  assert.deepEqual(await warned(db, ["shared"]), new Set(ids));
});

test("S-11: no warning for two in a day, three over two days, or old rows without a session", async (t) => {
  const db = await database(t);
  await db.exec(MIGRATION);
  await report(db, { user: ANA, device: "a1", ago: "20 hours" });
  await report(db, { user: ANA, device: "a2", ago: "1 hour" });
  await report(db, { user: BEN, device: "b1", ago: "49 hours" });
  await report(db, { user: BEN, device: "b2", ago: "24 hours" });
  await report(db, { user: BEN, device: "b3", ago: "10 minutes" });
  for (const device of ["old-1", "old-2", "old-3"]) await report(db, { user: null, device });
  assert.equal((await warned(db)).size, 0);
});

test("only the server calls the review set; the migration can be pasted twice", async (t) => {
  const db = await database(t);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION);
  for (const role of ["anon", "authenticated"]) {
    const row = await one(db, `select has_function_privilege('${role}', 'public.felt_review_set(text[])', 'execute') as review,
      has_function_privilege('${role}', 'public.felt_details_drop_comment()', 'execute') as dropper`);
    assert.deepEqual(row, { review: false, dropper: false });
  }
});
