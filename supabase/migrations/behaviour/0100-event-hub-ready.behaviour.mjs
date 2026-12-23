// Migration 0100: the earthquake page's felt numbers are prepared once a
// minute for busy earthquakes. Runs the real SQL on the stand-ins of 0094.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { one, oneLine, readMigration } from "./harness.mjs";
import { findingsDatabase } from "./harness-findings.mjs";

const MIGRATION = oneLine(readMigration("0100_event_hub_ready.sql"));
const open = [];
after(() => Promise.all(open.map((db) => db.close())));

const CRON = `
create schema if not exists cron;
create table if not exists cron.job (jobid bigserial, jobname text, schedule text, command text);
create or replace function cron.schedule(n text, s text, c text) returns bigint language sql as
  $$ insert into cron.job (jobname, schedule, command) values (n, s, c) returning jobid $$;
create or replace function cron.unschedule(n text) returns boolean language sql as
  $$ with gone as (delete from cron.job where jobname = n returning 1) select exists (select 1 from gone) $$;
`;

async function database() {
  const db = await findingsDatabase();
  open.push(db);
  await db.exec(CRON);
  await db.exec(oneLine(readMigration("0094_small_server_findings.sql")));
  await db.exec(`insert into public.felt_towns values ('slemani', 35.56, 45.43), ('duhok', 36.87, 42.99)`);
  await db.exec(MIGRATION);
  return db;
}

async function event(db) {
  return (
    await one(
      db,
      `insert into public.events (origin_time, lat, lon, magnitude, status)
       values (now() - interval '3 hours', 36.2, 44.0, 5, 'published') returning event_id`,
    )
  ).event_id;
}

/** `count` people around the three towns, over the last two hours. */
const people = (db, id, count, ago = "0 hours") =>
  db.exec(`insert into public.felt_reports (event_id, device_id, user_id, cartoon_level, lat, lon, created_at, submitted_at)
    select '${id}', gen_random_uuid()::text, case when g % 3 = 0 then null else gen_random_uuid() end, 1 + g % 6,
           case g % 5 when 0 then 35.56 when 1 then 36.87 else 36.19 end,
           case g % 5 when 0 then 45.43 when 1 then 42.99 else 44.01 end,
           now() - g * interval '1 minute' - interval '${ago}', now() - interval '${ago}'
      from generate_series(1, ${count}) g`);

const prepare = (db) => db.exec("select public.event_hub_refresh()");
const read = (db, id, suffix = "") =>
  one(
    db,
    `select public.event_hub_summary${suffix}('${id}') as summary,
       (select json_agg(t) from public.event_felt_towns${suffix}('${id}') t) as towns,
       public.event_felt_timeline${suffix}('${id}') as timeline`,
  );
const prepared = async (db) =>
  (await db.query("select event_id from public.event_hub_ready")).rows.map((r) => r.event_id);

test("a quiet earthquake is worked out directly, so a new report counts at once", async () => {
  const db = await database();
  const id = await event(db);
  await people(db, id, 99);
  await prepare(db);
  assert.deepEqual(await prepared(db), []);
  assert.equal((await read(db, id)).summary.reports, 99);
  await db.exec(`insert into public.felt_reports (event_id, device_id, lat, lon) values ('${id}', 'me', 36.19, 44.01)`);
  assert.equal((await read(db, id)).summary.reports, 100);
});

test("a busy earthquake gets the same three answers, prepared", async () => {
  const db = await database();
  const id = await event(db);
  await people(db, id, 120);
  await db.exec(`insert into public.event_comments (event_id, user_id) values ('${id}', gen_random_uuid())`);
  await prepare(db);
  assert.deepEqual(await prepared(db), [id]);
  const answer = await read(db, id);
  assert.deepEqual(answer, await read(db, id, "_build"));
  assert.equal(answer.summary.reports, 120);
  assert.equal(answer.summary.comments, 1);
  assert.deepEqual(answer.towns.map((t) => t.reports).sort(), [24, 24, 72]);
  assert.equal(answer.timeline.total, 120);
});

test("new reports, withdrawn ones and ones not counted show after the next minute", async () => {
  const db = await database();
  const id = await event(db);
  await people(db, id, 120);
  await prepare(db);
  await people(db, id, 10);
  assert.equal((await read(db, id)).summary.reports, 120, "handed out from the prepared answer");
  await prepare(db);
  assert.equal((await read(db, id)).summary.reports, 130);
  await db.exec(`update public.felt_reports set withdrawn_at = now()
      where report_id in (select report_id from public.felt_reports where withdrawn_at is null limit 4);
    update public.felt_reports set excluded_at = now()
      where report_id in (select report_id from public.felt_reports where withdrawn_at is null limit 3)`);
  await prepare(db);
  const answer = await read(db, id);
  assert.equal(answer.summary.reports, 123);
  assert.deepEqual(answer, await read(db, id, "_build"));
});

