// Migration 0090: every stored photo belongs to a row, is removed with it,
// and nobody can fill the storage (status check 2026-12-15, S-03 and S-04).
// Each case runs against the rules as they were (0078, 0083) and as 0090
// leaves them.
import assert from "node:assert/strict";
import { test } from "node:test";

import { one, oneLine, readMigration } from "./harness.mjs";
import { asUser, refusal, storageDatabase } from "./harness-storage.mjs";

const FILE = "0090_storage_limits.sql";
const MIGRATION = oneLine(readMigration(FILE));

const ANA = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const BEN = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const FEEDBACK = "cccccccc-3333-4333-8333-cccccccccccc";
const PHOTO = "dddddddd-4444-4444-8444-dddddddddddd";
const SCREENSHOT = `${ANA}/${FEEDBACK}/${PHOTO}.jpg`;
const RLS = /row-level security/;
const MB = 1024 * 1024;

const uuid = (n) => `eeeeeeee-5555-4555-8555-${String(n).padStart(12, "0")}`;

async function after() {
  const db = await storageDatabase();
  await db.exec(MIGRATION);
  return db;
}

/** A file put there by the server (no policy applies): the starting state. */
async function seed(db, bucket, name, { bytes = 200_000, ageHours = 0 } = {}) {
  await db.query(
    "insert into storage.objects (bucket_id, name, metadata, created_at) values ($1, $2, $3, now() - make_interval(hours => $4))",
    [bucket, name, JSON.stringify({ size: bytes }), ageHours],
  );
}

/** What the Storage API does for an upload by this person. */
function upload(db, uid, bucket, name, options) {
  return refusal(() =>
    asUser(
      db,
      uid,
      () =>
        db.query(
          "insert into storage.objects (bucket_id, name, metadata) values ($1, $2, $3)",
          [bucket, name, JSON.stringify({ size: 200_000 })],
        ),
      options,
    ),
  );
}

async function queue(db) {
  const result = await db.query(
    "select bucket_id || ':' || object_path as entry from public.storage_purge order by 1",
  );
  return result.rows.map((row) => row.entry);
}

test("S-03 before: a deleted screenshot row queues nothing, the file stays for ever", async () => {
  const db = await storageDatabase();
  await db.query("insert into public.feedback_photos (storage_path) values ($1)", [
    SCREENSHOT,
  ]);
  await db.query("delete from public.feedback_photos");
  assert.deepEqual(await queue(db), []);
});

test("a deleted screenshot row queues its file", async () => {
  const db = await after();
  await db.query("insert into public.feedback_photos (storage_path) values ($1)", [
    SCREENSHOT,
  ]);
  await db.query("delete from public.feedback_photos");
  assert.deepEqual(await queue(db), [`feedback-photos:${SCREENSHOT}`]);
});

test("S-03 before: a deleted account's screenshot folder is queued, its files are not", async () => {
  const db = await storageDatabase();
  await seed(db, "feedback-photos", SCREENSHOT);
  await db.query("select public.queue_storage_purge('feedback-photos', $1)", [ANA]);
  assert.deepEqual(await queue(db), [`feedback-photos:${ANA}`]);
});

test("a deleted account's screenshot folder brings every file below it, and nobody else's", async () => {
  const db = await after();
  await seed(db, "feedback-photos", SCREENSHOT);
  await seed(db, "feedback-photos", `${ANA}/${FEEDBACK}/${uuid(2)}.jpg`);
  await seed(db, "feedback-photos", `${BEN}/${FEEDBACK}/${PHOTO}.jpg`);
  await db.query("select public.queue_storage_purge('feedback-photos', $1)", [ANA]);
  assert.deepEqual(
    await queue(db),
    [
      `feedback-photos:${ANA}`,
      `feedback-photos:${SCREENSHOT}`,
      `feedback-photos:${ANA}/${FEEDBACK}/${uuid(2)}.jpg`,
    ].sort(),
  );
});

