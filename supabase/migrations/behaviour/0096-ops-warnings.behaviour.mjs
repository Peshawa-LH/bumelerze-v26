// Migration 0096: warnings about the SHAKEmap worker that are hard to miss.
// Runs the real SQL with small stand-ins for Vault, pg_net and pg_cron.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { one, oneLine, readMigration } from "./harness.mjs";
import { TOKEN, admin, opsDatabase, pass } from "./harness-ops.mjs";

const MIGRATION = oneLine(readMigration("0096_ops_warnings.sql"));
const open = [];
after(() => Promise.all(open.map((db) => db.close())));

async function database(changed = true) {
  const db = await opsDatabase();
  open.push(db);
  if (changed) await db.exec(MIGRATION);
  return db;
}
const check = async (db) => (await one(db, "select public.ops_check_warnings() as r")).r;
const dispatch = async (db) =>
  (await one(db, "select public.dispatch_shake_worker() as r")).r;
const state = (db) => one(db, "select * from public.worker_dispatch_state where id = 1");
const pushes = async (db) =>
  Number(
    (
      await one(
        db,
        "select count(*) as n from public.alert_deliveries where kind = 'ops'",
      )
    ).n,
  );
const warnings = async (db) =>
  (
    await db.query(
      "select kind, message, details from public.ops_alerts where closed_at is null order by kind",
    )
  ).rows;
const ends = (db, days) =>
  db.query(
    "update public.worker_dispatch_state set token_expires_at = now() + make_interval(hours => $1) where id = 1",
    [Math.round(days * 24)],
  );
const saveToken = (db, age = "0") =>
  db.query(
    `insert into vault.decrypted_secrets values ('github_dispatch_token', $1, now() - $2::interval)
     on conflict (name) do update set updated_at = excluded.updated_at`,
    [TOKEN, age],
  );
const answer = (db, status, expires) =>
  db.query(
    `insert into net._http_response (id, status_code, headers, content)
     select max(id), $1, $2::jsonb, '' from net.sent`,
    [
      status,
      JSON.stringify(
        expires ? { "GitHub-Authentication-Token-Expiration": expires } : {},
      ),
    ],
  );
/** A quake the map rule wants, registered `hours` ago. */
async function quake(db, hours, { lat = 36.2, lon = 44.0, mag = 3.1 } = {}) {
  const row = await one(
    db,
    `insert into public.events (origin_time, lat, lon, depth_km, magnitude, created_at, updated_at)
     values (now() - make_interval(hours => $1), $2, $3, 10, $4,
             now() - make_interval(hours => $1), now() - make_interval(hours => $1)) returning event_id as id`,
    [hours, lat, lon, mag],
  );
  return row.id;
}

test("the end date comes from GitHub's answer; the token is stored nowhere", async () => {
  const db = await database();
  await saveToken(db);
  assert.equal(await dispatch(db), "dispatched");
  await answer(db, 204, "2027-12-20 23:00:00 UTC");
  assert.equal(await dispatch(db), "idle");
  const s = await state(db);
  assert.equal(new Date(s.token_expires_at).toISOString(), "2027-12-20T23:00:00.000Z");
  assert.equal(s.last_outcome, "ok");
  assert.ok(!JSON.stringify(s).includes(TOKEN));
  assert.ok(!JSON.stringify(await warnings(db)).includes(TOKEN));
});

test("a refused start keeps the known date; an answer without a date clears it", async () => {
  const db = await database();
  await saveToken(db);
  await dispatch(db);
  await ends(db, 5);
  await answer(db, 401);
  await dispatch(db);
  assert.equal((await state(db)).last_outcome, "failed");
  assert.ok((await state(db)).token_expires_at);
  await pass(db, 1);
  await dispatch(db);
  await answer(db, 204);
  await dispatch(db);
  assert.equal((await state(db)).token_expires_at, null);
});

test("the reminder: one push at 30, 7 and 1 days, then every 12 hours", async () => {
  const db = await database();
  await admin(db);
  await ends(db, 31);
  await check(db);
  assert.deepEqual(await warnings(db), []);
  await ends(db, 29.5);
  await check(db);
  assert.equal((await warnings(db))[0].kind, "github_token");
  assert.equal(await pushes(db), 1);
  for (let i = 0; i < 6; i += 1) {
    await pass(db, 24);
    await check(db);
  }
  assert.equal(await pushes(db), 1, "no daily push at 30 days");
  await ends(db, 6.5);
  await check(db);
  await pass(db, 24);
  await check(db);
  assert.equal(await pushes(db), 2);
  await ends(db, 0.9);
  await check(db);
  assert.equal(await pushes(db), 3);
  await pass(db, 11);
  await check(db);
  assert.equal(await pushes(db), 3);
  await pass(db, 2);
  await check(db);
  assert.equal(await pushes(db), 4, "the last day repeats");
  await ends(db, 365);
  await check(db);
  assert.deepEqual(await warnings(db), []);
});

