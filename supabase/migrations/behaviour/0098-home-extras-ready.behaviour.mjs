// Migration 0098: the prepared Home answer. Runs the real tables and
// functions of 0084, 0085 and 0089, then the migration itself.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { freshDatabase, one, oneLine, readMigration, slice } from "./harness.mjs";

const MIGRATION = oneLine(readMigration("0098_home_extras_ready.sql"));
const LIVE = slice(
  "0085_hidden_earthquakes.sql",
  "create or replace function public.home_extras()",
  "$$;",
).concat("$$;");
const open = [];
after(() => Promise.all(open.map((db) => db.close())));

async function before() {
  const db = await freshDatabase();
  open.push(db);
  await db.exec(`
    drop table public.hidden_events;
    create schema auth;
    create table auth.users (id uuid primary key);
    alter table public.events add column updated_at timestamptz not null default now();
    create schema cron;
    create table cron.job (jobname text primary key, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as
      $$ insert into cron.job values (n, s, c); select 1::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as
      $$ delete from cron.job where jobname = n; select true $$;`);
  await db.exec(
    slice(
      "0084_home_screen_tools.sql",
      "create table if not exists public.home_notices",
      "-- 3. The permission",
    ),
  );
  await db.exec(
    slice(
      "0084_home_screen_tools.sql",
      "create or replace function public.home_event_json",
      "create or replace function public.home_extras",
    ),
  );
  await db.exec(
    slice(
      "0085_hidden_earthquakes.sql",
      "create table if not exists public.hidden_events",
      "-- 2. What a hide moved",
    ),
  );
  await db.exec(
    slice(
      "0089_app_match_stores_nothing.sql",
      "create or replace function public.event_provider_ids",
      "revoke all on function public.event_provider_ids",
    ),
  );
  await db.exec(LIVE);
  await db.exec("grant execute on function public.home_extras() to anon, authenticated;");
  return db;
}

async function database() {
  const db = await before();
  await db.exec(MIGRATION);
  return db;
}

async function earthquake(db, id) {
  const { event_id: event } = await one(
    db,
    `insert into public.events (origin_time, lat, lon, magnitude, bumelerze_id)
     values (now() - interval '1 hour', 36, 44, 4.2, $1) returning event_id`,
    [`bml-${id}`],
  );
  await db.query(
    `insert into public.event_source_records (event_id, provider, provider_event_id, verified_at)
     values ($1, 'emsc', $2, now())`,
    [event, id],
  );
  return event;
}

const notice = (db, text = "Hello", starts = "0 minutes") =>
  one(
    db,
    `insert into public.home_notices (text_en, starts_at, ends_at)
     values ($1, now() + $2::interval, now() + interval '1 day') returning notice_id`,
    [text, starts],
  );
const extras = async (db) => (await one(db, "select public.home_extras() as x")).x;
const built = async (db) => (await one(db, "select public.home_extras_build() as x")).x;
const refresh = (db) => db.exec("select public.home_extras_refresh()");

test("gives exactly the answer from before, empty and with everything set", async () => {
  const old = await before();
  const now = await database();
  assert.deepEqual(await extras(now), await extras(old));
  assert.deepEqual(await extras(now), { notice: null, pins: [], hidden: [] });

  await notice(old);
  const kept = await earthquake(old, "kept");
  const second = await earthquake(old, "second");
  await old.query(
    "insert into public.home_pins (event_id, ends_at) values ($1, now() + interval '1 day')",
    [kept],
  );
  await old.query(
    "insert into public.hidden_events (event_id, reason, kept_event_id) values ($1, 'duplicate', $2)",
    [second, kept],
  );
  const earlier = await extras(old);
  assert.equal(earlier.pins.length, 1);
  assert.equal(earlier.hidden[0].kept.bumelerze_id, "bml-kept");
  // The migration on a database that already holds rows, pasted twice.
  await old.exec(MIGRATION);
  await old.exec(MIGRATION);
  assert.deepEqual(await extras(old), earlier);
  assert.equal((await one(old, "select count(*)::int as n from cron.job")).n, 1);
});

