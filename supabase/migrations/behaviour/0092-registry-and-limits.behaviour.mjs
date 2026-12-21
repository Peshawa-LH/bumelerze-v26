// Migration 0092: a rejected agency id can be registered again; busy time
// counts people; a smaller budget per session (status check 2026-12-15: the
// part of S-01 that 0089 left, S-07, S-08). Each case runs against the
// functions as they were live (0071, 0086, 0089) and as 0092 leaves them.
import assert from "node:assert/strict";
import { test } from "node:test";

import { one, oneLine, readMigration } from "./harness.mjs";
import { refusal } from "./harness-storage.mjs";
import { asSession, nextMinute, registryDatabase } from "./harness-registry.mjs";

const FILE = "0092_registry_and_limits.sql";
const MIGRATION = oneLine(readMigration(FILE));

const GUEST = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const HONEST = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const CALL =
  "select public.upsert_event_from_client($1, $2, $3::timestamptz, $4, $5, 10, $6, 'mb', $7) as id";
// A world earthquake: far from the region, so the feed never reads it.
const REAL = {
  id: "us7000abcd",
  time: "2026-12-20T03:00:00Z",
  lat: 36.1,
  lon: 140.2,
  mag: 6.1,
  place: "Off Honshu",
};
const FORGED = {
  ...REAL,
  time: "2026-12-20T05:30:00Z",
  lat: -20,
  lon: -70,
  mag: 3.0,
  place: "Somewhere else",
};

async function before() {
  return registryDatabase();
}

async function after() {
  const db = await registryDatabase();
  await db.exec(MIGRATION);
  return db;
}

function register(db, uid, a) {
  return asSession(
    db,
    uid,
    async () =>
      (
        await one(db, CALL, [
          a.provider ?? "usgs",
          a.id,
          a.time,
          a.lat,
          a.lon,
          a.mag,
          a.place,
        ])
      ).id,
  );
}

/** What the engine does when the agency does not know the record's values. */
async function engineRejects(db, eventId) {
  const record = await one(
    db,
    "select source_record_id from public.event_source_records where event_id = $1",
    [eventId],
  );
  return (
    await one(db, "select public.apply_source_verification($1, false) as r", [
      record.source_record_id,
    ])
  ).r;
}

async function engineVerifies(db, eventId) {
  const record = await one(
    db,
    "select source_record_id from public.event_source_records where event_id = $1",
    [eventId],
  );
  return (
    await one(db, "select public.apply_source_verification($1, true) as r", [
      record.source_record_id,
    ])
  ).r;
}

const event = (db, id) =>
  one(
    db,
    "select status, review_status, magnitude::float as mag, lat, place from public.events where event_id = $1",
    [id],
  );
const record = (db, id) =>
  one(
    db,
    "select review_status, verified_at is null as unverified, parsed_magnitude::float as mag, created_at > now() - interval '1 minute' as fresh from public.event_source_records where event_id = $1",
    [id],
  );

async function poisoned(db) {
  const id = await register(db, GUEST, FORGED);
  await db.query(
    "update public.event_source_records set created_at = now() - interval '3 hours'",
  );
  assert.equal(await engineRejects(db, id), "rejected_event");
  return id;
}

test("before: once rejected, a world earthquake's id answers with the dead earthquake for good", async () => {
  const db = await before();
  const dead = await poisoned(db);
  const answer = await register(db, HONEST, REAL);
  assert.equal(answer, dead);
  assert.deepEqual(await event(db, dead), {
    status: "unconfirmed",
    review_status: "deleted",
    mag: 3,
    lat: -20,
    place: "Somewhere else",
  });
});

test("the honest call re-opens the rejected record and its earthquake in place, and the engine can confirm it", async () => {
  const db = await after();
  const dead = await poisoned(db);
  const answer = await register(db, HONEST, REAL);
  assert.equal(answer, dead, "same earthquake, same ids");
  assert.deepEqual(await event(db, dead), {
    status: "unconfirmed",
    review_status: "automatic",
    mag: 6.1,
    lat: 36.1,
    place: "Off Honshu",
  });
  assert.deepEqual(await record(db, dead), {
    review_status: "automatic",
    unverified: true,
    mag: 6.1,
    fresh: true,
  });
  assert.equal(Number((await one(db, "select count(*) as n from public.events")).n), 1);
  assert.equal(await engineVerifies(db, dead), "verified");
  assert.equal((await event(db, dead)).status, "published");
});