test("the queue keeps its shapes: three levels in feedback-photos only, no dot folders, three buckets", async () => {
  const db = await after();
  const ok = async (bucket, path) =>
    (await one(db, "select public.storage_purge_path_ok($1, $2) as ok", [bucket, path]))
      .ok;
  assert.equal(await ok("feedback-photos", SCREENSHOT), true);
  assert.equal(await ok("felt-photos", `${ANA}/${FEEDBACK}.jpg`), true);
  assert.equal(await ok("avatars", ANA), true);
  assert.equal(await ok("felt-photos", SCREENSHOT), false);
  assert.equal(await ok("avatars", SCREENSHOT), false);
  assert.equal(await ok("feedback-photos", `${ANA}/../${PHOTO}.jpg`), false);
  assert.equal(await ok("feedback-photos", `${ANA}/${FEEDBACK}/..`), false);
  assert.equal(await ok("feedback-photos", `${ANA}/a/b/c.jpg`), false);
  assert.equal(await ok("feedback-photos", "not-a-person/x.jpg"), false);
  assert.equal(await ok("home-photos", ANA), false);
  // the table refuses what the function refuses
  assert.match(
    await refusal(() =>
      db.query(
        "insert into public.storage_purge (bucket_id, object_path) values ('felt-photos', $1)",
        [SCREENSHOT],
      ),
    ),
    /storage_purge_path/,
  );
});

test("the app's own paths upload; any other path, or another person's folder, is refused", async () => {
  const db = await after();
  assert.equal(await upload(db, ANA, "feedback-photos", SCREENSHOT), null);
  assert.equal(await upload(db, ANA, "felt-photos", `${ANA}/${FEEDBACK}.jpg`), null);
  assert.equal(await upload(db, ANA, "avatars", `${ANA}/avatar-1797840000000.jpg`), null);
  // ids as an iPhone may write them
  assert.equal(
    await upload(db, ANA, "felt-photos", `${ANA}/${FEEDBACK.toUpperCase()}.jpg`),
    null,
  );
  for (const [bucket, name] of [
    ["feedback-photos", `${ANA}/a/b/c/d.jpg`],
    ["feedback-photos", `${ANA}/${PHOTO}.jpg`],
    ["feedback-photos", `${ANA}/${FEEDBACK}/${PHOTO}.png`],
    ["feedback-photos", `${BEN}/${FEEDBACK}/${PHOTO}.jpg`],
    ["felt-photos", `${ANA}/${FEEDBACK}/${PHOTO}.jpg`],
    ["felt-photos", `${ANA}/big.bin`],
    ["avatars", `${ANA}/anything.jpg`],
    ["avatars", `${BEN}/avatar-1.jpg`],
  ]) {
    assert.match(await upload(db, ANA, bucket, name), RLS, `${bucket} ${name}`);
  }
});

test("S-04 before: 150 screenshots a day from one person, in any folder depth", async () => {
  const db = await storageDatabase();
  for (let n = 0; n < 41; n += 1) {
    assert.equal(
      await upload(db, ANA, "feedback-photos", `${ANA}/${FEEDBACK}/${uuid(n)}.jpg`),
      null,
    );
  }
  assert.equal(await upload(db, ANA, "feedback-photos", `${ANA}/a/b/c/d.jpg`), null);
});

test("40 screenshots a day per person: the 41st is refused, another person is not, yesterday's do not count", async () => {
  const db = await after();
  await seed(db, "feedback-photos", `${ANA}/${FEEDBACK}/${uuid(900)}.jpg`, {
    ageHours: 30,
  });
  for (let n = 0; n < 40; n += 1) {
    assert.equal(
      await upload(db, ANA, "feedback-photos", `${ANA}/${FEEDBACK}/${uuid(n)}.jpg`),
      null,
    );
  }
  assert.match(
    await upload(db, ANA, "feedback-photos", `${ANA}/${FEEDBACK}/${uuid(40)}.jpg`),
    RLS,
  );
  assert.equal(
    await upload(db, BEN, "feedback-photos", `${BEN}/${FEEDBACK}/${uuid(1)}.jpg`),
    null,
  );
});

