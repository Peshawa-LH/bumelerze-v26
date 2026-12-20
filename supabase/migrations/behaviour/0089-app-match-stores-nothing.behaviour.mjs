// Migration 0089: a record sent from an app never adds to, or changes, an
// earthquake that already exists. Replays the two attacks of the status check
// of 2026-12-15 (S-01, S-02) against the functions as they were (0077, 0085)
// and as 0089 leaves them.
import assert from "node:assert/strict";
import { test } from "node:test";

import { asApp, freshDatabase, one, oneLine, readMigration, slice } from "./harness.mjs";

const FILE = "0089_app_match_stores_nothing.sql";
const BEFORE =
  slice(
    "0077_events_and_public_data.sql",
    "create or replace function public.upsert_event_from_client(",
    "-- A5. The SHAKEmap worker needs a verified source",
  ) +
  slice(
    "0085_hidden_earthquakes.sql",
    "create or replace function public.event_provider_ids(p_event_id uuid)",
    "-- 7. What phones read",
  );

const T0 = "2026-12-01T10:00:00Z";
const CALL =
  "select public.upsert_event_from_client($1, $2, $3::timestamptz, $4, $5, 10, $6, $7, $8) as id";

async function register(db, a) {
  const row = await one(db, CALL, [
    a.provider ?? "emsc",
    a.id,
    a.time ?? T0,
    a.lat ?? 35.5,
    a.lon ?? 45.4,
    a.mag ?? 4.4,
    a.magType ?? "ML",
    a.place ?? "Near Slemani",
  ]);
  return row.id;
}

async function records(db, eventId) {
  const result = await db.query(
    "select provider_event_id as id, verified_at is not null as verified from public.event_source_records where event_id = $1 order by provider_event_id",
    [eventId],
  );
  return result.rows;
}

async function providerIds(db, eventId) {
  return (await one(db, "select public.event_provider_ids($1) as ids", [eventId])).ids;
}

async function hide(db, eventId, reason = "not_real", kept = null) {
  await db.query("insert into public.hidden_events values ($1, $2, $3)", [
    eventId,
    reason,
    kept,
  ]);
}

async function before() {
  const db = await freshDatabase();
  await db.exec(BEFORE);
  return db;
}

async function after() {
  const db = await before();
  await db.exec(readMigration(FILE));
  return db;
}

test("before 0089: an app's call ties a foreign agency id to a hidden earthquake (S-01)", async () => {
  const db = await before();
  const hidden = await register(db, { id: "emsc-H" });
  await hide(db, hidden);
  const answer = await asApp(db, () =>
    register(db, { provider: "usgs", id: "us-REAL-NEW" }),
  );
  assert.equal(answer, hidden);
  assert.deepEqual(await records(db, hidden), [
    { id: "emsc-H", verified: true },
    { id: "us-REAL-NEW", verified: false },
  ]);
  assert.deepEqual(await providerIds(db, hidden), ["emsc-H", "us-REAL-NEW"]);
});

test("before 0089: an app's call puts an unverified Mw record on a real earthquake (S-02)", async () => {
  const db = await before();
  const real = await register(db, { id: "emsc-E", mag: 4.4, magType: "ML" });
  await asApp(db, () =>
    register(db, { provider: "usgs", id: "made-up", mag: 5.9, magType: "Mw" }),
  );
  assert.deepEqual(await records(db, real), [
    { id: "emsc-E", verified: true },
    { id: "made-up", verified: false },
  ]);
});

test("0089: the file runs twice, and its one-line form runs twice", async () => {
  const db = await before();
  const sql = readMigration(FILE);
  await db.exec(sql);
  await db.exec(sql);
  await db.exec(oneLine(sql));
  await db.exec(oneLine(sql));
});

test("0089: an app's call that matches an earthquake answers with its id and stores nothing", async () => {
  const db = await after();
  const real = await register(db, { id: "emsc-E", mag: 4.4, magType: "ML" });
  const elections = (await one(db, "select count(*)::int as n from public.election_log"))
    .n;
  const answer = await asApp(db, () =>
    register(db, { provider: "usgs", id: "made-up", mag: 5.9, magType: "Mw" }),
  );
  assert.equal(answer, real);
  assert.deepEqual(await records(db, real), [{ id: "emsc-E", verified: true }]);
  assert.equal(
    (await one(db, "select count(*)::int as n from public.election_log")).n,
    elections,
  );
  assert.equal((await one(db, "select count(*)::int as n from public.events")).n, 1);
});

