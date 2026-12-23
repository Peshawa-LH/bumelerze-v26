// Migration 0099: the felt map with many reports. Runs the real SQL with
// small stand-ins for the felt tables, pg_net and pg_cron.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { one, oneLine, readMigration, slice } from "./harness.mjs";
import { admin, opsDatabase } from "./harness-ops.mjs";

const MIGRATION = oneLine(readMigration("0099_felt_map_many_reports.sql"));
const open = [];
after(() => Promise.all(open.map((db) => db.close())));

const EXTRA = `
alter table public.felt_reports
  add column if not exists cartoon_level smallint not null default 4,
  add column if not exists lat double precision not null default 36.2,
  add column if not exists lon double precision not null default 44.0,
  add column if not exists location_quality text not null default 'gps',
  add column if not exists geohash_p5 text not null default 'tq0ab',
  add column if not exists submitted_at timestamptz not null default now(),
  add column if not exists restored_at timestamptz;
create table public.felt_report_details (
  detail_id uuid primary key default gen_random_uuid(),
  felt_report_id uuid not null unique references public.felt_reports (report_id),
  felt_answer text
);
create table public.felt_cells (
  event_id uuid not null references public.events (event_id) on delete cascade,
  geohash text not null, precision smallint not null, n_reports integer not null,
  version integer not null, computed_at timestamptz not null default now(),
  primary key (event_id, geohash, version)
);
`;

async function database({ migrated = true } = {}) {
  const db = await opsDatabase();
  open.push(db);
  await db.exec(EXTRA);
  await db.exec(
    slice(
      "0086_felt_report_review.sql",
      "create or replace function public.assign_unassigned_felt_reports()",
      "-- ",
    ).replace("public, extensions", "public"),
  );
  if (migrated) {
    await db.exec(MIGRATION);
  }
  return db;
}

async function event(db, { ago = "10 minutes", lat = 36.2, lon = 44.0, verified = true } = {}) {
  const { event_id: id } = await one(
    db,
    `insert into public.events (origin_time, lat, lon, magnitude)
     values (now() - '${ago}'::interval, ${lat}, ${lon}, 5) returning event_id`,
  );
  await db.exec(`insert into public.event_source_records (event_id, provider, provider_event_id)
    values ('${id}', 'emsc', '${id}')`);
  if (!verified) {
    await db.exec(`alter table public.event_source_records disable trigger user;
      update public.event_source_records set verified_at = null where event_id = '${id}';
      alter table public.event_source_records enable trigger user;`);
  }
  return id;
}

async function report(db, { eventId = null, ago = "5 minutes", device = null, lat = 36.2, lon = 44.0, quality = "gps" } = {}) {
  return (
    await one(
      db,
      `insert into public.felt_reports (event_id, device_id, user_id, created_at, submitted_at, lat, lon, location_quality)
       values ($1, coalesce($2, gen_random_uuid()::text), gen_random_uuid(), now() - $3::interval, now() - $3::interval, $4, $5, $6)
       returning report_id`,
      [eventId, device, ago, lat, lon, quality],
    )
  ).report_id;
}

const due = async (db, hours = 24) =>
  (await db.query("select * from public.felt_map_due($1) order by event_id", [hours])).rows;
const done = (db, row) =>
  db.query("select public.felt_map_done($1, $2)", [row.event_id, row.signature]);
const check = async (db) => (await one(db, "select public.ops_check_felt_map() as r")).r;
const warnings = async (db) =>
  (await db.query("select * from public.ops_alerts where kind = 'felt_map' order by opened_at")).rows;
const age = (db, by) =>
  db.exec(`update public.felt_map_state set last_ok_at = last_ok_at - interval '${by}',
    created_at = created_at - interval '${by}'`);