test("20 felt photos a day per person, as before", async () => {
  const db = await after();
  for (let n = 0; n < 20; n += 1) {
    assert.equal(await upload(db, ANA, "felt-photos", `${ANA}/${uuid(n)}.jpg`), null);
  }
  assert.match(await upload(db, ANA, "felt-photos", `${ANA}/${uuid(20)}.jpg`), RLS);
});

test("S-04 before: any number of profile pictures", async () => {
  const db = await storageDatabase();
  for (let n = 0; n < 8; n += 1) {
    assert.equal(await upload(db, ANA, "avatars", `${ANA}/avatar-${n}.jpg`), null);
  }
});

test("5 profile pictures a day; never for a guest or a restricted person", async () => {
  const db = await after();
  assert.match(
    await upload(db, BEN, "avatars", `${BEN}/avatar-1.jpg`, { anonymous: true }),
    RLS,
  );
  for (let n = 0; n < 5; n += 1) {
    assert.equal(await upload(db, ANA, "avatars", `${ANA}/avatar-${n}.jpg`), null);
  }
  assert.match(await upload(db, ANA, "avatars", `${ANA}/avatar-5.jpg`), RLS);
  await db.exec("set test.restricted = 'on'");
  assert.match(await upload(db, BEN, "avatars", `${BEN}/avatar-1.jpg`), RLS);
  await db.exec("set test.restricted = 'off'");
});

test("a full bucket refuses new files there, and only there", async () => {
  const db = await after();
  await seed(db, "feedback-photos", `${BEN}/${FEEDBACK}/${uuid(1)}.jpg`, {
    bytes: 199 * MB,
  });
  assert.equal(await upload(db, ANA, "feedback-photos", SCREENSHOT), null);
  await seed(db, "feedback-photos", `${BEN}/${FEEDBACK}/${uuid(2)}.jpg`, { bytes: MB });
  assert.match(
    await upload(db, ANA, "feedback-photos", `${ANA}/${FEEDBACK}/${uuid(3)}.jpg`),
    RLS,
  );
  assert.equal(await upload(db, ANA, "felt-photos", `${ANA}/${FEEDBACK}.jpg`), null);
  // a file still on its way has no size yet
  await db.query(
    "insert into storage.objects (bucket_id, name) values ('felt-photos', $1)",
    [`${BEN}/${uuid(7)}.jpg`],
  );
  assert.equal(await upload(db, ANA, "felt-photos", `${ANA}/${uuid(8)}.jpg`), null);
});

test("writing a file again keeps working; moving it to another path does not", async () => {
  const db = await after();
  assert.equal(await upload(db, ANA, "feedback-photos", SCREENSHOT), null);
  const overwrite = await refusal(() =>
    asUser(db, ANA, () =>
      db.query(
        "update storage.objects set metadata = '{\"size\": 300000}' where bucket_id = 'feedback-photos' and name = $1",
        [SCREENSHOT],
      ),
    ),
  );
  assert.equal(overwrite, null);
  const move = await refusal(() =>
    asUser(db, ANA, () =>
      db.query(
        "update storage.objects set name = $2 where bucket_id = 'feedback-photos' and name = $1",
        [SCREENSHOT, `${ANA}/deep/er/and/deeper.jpg`],
      ),
    ),
  );
  assert.match(move, RLS);
});

test("40 screenshot rows a day per person (was 150)", async () => {
  const db = await after();
  const row = (n) =>
    refusal(() =>
      asUser(db, ANA, () =>
        db.query("insert into public.feedback_photos (storage_path) values ($1)", [
          `${ANA}/${FEEDBACK}/${uuid(n)}.jpg`,
        ]),
      ),
    );
  for (let n = 0; n < 40; n += 1) {
    assert.equal(await row(n), null);
  }
  assert.match(await row(40), /rate_limited/);
});