test("0089: a hidden earthquake takes no id from an app, and its list shows verified ids only", async () => {
  const db = await before();
  const hidden = await register(db, { id: "emsc-H" });
  await hide(db, hidden);
  await asApp(db, () => register(db, { provider: "usgs", id: "us-OLD-ATTACK" }));
  await db.exec(readMigration(FILE));
  const answer = await asApp(db, () =>
    register(db, { provider: "usgs", id: "us-REAL-NEW" }),
  );
  assert.equal(answer, hidden);
  assert.deepEqual(await records(db, hidden), [
    { id: "emsc-H", verified: true },
    { id: "us-OLD-ATTACK", verified: false },
  ]);
  assert.deepEqual(await providerIds(db, hidden), ["emsc-H"]);
});

test("0089: an app's match prefers the earthquake that is not hidden, and a hidden duplicate answers with the kept one", async () => {
  const db = await after();
  const kept = await register(db, { id: "emsc-K", time: "2026-12-01T10:00:10Z" });
  const duplicate = await register(db, {
    provider: "manual",
    id: "dup",
    time: "2026-12-01T09:59:40Z",
  });
  assert.notEqual(kept, duplicate);
  await hide(db, duplicate, "duplicate", kept);
  // 10:00:00 is nearer to neither by much; both are within 16 s of 09:59:55.
  const both = await asApp(db, () =>
    register(db, { provider: "usgs", id: "a", time: "2026-12-01T09:59:55Z" }),
  );
  assert.equal(both, kept);
  // Only the hidden duplicate is within 16 s of 09:59:30.
  const onlyHidden = await asApp(db, () =>
    register(db, { provider: "usgs", id: "b", time: "2026-12-01T09:59:30Z" }),
  );
  assert.equal(onlyHidden, kept);
  assert.equal(
    (await one(db, "select count(*)::int as n from public.event_source_records")).n,
    2,
  );
});

test("0089: an app's call that matches nothing still creates an unconfirmed earthquake", async () => {
  const db = await after();
  const created = await asApp(db, () =>
    register(db, { provider: "usgs", id: "us-WORLD", lat: 10, lon: 120 }),
  );
  const row = await one(
    db,
    "select status, region_flag from public.events where event_id = $1",
    [created],
  );
  assert.deepEqual(row, { status: "unconfirmed", region_flag: false });
  assert.deepEqual(await records(db, created), [{ id: "us-WORLD", verified: false }]);
  assert.deepEqual(await providerIds(db, created), []);
  const again = await asApp(db, () =>
    register(db, { provider: "usgs", id: "us-WORLD", lat: 10, lon: 120 }),
  );
  assert.equal(again, created);
  // The server reading the same record verifies it.
  assert.equal(
    await register(db, { provider: "usgs", id: "us-WORLD", lat: 10, lon: 120 }),
    created,
  );
  assert.deepEqual(await records(db, created), [{ id: "us-WORLD", verified: true }]);
  assert.deepEqual(await providerIds(db, created), ["us-WORLD"]);
});

test("0089: a server call still stores its verified record on a match and re-runs the election", async () => {
  const db = await after();
  const real = await register(db, { id: "emsc-E" });
  const answer = await register(db, { provider: "usgs", id: "us-E" });
  assert.equal(answer, real);
  assert.deepEqual(await records(db, real), [
    { id: "emsc-E", verified: true },
    { id: "us-E", verified: true },
  ]);
  assert.equal(
    (await one(db, "select count(*)::int as n from public.election_log")).n,
    1,
  );
});

test("0089: a rejected record is left out of the id list", async () => {
  const db = await after();
  const real = await register(db, { id: "emsc-E" });
  await register(db, { provider: "usgs", id: "us-E" });
  await db.exec(
    "update public.event_source_records set review_status = 'deleted' where provider_event_id = 'us-E'",
  );
  assert.deepEqual(await providerIds(db, real), ["emsc-E"]);
});

test("0089: the checks on an app's call are unchanged", async () => {
  const db = await after();
  await assert.rejects(
    asApp(db, () => register(db, { provider: "manual", id: "x" })),
    /is not accepted from clients/,
  );
  await assert.rejects(
    asApp(db, () =>
      register(db, {
        provider: "usgs",
        id: "y",
        lat: 10,
        lon: 120,
        place: "see http://x.example",
      }),
    ),
    /place must be plain text/,
  );
  const grants = await one(
    db,
    `select has_function_privilege('anon', p.oid, 'execute') as anon,
            has_function_privilege('authenticated', p.oid, 'execute') as authenticated
       from pg_proc p where p.proname = 'upsert_event_from_client'`,
  );
  assert.deepEqual(grants, { anon: false, authenticated: true });
});

test("0089: the final check refuses a database that still has the old functions", async () => {
  const db = await before();
  const sql = readMigration(FILE);
  const check = sql.slice(sql.indexOf("do $$"));
  await assert.rejects(db.exec(check), /0089: not in place/);
});
