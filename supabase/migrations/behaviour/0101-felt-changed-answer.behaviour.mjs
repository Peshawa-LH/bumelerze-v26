// Migration 0101: a person's newest answer for an earthquake replaces the
// older one. Runs the real SQL with the felt-report stand-ins.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { one, oneLine, readMigration, slice } from "./harness.mjs";
import { asSession, feltDatabase } from "./harness-felt.mjs";

const MIGRATION = oneLine(readMigration("0101_felt_changed_answer.sql"));
const open = [];
after(() => Promise.all(open.map((db) => db.close())));

const EXTRA = `
create table auth.users (id uuid primary key);
alter table public.felt_reports
  add column withdrawn_by uuid references auth.users (id),
  add column restored_at timestamptz,
  add column excluded_by uuid references auth.users (id),
  add column excluded_reason text,
  add column excluded_note text;
create unique index felt_reports_device_event_live_uq
  on public.felt_reports (device_id, event_id)
  where event_id is not null and withdrawn_at is null;
`;

async function database() {
  const db = await feltDatabase();
  open.push(db);
  await db.exec(EXTRA);
  await db.exec(
    slice(
      "0086_felt_report_review.sql",
      "create or replace function public.felt_reports_server_times()",
      "-- 6. Warnings",
    ),
  );
  await db.exec(`drop trigger if exists felt_reports_server_times on public.felt_reports;
    create trigger felt_reports_server_times before insert on public.felt_reports
    for each row execute function public.felt_reports_server_times();`);
  await db.exec(MIGRATION);
  return db;
}

async function person(db) {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  return id;
}

async function event(db, ago = "20 minutes") {
  const { event_id: id } = await one(
    db,
    `insert into public.events (origin_time, lat, lon, magnitude)
     values (now() - $1::interval, 36.2, 44.0, 5) returning event_id`,
    [ago],
  );
  await db.query(
    `insert into public.event_source_records (event_id, provider, provider_event_id, verified_at)
     values ($1, 'emsc', $2, now())`,
    [id, id],
  );
  return id;
}

/** Sent by the app: `ago` is how long ago the person answered. */
async function send(db, uid, { eventId = null, level, ago, device = "phone", id = randomUUID() }) {
  await asSession(db, uid, () =>
    db.query(
      `insert into public.felt_reports (report_id, device_id, user_id, event_id, cartoon_level, lat, lon, created_at)
       values ($1, $2, $3, $4, $5, 36.19, 44.01, now() - $6::interval)`,
      [id, device, uid, eventId, level, ago],
    ),
  );
  return id;
}

const counted = async (db, eventId) =>
  (
    await db.query(
      `select cartoon_level from public.felt_reports
        where event_id = $1 and withdrawn_at is null order by cartoon_level`,
      [eventId],
    )
  ).rows.map((row) => row.cartoon_level);
const row = (db, id) =>
  one(db, "select * from public.felt_reports where report_id = $1", [id]);

test("a second answer replaces the first one", async () => {
  const db = await database();
  const [me, quake] = [await person(db), await event(db)];
  const first = await send(db, me, { eventId: quake, level: 3, ago: "10 minutes" });
  await send(db, me, { eventId: quake, level: 6, ago: "1 minute" });
  assert.deepEqual(await counted(db, quake), [6]);
  const old = await row(db, first);
  assert.ok(old.withdrawn_at);
  assert.equal(old.withdrawn_by, me);
});

test("an older answer that arrives late does not replace a newer one", async () => {
  const db = await database();
  const [me, quake] = [await person(db), await event(db)];
  await send(db, me, { eventId: quake, level: 6, ago: "1 minute" });
  const late = await send(db, me, { eventId: quake, level: 3, ago: "10 minutes" });
  assert.deepEqual(await counted(db, quake), [6]);
  assert.ok((await row(db, late)).withdrawn_at);
});

test("sending the same report again changes nothing and names its own key", async () => {
  const db = await database();
  const [me, quake] = [await person(db), await event(db)];
  const first = await send(db, me, { eventId: quake, level: 3, ago: "10 minutes" });
  const again = { eventId: quake, level: 3, ago: "10 minutes", id: first };
  await assert.rejects(send(db, me, again), { code: "23505", constraint: "felt_reports_pkey" });
  assert.deepEqual(await counted(db, quake), [3]);

  await send(db, me, { eventId: quake, level: 6, ago: "1 minute" });
  await assert.rejects(send(db, me, again), { code: "23505", constraint: "felt_reports_pkey" });
  assert.deepEqual(await counted(db, quake), [6]);
});

test("another account cannot replace a report by naming its device", async () => {
  const db = await database();
  const [me, other, quake] = [await person(db), await person(db), await event(db)];
  await send(db, me, { eventId: quake, level: 3, ago: "10 minutes" });
  await assert.rejects(send(db, other, { eventId: quake, level: 9, ago: "1 minute" }), {
    code: "23505",
    constraint: "felt_reports_device_event_live_uq",
  });
  assert.deepEqual(await counted(db, quake), [3]);
});

test("other earthquakes and other people keep their reports", async () => {
  const db = await database();
  const [me, other, quake, second] = [
    await person(db),
    await person(db),
    await event(db),
    await event(db, "15 minutes"),
  ];
  await send(db, me, { eventId: quake, level: 3, ago: "10 minutes" });
  await send(db, other, { eventId: quake, level: 4, ago: "9 minutes", device: "other" });
  await send(db, me, { eventId: second, level: 5, ago: "8 minutes" });
  assert.deepEqual(await counted(db, quake), [3, 4]);
  assert.deepEqual(await counted(db, second), [5]);
});

test("a report taken out by the review stays out when the answer is changed", async () => {
  const db = await database();
  const [me, admin, quake] = [await person(db), await person(db), await event(db)];
  const first = await send(db, me, { eventId: quake, level: 12, ago: "10 minutes" });
  await db.query(
    `update public.felt_reports set excluded_at = now(), excluded_by = $2,
       excluded_reason = 'joke_spam' where report_id = $1`,
    [first, admin],
  );
  const next = await row(
    db,
    await send(db, me, { eventId: quake, level: 11, ago: "1 minute" }),
  );
  assert.equal(next.withdrawn_at, null);
  assert.ok(next.excluded_at);
  assert.equal(next.excluded_reason, "joke_spam");
  assert.equal(next.excluded_by, admin);
});

test("answers sent before the earthquake was known: the newest one is linked", async () => {
  const db = await database();
  const me = await person(db);
  // The older report has the smaller id, which decided it before.
  await send(db, me, { level: 3, ago: "10 minutes", id: "00000000-0000-4000-8000-000000000001" });
  await send(db, me, { level: 6, ago: "5 minutes", id: "f0000000-0000-4000-8000-000000000002" });
  const quake = await event(db);
  await db.query("select public.assign_unassigned_felt_reports()");
  assert.deepEqual(await counted(db, quake), [6]);
});