test("a reminder held back by the one-an-hour rule is sent later", async () => {
  const db = await database();
  await admin(db);
  await db.query("select public.ops_notify_admins()");
  await ends(db, 20);
  await check(db);
  assert.equal(await pushes(db), 1);
  await pass(db, 2);
  await check(db);
  assert.equal(await pushes(db), 2);
});

test("an open warning pushes again every 12 hours: once before, repeatedly now", async () => {
  const db = await database();
  await admin(db);
  await db.query(
    "update public.feed_heartbeats set last_ok_at = now() - interval '3 days' where provider = 'usgs'",
  );
  for (let i = 0; i < 4; i += 1) {
    await db.query("select public.ops_check_feeds()");
    await check(db);
    await pass(db, 12.25);
  }
  assert.equal(await pushes(db), 4);
  await db.query("update public.feed_heartbeats set last_ok_at = now()");
  await db.query("select public.ops_check_feeds()");
  await check(db);
  assert.equal(await pushes(db), 4, "nothing once it is closed");
});

test("maps missing: after 2 hours, only for earthquakes that should have one", async () => {
  const db = await database();
  await admin(db);
  const id = await quake(db, 1);
  await check(db);
  assert.deepEqual(await warnings(db), []);

  await quake(db, 5, { lat: 20, lon: 100, mag: 6 });
  await quake(db, 24 * 15);
  const hidden = await quake(db, 5);
  await db.query(
    "insert into public.hidden_events (event_id, reason) values ($1, 'not_real')",
    [hidden],
  );
  await db.query("update public.events set status = 'possible' where event_id = $1", [
    await quake(db, 5),
  ]);
  const mapped = await quake(db, 5);
  await db.query("insert into public.shakemap_products (event_id) values ($1)", [mapped]);
  const changedNow = await quake(db, 5);
  await db.query("update public.events set updated_at = now() where event_id = $1", [
    changedNow,
  ]);
  await check(db);
  assert.deepEqual(await warnings(db), []);

  await db.query(
    "update public.events set created_at = now() - interval '3 hours', updated_at = now() - interval '3 hours' where event_id = $1",
    [id],
  );
  assert.equal((await check(db)).maps_overdue, 1);
  assert.equal((await warnings(db))[0].kind, "maps_missing");
  assert.equal(await pushes(db), 1);

  await db.query("insert into public.shakemap_products (event_id) values ($1)", [id]);
  await check(db);
  assert.deepEqual(await warnings(db), []);
});

test("a new token is tried within a minute, whatever failed before", async () => {
  for (const changed of [false, true]) {
    const db = await database(changed);
    await saveToken(db, "3 days");
    await db.query("select public.request_shake_worker('new quake')");
    await dispatch(db);
    await answer(db, 401);
    await dispatch(db);
    await db.query("update public.worker_dispatch_state set failures = 8");
    assert.equal(await dispatch(db), "throttled");
    await saveToken(db);
    assert.equal(await dispatch(db), changed ? "dispatched" : "throttled");
    if (changed) {
      await answer(db, 401);
      await dispatch(db);
      assert.equal(await dispatch(db), "throttled", "a second bad token does not loop");
    }
  }
});

test("no start without a reason: an unchanged token stays idle", async () => {
  const db = await database();
  await saveToken(db);
  await dispatch(db);
  await answer(db, 204, "2027-12-20 23:00:00 UTC");
  await dispatch(db);
  await pass(db, 5);
  assert.equal(await dispatch(db), "idle");
  assert.equal(Number((await one(db, "select count(*) as n from net.sent")).n), 1);
});

test("a failure to queue the push never loses the warning", async () => {
  const db = await database();
  await quake(db, 5);
  await db.exec(
    "create or replace function public.ops_notify_admins() returns integer language plpgsql as $$ begin raise exception 'down'; end $$",
  );
  assert.equal((await check(db)).pushed, -1);
  assert.equal((await warnings(db))[0].kind, "maps_missing");
});

test("the admin home gets the date and the count; nobody else can read them", async () => {
  const db = await database();
  const { user } = await admin(db);
  await ends(db, 20);
  await quake(db, 5);
  await db.exec(`set test.uid = '${user}'`);
  const { r } = await one(db, "select public.admin_source_status() as r");
  assert.equal(r.shake_worker.maps_overdue, 1);
  assert.ok(r.shake_worker.token_expires_at);
  assert.ok(!JSON.stringify(r).includes(TOKEN));
  await db.exec("set test.uid = ''");
  await assert.rejects(
    () => db.query("select public.admin_source_status()"),
    /not_allowed/,
  );
});

test("0096 can run twice and keeps one schedule", async () => {
  const db = await database();
  await db.exec(MIGRATION);
  assert.equal(
    Number(
      (
        await one(
          db,
          "select count(*) as n from cron.job where jobname = 'ops_check_warnings'",
        )
      ).n,
    ),
    1,
  );
});
