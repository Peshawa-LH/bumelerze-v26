// Migration 0097: the reserve copy of the regional list. Runs the real SQL
// with small stand-ins for Storage, pg_net and pg_cron.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { one, oneLine, readMigration } from "./harness.mjs";
import { admin, opsDatabase } from "./harness-ops.mjs";

const MIGRATION = oneLine(readMigration("0097_reserve_list.sql"));
const open = [];
after(() => Promise.all(open.map((db) => db.close())));

const EXTRA = `
create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
);
alter table public.event_source_records add column if not exists provider_updated_at timestamptz;
alter table public.event_source_records add column if not exists updated_at timestamptz not null default now();
`;

async function database() {
  const db = await opsDatabase();
  open.push(db);
  await db.exec(EXTRA);
  await db.exec(MIGRATION);
  return db;
}

async function record(db, id, over = {}) {
  const r = {
    provider: "emsc",
    ago: "2 days",
    lat: 36.2,
    lon: 44.0,
    mag: 3.4,
    verified: true,
    status: "automatic",
    ...over,
  };
  const { event_id: event } = await one(
    db,
    `insert into public.events (origin_time, lat, lon, magnitude)
     values (now() - '${r.ago}'::interval, ${r.lat}, ${r.lon}, ${r.mag ?? 3}) returning event_id`,
  );
  await db.query(
    `insert into public.event_source_records
       (event_id, provider, provider_event_id, parsed_origin_time, parsed_lat, parsed_lon,
        parsed_depth_km, parsed_magnitude, parsed_mag_type, parsed_place, verified_at,
        review_status, provider_updated_at, updated_at)
     values ($1, $2, $3, now() - $4::interval, $5, $6, 10, $7, 'ml', 'Erbil', $8, $9, now(), now() - interval '1 minute')`,
    [
      event,
      r.provider,
      id,
      r.ago,
      r.lat,
      r.lon,
      r.mag,
      r.verified ? new Date() : null,
      r.status,
    ],
  );
  if (!r.verified) {
    // As an app's own record: the server stamp would mark this one checked.
    await db.exec(`alter table public.event_source_records disable trigger user;
      update public.event_source_records set verified_at = null where provider_event_id = '${id}';
      alter table public.event_source_records enable trigger user;`);
  }
}
const build = async (db) => (await one(db, "select public.reserve_list_build() as r")).r;
const written = (db, builtAt) =>
  db.query("select public.reserve_list_written($1)", [builtAt]);
const check = async (db) =>
  (await one(db, "select public.ops_check_reserve_list() as r")).r;
const age = (db, by) =>
  db.exec(`update public.reserve_list_state set
    built_at = built_at - interval '${by}', written_at = written_at - interval '${by}',
    created_at = created_at - interval '${by}'`);
const ids = (list, provider) => list.parts[provider].rows.map((row) => row[0]);

test("the list holds each agency's checked records in the app's box and window", async () => {
  const db = await database();
  await record(db, "new", { ago: "1 hour" });
  await record(db, "old", { ago: "179 days" });
  await record(db, "us1", { provider: "usgs" });
  await record(db, "too-old", { ago: "181 days" });
  await record(db, "outside", { lat: 39.1 });
  await record(db, "not-checked", { verified: false });
  await record(db, "withdrawn", { status: "deleted" });
  await record(db, "no-magnitude", { mag: null });
  await record(db, "isc1", { provider: "isc" });
  await db.exec(`update public.feed_heartbeats set last_ok_at = null where provider = 'geofon';
    update public.feed_heartbeats set last_ok_at = to_timestamp(1797000000) where provider = 'emsc'`);
  const list = await build(db);
  assert.equal(list.v, 1);
  assert.deepEqual(ids(list, "emsc"), ["new", "old"]);
  assert.deepEqual(ids(list, "usgs"), ["us1"]);
  assert.deepEqual(ids(list, "geofon"), []);
  assert.deepEqual(Object.keys(list.parts).sort(), ["emsc", "geofon", "usgs"]);
  assert.equal(list.parts.emsc.checkedAt, 1797000000000);
  assert.equal(list.parts.geofon.checkedAt, null);
  const row = list.parts.emsc.rows[0];
  assert.equal(row.length, 9);
  assert.deepEqual(row.slice(2, 8), [36.2, 44, 10, 3.4, "ml", "Erbil"]);
  assert.ok(Math.abs(row[1] - (Date.now() - 3_600_000)) < 60_000);
});

test("no new file while nothing changed; a changed record or 10 minutes make one", async () => {
  const db = await database();
  await record(db, "a");
  await written(db, (await build(db)).builtAt);
  assert.equal(await build(db), null);
  await db.exec(
    "update public.event_source_records set parsed_magnitude = 3.9, updated_at = clock_timestamp()",
  );
  const second = await build(db);
  assert.equal(second.parts.emsc.rows[0][5], 3.9);
  await written(db, second.builtAt);
  assert.equal(await build(db), null);
  await db.exec(
    "update public.event_source_records set updated_at = now() - interval '1 day'",
  );
  await age(db, "9 minutes");
  assert.equal(await build(db), null);
  await age(db, "2 minutes");
  assert.ok(await build(db));
});

test("a file that was not uploaded is offered again", async () => {
  const db = await database();
  await record(db, "a");
  assert.ok(await build(db));
  assert.ok(await build(db));
});

test("an hour without a file opens one warning with one push; the next file closes it", async () => {
  const db = await database();
  await admin(db);
  assert.deepEqual(await check(db), { late: false, pushed: 0 });
  await age(db, "61 minutes");
  assert.deepEqual(await check(db), { late: true, pushed: 1 });
  assert.deepEqual(await check(db), { late: true, pushed: 0 });
  const count =
    "select count(*)::int as n from public.ops_alerts where kind = 'reserve_list' and closed_at is null";
  assert.equal((await one(db, count)).n, 1);
  await written(db, Date.now());
  assert.deepEqual(await check(db), { late: false, pushed: 0 });
  assert.equal((await one(db, count)).n, 0);
});

test("the app cannot call the functions or read the state; running twice is safe", async () => {
  const db = await database();
  await db.exec(MIGRATION);
  for (const role of ["anon", "authenticated"]) {
    for (const sql of [
      "select public.reserve_list_build()",
      "select public.reserve_list_written(1)",
      "select public.ops_check_reserve_list()",
      "select * from public.reserve_list_state",
    ]) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query(sql), /permission denied/);
      await db.exec("reset role");
    }
  }
  const bucket = await one(db, "select * from storage.buckets where id = 'public-lists'");
  assert.equal(bucket.public, true);
  assert.deepEqual(bucket.allowed_mime_types, ["application/json"]);
});