test("an earthquake is due once, until its reports change", async () => {
  const db = await database();
  const quake = await event(db);
  const first = await report(db, { eventId: quake });
  let [row] = await due(db);
  assert.equal(row.event_id, quake);
  assert.equal((await due(db)).length, 1, "asking does not mark it done");
  await done(db, row);
  assert.deepEqual(await due(db), []);

  const changes = {
    "a new report": () => report(db, { eventId: quake }),
    "detailed answers": () =>
      db.exec(`insert into public.felt_report_details (felt_report_id, felt_answer) values ('${first}', 'yes')`),
    "changed answers": () => db.exec("update public.felt_report_details set felt_answer = 'no'"),
    "a corrected place": () => db.exec(`update public.felt_reports set lat = 36.3 where report_id = '${first}'`),
    "a withdrawn report": () =>
      db.exec(`update public.felt_reports set withdrawn_at = now() where report_id = '${first}'`),
    "a restored report": () =>
      db.exec(`update public.felt_reports set withdrawn_at = null, restored_at = now() where report_id = '${first}'`),
    "a report not counted": () =>
      db.exec(`update public.felt_reports set excluded_at = now() where report_id = '${first}'`),
  };
  for (const [name, change] of Object.entries(changes)) {
    await change();
    [row] = await due(db);
    assert.ok(row, name);
    await done(db, row);
    assert.deepEqual(await due(db), [], `${name}: done`);
  }
});

test("a report matched later makes its earthquake due", async () => {
  const db = await database();
  const quake = await event(db);
  await report(db, { eventId: quake });
  await done(db, (await due(db))[0]);
  const late = await report(db, { ago: "20 minutes" });
  await db.exec(`update public.felt_reports set event_id = '${quake}' where report_id = '${late}'`);
  assert.equal((await due(db)).length, 1);
});

test("a change during the work is not lost", async () => {
  const db = await database();
  const quake = await event(db);
  await report(db, { eventId: quake });
  const [row] = await due(db);
  await report(db, { eventId: quake });
  await done(db, row);
  assert.equal((await due(db)).length, 1);
});

test("only earthquakes with a report in the window are due", async () => {
  const db = await database();
  await report(db, { eventId: await event(db, { ago: "3 days" }), ago: "3 days" });
  await report(db);
  assert.deepEqual(await due(db, 24), []);
  assert.equal((await due(db, 100)).length, 1);
});

test("an old report withdrawn, restored or not counted now makes its map due", async () => {
  for (const column of ["withdrawn_at", "restored_at", "excluded_at"]) {
    const db = await database();
    const quake = await event(db, { ago: "3 days" });
    const id = await report(db, { eventId: quake, ago: "3 days" });
    assert.deepEqual(await due(db), []);
    await db.exec(`update public.felt_reports set ${column} = now() where report_id = '${id}'`);
    assert.equal((await due(db)).length, 1, column);
  }
});

test("a report without a place does not make the map work", async () => {
  const db = await database();
  const quake = await event(db);
  await report(db, { eventId: quake });
  await done(db, (await due(db))[0]);
  await report(db, { eventId: quake, quality: "default" });
  assert.deepEqual(await due(db), []);
});

test("the latest version of every cell of one earthquake", async () => {
  const db = await database();
  const quake = await event(db);
  const other = await event(db);
  await db.exec(`insert into public.felt_cells (event_id, geohash, precision, n_reports, version) values
    ('${quake}', 'tq0a', 4, 1, 1), ('${quake}', 'tq0a', 4, 7, 12), ('${quake}', 'tq0a', 4, 3, 2),
    ('${quake}', 'tq0ab', 5, 5, 1), ('${other}', 'tq0a', 4, 99, 40)`);
  const { rows } = await db.query(
    "select geohash, version, n_reports from public.felt_cells_latest($1) order by geohash",
    [quake],
  );
  assert.deepEqual(rows, [
    { geohash: "tq0a", version: 12, n_reports: 7 },
    { geohash: "tq0ab", version: 1, n_reports: 5 },
  ]);
});