test("a message, a chosen and a hidden earthquake show at once, and go at once", async () => {
  const db = await database();
  const { notice_id: id } = await notice(db);
  assert.equal((await extras(db)).notice.texts.en, "Hello");
  await db.query(
    "update public.home_notices set removed_at = now() where notice_id = $1",
    [id],
  );
  assert.equal((await extras(db)).notice, null);

  const event = await earthquake(db, "one");
  await db.query(
    "insert into public.home_pins (event_id, ends_at) values ($1, now() + interval '1 day')",
    [event],
  );
  assert.equal((await extras(db)).pins[0].bumelerze_id, "bml-one");
  await db.query(
    "insert into public.hidden_events (event_id, reason) values ($1, 'not_real')",
    [event],
  );
  const hidden = await extras(db);
  assert.deepEqual(hidden.pins, []);
  assert.deepEqual(hidden.hidden[0].provider_ids, ["one"]);
  await db.query("delete from public.hidden_events where event_id = $1", [event]);
  assert.equal((await extras(db)).pins.length, 1);
  await db.query("update public.home_pins set removed_at = now() where event_id = $1", [
    event,
  ]);
  assert.deepEqual((await extras(db)).pins, []);
});

test("a change that is rolled back does not show", async () => {
  const db = await database();
  await db.exec("begin");
  await notice(db);
  assert.notEqual((await extras(db)).notice, null);
  await db.exec("rollback");
  assert.equal((await extras(db)).notice, null);
});

test("the prepared answer is handed out, and the job brings later changes", async () => {
  const db = await database();
  const event = await earthquake(db, "one");
  await db.query(
    "insert into public.home_pins (event_id, ends_at) values ($1, now() + interval '1 day')",
    [event],
  );
  await db.query("update public.events set magnitude = 5.1 where event_id = $1", [event]);
  assert.equal(Number((await extras(db)).pins[0].magnitude), 4.2);
  const job = await one(
    db,
    "select schedule, command from cron.job where jobname = 'home_extras_refresh'",
  );
  assert.equal(job.schedule, "* * * * *");
  await db.exec(job.command);
  assert.equal(Number((await extras(db)).pins[0].magnitude), 5.1);
});

test("a message for later shows after its start time, by the job", async () => {
  const db = await database();
  const { notice_id: id } = await notice(db, "Later", "10 minutes");
  assert.equal((await extras(db)).notice, null);
  await db.exec(
    "alter table public.home_notices disable trigger home_notices_refresh_home",
  );
  await db.query(
    "update public.home_notices set starts_at = now() - interval '1 second' where notice_id = $1",
    [id],
  );
  assert.equal((await extras(db)).notice, null);
  await refresh(db);
  assert.equal((await extras(db)).notice.texts.en, "Later");
});

test("when the job has stopped for 10 minutes, or nothing is prepared, it is worked out as before", async () => {
  const db = await database();
  const event = await earthquake(db, "one");
  await db.query(
    "insert into public.home_pins (event_id, ends_at) values ($1, now() + interval '1 day')",
    [event],
  );
  await db.query("update public.events set magnitude = 5.1 where event_id = $1", [event]);
  await db.exec(
    "update public.home_extras_ready set built_at = now() - interval '9 minutes'",
  );
  assert.equal(Number((await extras(db)).pins[0].magnitude), 4.2);
  await db.exec(
    "update public.home_extras_ready set built_at = now() - interval '11 minutes'",
  );
  assert.equal(Number((await extras(db)).pins[0].magnitude), 5.1);
  // The job runs again: the prepared answer is used from then on.
  await refresh(db);
  await db.query("update public.events set magnitude = 5.3 where event_id = $1", [event]);
  assert.equal(Number((await extras(db)).pins[0].magnitude), 5.1);
  await db.exec("delete from public.home_extras_ready");
  assert.deepEqual(await extras(db), await built(db));
  await refresh(db);
  assert.equal(
    (await one(db, "select count(*)::int as n from public.home_extras_ready")).n,
    1,
  );
});

test("a failure while preparing never blocks the admin, and the old answer is dropped", async () => {
  const db = await database();
  await db.exec(`
    create function public.fail() returns trigger language plpgsql as $$ begin
      if new.built_at <> '-infinity' then raise exception 'no'; end if; return new; end $$;
    create trigger fail before insert or update on public.home_extras_ready
      for each row execute function public.fail();`);
  await notice(db);
  assert.equal((await extras(db)).notice.texts.en, "Hello");
});

test("the app can ask for the answer, and for nothing else", async () => {
  const db = await database();
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`set role ${role}`);
    assert.deepEqual(await extras(db), { notice: null, pins: [], hidden: [] });
    for (const sql of [
      "select * from public.home_extras_ready",
      "select public.home_extras_build()",
      "select public.home_extras_refresh()",
    ]) {
      await assert.rejects(db.query(sql), /permission denied/);
    }
    await db.exec("reset role");
  }
});

test("works in a read-only request, as the app asks it", async () => {
  const db = await database();
  await db.exec("begin read only");
  assert.deepEqual(await extras(db), { notice: null, pins: [], hidden: [] });
  await db.exec("rollback");
});