test("when the job stops, the page works it out again after 5 minutes", async () => {
  const db = await database();
  const id = await event(db);
  await people(db, id, 120);
  await prepare(db);
  await people(db, id, 10);
  await db.exec("update public.event_hub_ready set built_at = now() - interval '4 minutes'");
  assert.equal((await read(db, id)).summary.reports, 120);
  await db.exec("update public.event_hub_ready set built_at = now() - interval '6 minutes'");
  const answer = await read(db, id);
  assert.equal(answer.summary.reports, 130);
  assert.equal(answer.timeline.total, 130);
  assert.deepEqual(answer, await read(db, id, "_build"));
});

test("hiding an earthquake takes effect at once; a duplicate keeps its numbers", async () => {
  const db = await database();
  const id = await event(db);
  await people(db, id, 120);
  await prepare(db);
  await people(db, id, 10);
  await db.exec(`insert into public.hidden_events (event_id, reason) values ('${id}', 'duplicate')`);
  assert.equal((await read(db, id)).summary.reports, 120, "still the prepared answer");
  await db.exec(`update public.hidden_events set reason = 'not_real' where event_id = '${id}'`);
  const answer = await read(db, id);
  assert.equal(answer.summary.reports, 0);
  assert.equal(answer.towns, null);
  assert.equal(answer.timeline, null);
  await db.exec(`delete from public.hidden_events where event_id = '${id}'`);
  assert.equal((await read(db, id)).summary.reports, 120);
});

test("opening or closing the hub shows at once", async () => {
  const db = await database();
  const id = await event(db);
  await people(db, id, 120);
  await prepare(db);
  assert.equal((await read(db, id)).summary.featured, false);
  await db.exec(`update public.events set hub_featured = true where event_id = '${id}'`);
  const { summary } = await read(db, id);
  assert.equal(summary.featured, true);
  assert.equal(summary.reports, 120);
});

test("two days after its last reports an earthquake is worked out directly again", async () => {
  const db = await database();
  const [old, fresh] = [await event(db), await event(db)];
  await people(db, old, 120);
  await people(db, fresh, 120);
  await prepare(db);
  assert.equal((await prepared(db)).length, 2);
  await db.exec(`update public.felt_reports set submitted_at = now() - interval '49 hours' where event_id = '${old}'`);
  await prepare(db);
  assert.deepEqual(await prepared(db), [fresh]);
  assert.equal((await read(db, old)).summary.reports, 120);
});

test("one earthquake that fails does not stop the others", async () => {
  const db = await database();
  const ids = [await event(db), await event(db)].sort();
  for (const id of ids) {
    await people(db, id, 120);
  }
  for (const bad of ids) {
    await db.exec(`delete from public.event_hub_ready;
      create or replace function public.event_felt_timeline_build(p_event_id uuid) returns jsonb language plpgsql stable as
      $$ begin if p_event_id = '${bad}' then raise exception 'broken'; end if; return '{}'::jsonb; end $$`);
    await prepare(db);
    assert.deepEqual(await prepared(db), ids.filter((id) => id !== bad));
  }
});

test("the app reads the three answers and nothing else", async () => {
  const db = await database();
  const id = await event(db);
  await people(db, id, 120);
  await prepare(db);
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`set role ${role}`);
    assert.equal((await read(db, id)).summary.reports, 120);
    for (const sql of [
      "select * from public.event_hub_ready",
      "select public.event_hub_refresh()",
      `select public.event_hub_summary_build('${id}')`,
      `select public.event_felt_towns_build('${id}')`,
      `select public.event_felt_timeline_build('${id}')`,
    ]) {
      await assert.rejects(db.query(sql), /permission denied/, `${role}: ${sql}`);
    }
    await db.exec("reset role");
  }
});

test("an unknown earthquake answers as before", async () => {
  const db = await database();
  const id = "00000000-0000-4000-8000-000000000000";
  const answer = await read(db, id);
  assert.deepEqual(answer, await read(db, id, "_build"));
  assert.equal(answer.summary.reports, 0);
  assert.equal(answer.timeline, null);
});

test("the file can be run twice and leaves one job", async () => {
  const db = await database();
  await db.exec(MIGRATION);
  const jobs = await db.query("select schedule from cron.job where jobname = 'event_hub_refresh'");
  assert.deepEqual(jobs.rows, [{ schedule: "* * * * *" }]);
});