test("a rejected id whose values match a live earthquake answers with it and stores nothing", async () => {
  const db = await after();
  const dead = await poisoned(db);
  await db.query(
    "insert into public.events (origin_time, lat, lon, magnitude, status) values ($1, $2, $3, $4, 'published')",
    [REAL.time, REAL.lat, REAL.lon, REAL.mag],
  );
  const live = (
    await one(db, "select event_id from public.events where event_id <> $1", [dead])
  ).event_id;
  assert.equal(await register(db, HONEST, REAL), live);
  assert.equal((await record(db, dead)).review_status, "deleted");
  assert.equal((await event(db, dead)).review_status, "deleted");
});

test("a dead earthquake is never the answer to a match", async () => {
  const db = await after();
  const dead = await poisoned(db);
  // a new id whose values sit right on the dead earthquake
  const other = await register(db, HONEST, { ...FORGED, id: "us7000wxyz" });
  assert.notEqual(other, dead);
  assert.equal((await event(db, other)).status, "unconfirmed");
});

test("a live record still answers as before and an app cannot change it", async () => {
  const db = await after();
  const first = await register(db, GUEST, FORGED);
  assert.equal(await register(db, HONEST, REAL), first);
  assert.deepEqual(await event(db, first), {
    status: "unconfirmed",
    review_status: "automatic",
    mag: 3,
    lat: -20,
    place: "Somewhere else",
  });
});

test("a rejected record on an earthquake that still has live records is refused, not re-opened", async () => {
  const db = await after();
  const dead = await poisoned(db);
  await db.query(
    "insert into public.event_source_records (event_id, provider, provider_event_id, parsed_origin_time, parsed_lat, parsed_lon, parsed_magnitude, verified_at) values ($1, 'emsc', '20261220_0000001', $2, 0, 0, 5, now())",
    [dead, REAL.time],
  );
  assert.match(
    await refusal(() => register(db, HONEST, REAL)),
    /provider id was rejected/,
  );
});

test("server calls are unchanged: the feed and the engine still get the earthquake the id belongs to", async () => {
  const db = await after();
  const dead = await poisoned(db);
  const answer = (
    await one(db, CALL, [
      "usgs",
      REAL.id,
      REAL.time,
      REAL.lat,
      REAL.lon,
      REAL.mag,
      REAL.place,
    ])
  ).id;
  assert.equal(answer, dead);
  assert.equal((await record(db, dead)).review_status, "deleted");
});

test("before: 120 registrations an hour from one session", async () => {
  const db = await before();
  for (let n = 0; n < 31; n += 1) {
    if (n > 0 && n % 20 === 0) await nextMinute(db);
    await register(db, GUEST, { ...FORGED, id: `us7000x${n}`, lat: -20 + n, lon: -70 });
  }
});

test("30 registrations an hour per session; the next is refused, another session goes on; a re-opening counts", async () => {
  const db = await after();
  const dead = await poisoned(db);
  for (let n = 1; n < 30; n += 1) {
    if (n % 20 === 0) await nextMinute(db);
    await register(db, GUEST, { ...FORGED, id: `us7000x${n}`, lat: -20 + n, lon: -70 });
  }
  assert.match(
    await refusal(() =>
      register(db, GUEST, { ...FORGED, id: "us7000x99", lat: 60, lon: 10 }),
    ),
    /rate_limited/,
  );
  await nextMinute(db);
  for (let n = 0; n < 29; n += 1) {
    if (n > 0 && n % 20 === 0) await nextMinute(db);
    await register(db, HONEST, { ...FORGED, id: `us7000y${n}`, lat: -50 + n, lon: 20 });
  }
  assert.equal(
    await register(db, HONEST, REAL),
    dead,
    "the 30th of this session is the re-opening",
  );
  assert.match(
    await refusal(() =>
      register(db, HONEST, { ...FORGED, id: "us7000y99", lat: 60, lon: 30 }),
    ),
    /rate_limited/,
  );
});

const GUEST_DEVICES = (n) => Array.from({ length: n }, (_, i) => `device-${i}`);

async function feltRows(db, eventId, rows) {
  for (const row of rows) {
    await db.query(
      "insert into public.felt_reports (event_id, user_id, device_id, created_at) values ($1, $2, $3, now())",
      [eventId, row.user ?? null, row.device],
    );
  }
}

async function recentEvent(db, status) {
  return (
    await one(
      db,
      "insert into public.events (origin_time, lat, lon, magnitude, status, region_flag, bumelerze_id, place) values (now() - interval '5 minutes', 36, 44, 3.5, $1, true, 'bml2026-x', 'Hawler') returning event_id",
      [status],
    )
  ).event_id;
}