test("one warning when the map has not worked for 20 minutes, closed by the next good run", async () => {
  const db = await database();
  await admin(db);
  await db.query("select public.felt_map_ran(0, null)");
  await age(db, "19 minutes");
  assert.equal((await check(db)).late, false);
  await db.query("select public.felt_map_ran(1, 'fetchDetailsForReports: Bad Request')");
  await age(db, "2 minutes");
  assert.deepEqual(await check(db), { late: true, pushed: 1 });
  assert.deepEqual(await check(db), { late: true, pushed: 0 });
  const [warning, ...more] = await warnings(db);
  assert.deepEqual(more, []);
  assert.match(warning.message, /felt map.*Bad Request/);
  await db.query("select public.felt_map_ran(0, null)");
  assert.equal((await check(db)).late, false);
  assert.ok((await warnings(db))[0].closed_at);
});

test("a job that never answers is noticed too", async () => {
  const db = await database();
  assert.equal((await check(db)).late, false);
  await age(db, "21 minutes");
  assert.equal((await check(db)).late, true);
});

test("a long error is stored short", async () => {
  const db = await database();
  await db.query("select public.felt_map_ran(3, $1)", ["x".repeat(5000)]);
  await age(db, "30 minutes");
  await check(db);
  assert.equal((await warnings(db)).length, 1);
});

test("the app cannot call any of it", async () => {
  const db = await database();
  for (const call of [
    "felt_map_due(24)",
    `felt_map_done(gen_random_uuid(), 'x')`,
    "felt_map_ran(0, null)",
    "felt_cells_latest(gen_random_uuid())",
    "ops_check_felt_map()",
  ]) {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query(`select public.${call}`), /permission denied/, `${role} ${call}`);
      await db.exec("reset role");
    }
  }
});

test("matching gives exactly the same result as before", async () => {
  const results = [];
  for (const migrated of [false, true]) {
    const db = await database({ migrated });
    const quakes = {
      near: await event(db, { ago: "40 minutes" }),
      later: await event(db, { ago: "25 minutes", lat: 36.4 }),
      far: await event(db, { ago: "25 minutes", lat: 30, lon: 50 }),
      unchecked: await event(db, { ago: "12 minutes", verified: false }),
    };
    const names = Object.fromEntries(Object.entries(quakes).map(([name, id]) => [id, name]));
    const moments = ["41 minutes", "40 minutes", "39 minutes", "26 minutes", "25 minutes", "20 minutes", "10 minutes", "9 minutes 59 seconds", "1 minute", "50 hours"];
    const sent = [];
    for (const ago of moments) {
      sent.push([ago, await report(db, { ago })]);
    }
    sent.push(["same device a", await report(db, { ago: "20 minutes", device: "d1" })]);
    sent.push(["same device b", await report(db, { ago: "19 minutes", device: "d1" })]);
    sent.push(["far", await report(db, { ago: "20 minutes", lat: 30, lon: 50 })]);
    const { n } = await one(db, "select public.assign_unassigned_felt_reports() as n");
    const got = {};
    for (const [name, id] of sent) {
      const row = await one(db, `select event_id from public.felt_reports where report_id = '${id}'`);
      got[name] = row.event_id ? names[row.event_id] : null;
    }
    const pair = [got["same device a"], got["same device b"]].filter(Boolean);
    delete got["same device a"];
    delete got["same device b"];
    results.push({ n, got, pair });
  }
  assert.deepEqual(results[1], results[0]);
  assert.equal(results[1].got["40 minutes"], "near");
  assert.equal(results[1].got["10 minutes"], "later");
  assert.equal(results[1].got["41 minutes"], null);
  assert.equal(results[1].got.far, "far");
});

test("the file can be run twice", async () => {
  const db = await database();
  await db.query("select public.felt_map_ran(0, null)");
  await db.exec(MIGRATION);
  assert.ok((await one(db, "select last_ok_at from public.felt_map_state")).last_ok_at);
  const { rows } = await db.query("select schedule from cron.job where jobname = 'ops_check_felt_map'");
  assert.equal(rows.length, 1);
});