test("the nightly sweep queues files older than a day that no row points to, and nothing else", async () => {
  const db = await after();
  const kept = `${ANA}/${FEEDBACK}/${uuid(1)}.jpg`;
  const orphan = `${ANA}/${FEEDBACK}/${uuid(2)}.jpg`;
  const young = `${ANA}/${FEEDBACK}/${uuid(3)}.jpg`;
  await seed(db, "feedback-photos", kept, { ageHours: 48 });
  await db.query("insert into public.feedback_photos (storage_path) values ($1)", [kept]);
  await seed(db, "feedback-photos", orphan, { ageHours: 48 });
  await seed(db, "feedback-photos", young, { ageHours: 2 });
  await seed(db, "felt-photos", `${ANA}/${uuid(4)}.jpg`, { ageHours: 48 });
  await db.query("insert into public.felt_photos (storage_path) values ($1)", [
    `${ANA}/${uuid(4)}.jpg`,
  ]);
  await seed(db, "felt-photos", `${ANA}/${uuid(5)}.jpg`, { ageHours: 48 });
  await seed(db, "avatars", `${ANA}/avatar-1.jpg`, { ageHours: 48 });
  await seed(db, "avatars", `${ANA}/avatar-2.jpg`, { ageHours: 48 });
  await db.query("insert into public.profiles values ($1, $2)", [
    ANA,
    `${ANA}/avatar-2.jpg`,
  ]);
  await seed(db, "home-photos", `${ANA}/${uuid(6)}.jpg`, { ageHours: 48 });

  const result = (await one(db, "select public.queue_orphan_files() as r")).r;
  assert.deepEqual(result, { found: 3, queued: 3 });
  assert.deepEqual(await queue(db), [
    `avatars:${ANA}/avatar-1.jpg`,
    `feedback-photos:${orphan}`,
    `felt-photos:${ANA}/${uuid(5)}.jpg`,
  ]);
  // a second night adds nothing
  assert.deepEqual((await one(db, "select public.queue_orphan_files() as r")).r, {
    found: 3,
    queued: 0,
  });
});

test("buckets, schedule and grants; the paste runs twice", async () => {
  const db = await after();
  await db.exec(MIGRATION);
  const limits = await db.query(
    "select id, file_size_limit from storage.buckets order by id",
  );
  assert.deepEqual(limits.rows, [
    { id: "avatars", file_size_limit: 1048576 },
    { id: "feedback-photos", file_size_limit: 2097152 },
    { id: "felt-photos", file_size_limit: 2097152 },
    { id: "home-photos", file_size_limit: 3145728 },
  ]);
  const job = await db.query(
    "select schedule, command from cron.job where jobname = 'queue_orphan_files'",
  );
  assert.deepEqual(job.rows, [
    { schedule: "10 4 * * *", command: "select public.queue_orphan_files();" },
  ]);
  const may = async (role, fn) =>
    (await one(db, "select has_function_privilege($1, $2, 'execute') as ok", [role, fn]))
      .ok;
  assert.equal(await may("authenticated", "public.queue_orphan_files()"), false);
  assert.equal(
    await may("authenticated", "public.queue_storage_purge(text, text)"),
    false,
  );
  assert.equal(await may("anon", "public.bucket_has_room(text)"), false);
  assert.equal(await may("authenticated", "public.bucket_has_room(text)"), true);
});

test("the final check names what is missing", async () => {
  const db = await after();
  const check = MIGRATION.slice(MIGRATION.lastIndexOf("do $$ declare v_missing"));
  await db.exec(check);
  await db.exec(
    "update storage.buckets set file_size_limit = 5242880 where id = 'felt-photos'; delete from cron.job; drop policy avatars_insert_own on storage.objects; grant execute on function public.queue_orphan_files() to authenticated",
  );
  const message = await refusal(() => db.exec(check));
  assert.match(message, /0090: not in place/);
  for (const part of [
    "bucket file size 2 MB",
    "policy avatars_insert_own",
    "cron queue_orphan_files",
    "grants",
  ]) {
    assert.ok(message.includes(part), part);
  }
});