const busy = async (db) => (await one(db, "select public.surge_state() as s")).s;

test("before: one guest with made-up devices switches busy time on, even on an unconfirmed earthquake", async () => {
  const db = await before();
  const id = await recentEvent(db, "unconfirmed");
  await feltRows(
    db,
    id,
    GUEST_DEVICES(60).map((device) => ({ user: GUEST, device })),
  );
  const state = await busy(db);
  assert.equal(state.active, true);
  assert.equal(state.reason, "felt");
});

test("an unconfirmed earthquake never switches busy time on, however many people", async () => {
  const db = await after();
  const unconfirmed = await recentEvent(db, "unconfirmed");
  await feltRows(
    db,
    unconfirmed,
    GUEST_DEVICES(60).map((device) => ({ device: `person-${device}` })),
  );
  assert.equal((await busy(db)).active, false);
});

test("busy time counts people on published earthquakes", async () => {
  const db = await after();
  const unconfirmed = await recentEvent(db, "unconfirmed");
  await feltRows(
    db,
    unconfirmed,
    GUEST_DEVICES(60).map((device) => ({ user: GUEST, device })),
  );
  assert.equal((await busy(db)).active, false);

  const published = await recentEvent(db, "published");
  await feltRows(
    db,
    published,
    GUEST_DEVICES(60).map((device) => ({ user: GUEST, device })),
  );
  assert.equal((await busy(db)).active, false, "one person, 60 rows");

  // 49 more people (installs without an account), one of them twice
  await feltRows(db, published, [
    ...GUEST_DEVICES(49).map((device) => ({ device: `other-${device}` })),
    { device: "other-device-0" },
  ]);
  const state = await busy(db);
  assert.equal(state.active, true);
  assert.equal(state.reason, "felt");
  assert.equal(state.reports, 50);
});

test("the three functions are the live ones with only the planned changes", async () => {
  const strip = (text) => text.replace(/\s+/g, " ").trim();
  const body = (file, start, end) => {
    const sql = readMigration(file);
    const from = sql.indexOf(start);
    return strip(sql.slice(from, sql.indexOf(end, from) + end.length));
  };
  const upsert = (file) =>
    body(
      file,
      "create or replace function public.upsert_event_from_client(",
      "$function$;",
    );
  const surge = (file) =>
    body(file, "create or replace function public.surge_state()", "$$;");
  const removeAll = (text, parts) =>
    parts.reduce((t, part) => t.replace(strip(part), ""), text);

  const newUpsert = upsert(FILE);
  const reopen = newUpsert.slice(
    newUpsert.indexOf("if v_client and v_record_id is not null then"),
    newUpsert.indexOf("v_bml_id := public.allocate_bumelerze_id("),
  );
  assert.equal(
    strip(
      removeAll(newUpsert, [
        reopen,
        "v_record_id uuid; v_record_status text;",
        "and (not v_client or e.review_status <> 'deleted')",
      ])
        .replace(
          "select esr.event_id, esr.source_record_id, esr.review_status into v_event_id, v_record_id, v_record_status",
          "select esr.event_id into v_event_id",
        )
        .replace(
          "if v_event_id is not null and not (v_client and v_record_status = 'deleted') then",
          "if v_event_id is not null then",
        ),
    ),
    upsert("0089_app_match_stores_nothing.sql"),
  );

  const people = "count(distinct coalesce(fr.user_id::text, fr.device_id))";
  assert.equal(
    surge(FILE)
      .replace(`${people}::integer as n`, "count(*)::integer as n")
      .replace(
        `having ${people} >= 50 order by ${people} desc`,
        "having count(*) >= 50 order by count(*) desc",
      )
      .replace(
        "and e.status = 'published' and e.review_status <> 'deleted' and fr.withdrawn_at",
        "and e.review_status <> 'deleted' and fr.withdrawn_at",
      ),
    surge("0086_felt_report_review.sql"),
  );
});

test("the paste runs twice, and its final check names what is missing", async () => {
  const db = await after();
  await db.exec(MIGRATION);
  const check = MIGRATION.slice(MIGRATION.lastIndexOf("do $$ declare v_missing"));
  await db.exec(check);
  await db.exec(
    "alter table public.event_source_records disable trigger source_records_client_rate_limit; grant execute on function public.take_event_registration() to authenticated",
  );
  const message = await refusal(() => db.exec(check));
  assert.match(message, /0092: not in place/);
  for (const part of ["registration trigger", "grants"]) {
    assert.ok(message.includes(part), part);
  }
});
