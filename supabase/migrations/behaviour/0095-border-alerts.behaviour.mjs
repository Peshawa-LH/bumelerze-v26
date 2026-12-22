// Migration 0095: an earthquake just outside the home box can cause an alert
// when the SHAKEmap rule wants it. Each case runs against the functions as
// they were live (0085) and as 0095 leaves them. The last test compares the
// feed function's copy of the map rule with the database's.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import {
  BORDER_BBOX,
  isWantedForShakemap,
} from "../../functions/ingest-events/border.ts";
import { one, oneLine, readMigration } from "./harness.mjs";
import { alertDatabase, person } from "./harness-alerts.mjs";

const MIGRATION = oneLine(readMigration("0095_border_alerts.sql"));
const REGION = { minLat: 33.0, maxLat: 38.5, minLon: 41.0, maxLon: 48.5 };
const VAN = { lat: 38.91, lon: 43.7259, mag: 5.8 };
const NEAR_VAN = { tier: "m4", lat: 38.3, lon: 43.5 };
const open = [];
after(() => Promise.all(open.map((db) => db.close())));

async function database(changed) {
  const db = await alertDatabase();
  open.push(db);
  if (changed) await db.exec(MIGRATION);
  return db;
}

let serial = 0;
/** As the feed function registers it, `minutes` after it happened. */
async function register(db, { lat, lon, mag }, minutes = 5) {
  serial += 1;
  const row = await one(
    db,
    "select public.upsert_event_from_client('usgs', $1, now() - make_interval(mins => $2), $3, $4, 10, $5, 'mww', 'Test') as id",
    [`us-test-${serial}`, minutes, lat, lon, mag],
  );
  return row.id;
}
const run = (db) => db.query("select public.alert_plan_run()");
const told = async (db, phone) =>
  (
    await db.query(
      "select event_id, status, suppressed_reason as why from public.alert_deliveries where push_subscription_id = $1 order by created_at, magnitude desc",
      [phone],
    )
  ).rows;

test("the M5.8 near Van: never an alert before, an alert now", async () => {
  for (const changed of [false, true]) {
    const db = await database(changed);
    const phone = await person(db, NEAR_VAN);
    const id = await register(db, VAN);
    await run(db);
    const rows = await told(db, phone);
    assert.equal(rows.length, changed ? 1 : 0);
    if (changed) {
      assert.equal(rows[0].event_id, id);
      assert.equal(rows[0].status, "sending");
    }
    const { flag } = await one(
      db,
      "select region_flag as flag from public.events where event_id = $1",
      [id],
    );
    assert.equal(flag, false, "region_flag keeps its meaning");
  }
});

test("each person's own distance and magnitude still decide", async () => {
  const db = await database(true);
  const far = await person(db, { tier: "all", lat: 30.5, lon: 47.8 });
  const m5 = await person(db, { ...NEAR_VAN, tier: "m5" });
  const off = await person(db, { ...NEAR_VAN, tier: "off" });
  await register(db, { ...VAN, mag: 4.4 });
  await run(db);
  for (const phone of [far, m5, off]) assert.deepEqual(await told(db, phone), []);
});

test("the 60-minute limit stays: registered after 71 minutes is too late", async () => {
  const db = await database(true);
  const phone = await person(db, NEAR_VAN);
  await register(db, VAN, 71);
  await run(db);
  assert.deepEqual(await told(db, phone), []);
});

test("an earthquake the map rule does not want causes nothing", async () => {
  const db = await database(true);
  const phone = await person(db, { tier: "all", lat: 40.2, lon: 44.5 });
  // Yerevan, about 190 km north of the box: M4.8 is not wanted, M5.2 is.
  await register(db, { lat: 40.2, lon: 44.5, mag: 4.8 });
  await run(db);
  assert.deepEqual(await told(db, phone), []);
  await register(db, { lat: 40.21, lon: 44.51, mag: 5.2 }, 3);
  await run(db);
  assert.equal((await told(db, phone)).length, 1);
});

test("aftershocks of a border earthquake are held back, as inside the box", async () => {
  const db = await database(true);
  const phone = await person(db, NEAR_VAN);
  await register(db, VAN, 40);
  await run(db);
  await register(db, { lat: 38.87, lon: 43.68, mag: 4.3 }, 4);
  await run(db);
  const rows = await told(db, phone);
  assert.deepEqual(
    rows.map((r) => r.why),
    [null, "aftershock"],
  );
});

test("inside the box nothing changes", async () => {
  const results = [];
  for (const changed of [false, true]) {
    const db = await database(changed);
    const phone = await person(db, { tier: "m3", lat: 36.19, lon: 44.01 });
    await register(db, { lat: 36.4, lon: 44.3, mag: 4.1 });
    await register(db, { lat: 36.4, lon: 44.3, mag: 2.1 }, 3);
    await run(db);
    results.push((await told(db, phone)).map((r) => [r.status, r.why]));
  }
  assert.deepEqual(results[0], [["sending", null]]);
  assert.deepEqual(results[1], results[0]);
});

test("a hidden border earthquake alerts nobody", async () => {
  const db = await database(true);
  const phone = await person(db, NEAR_VAN);
  const id = await register(db, VAN);
  await db.query(
    "insert into public.hidden_events (event_id, reason) values ($1, 'not_real')",
    [id],
  );
  await run(db);
  assert.deepEqual(await told(db, phone), []);
});

test("0095 can run twice", async () => {
  const db = await database(true);
  await db.exec(MIGRATION);
});

test("the feed function and the database agree on which earthquakes are wanted", async () => {
  const db = await database(false);
  const { rows } = await db.query(
    `select la, lo, m, public.shake_worker_wanted(la, lo, m::numeric) as wanted
       from generate_series(26.05, 44.05, 0.25) la,
            generate_series(34.05, 55.05, 0.25) lo,
            unnest(array[4.0, 4.9, 5.0, 6.4, 6.5, 7.5]) m`,
  );
  assert.ok(rows.length > 30000);
  let wanted = 0;
  for (const r of rows) {
    const [lat, lon, mag] = [Number(r.la), Number(r.lo), Number(r.m)];
    assert.equal(
      isWantedForShakemap(REGION, lat, lon, mag),
      r.wanted,
      `${lat} ${lon} M${mag}`,
    );
    if (r.wanted) {
      wanted += 1;
      assert.ok(
        lat >= BORDER_BBOX.minLat &&
          lat <= BORDER_BBOX.maxLat &&
          lon >= BORDER_BBOX.minLon &&
          lon <= BORDER_BBOX.maxLon,
        `the wide request covers ${lat} ${lon} M${mag}`,
      );
    }
  }
  assert.ok(wanted > 5000);
});
