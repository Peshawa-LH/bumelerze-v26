// Migration 0091: an account with two-step sign-in does nothing in public
// until the code was entered on that device (status check 2026-12-15,
// S-05). The attack: somebody who has the official account's password but
// not its authenticator signs in and speaks, edits or deletes as the account.
import assert from "node:assert/strict";
import { test } from "node:test";

import { one, oneLine, readMigration } from "./harness.mjs";
import { refusal } from "./harness-storage.mjs";
import { accountsDatabase, addAccount, asAccount } from "./harness-accounts.mjs";

const FILE = "0091_two_step_for_public_writes.sql";
const MIGRATION = oneLine(readMigration(FILE));

const OFFICIAL = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const MEMBER = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const NEEDED = /two_step_needed/;

async function before() {
  const db = await accountsDatabase();
  await addAccount(db, OFFICIAL, { factor: "verified", name: "Bumelerze" });
  await addAccount(db, MEMBER);
  await db.query(
    "insert into public.user_roles values ($1, 'official', 'Bumelerze'), ($2, 'verified_resident', null)",
    [OFFICIAL, MEMBER],
  );
  return db;
}

async function after() {
  const db = await before();
  await db.exec(MIGRATION);
  return db;
}

/** Everything the finding lists, each tried on its own as this session. */
function publicWrites(db, uid) {
  const sql = {
    "hub comment": [
      "insert into public.event_comments (user_id, body) values ($1, 'hello')",
      [uid],
    ],
    "profile post": [
      "insert into public.profile_posts (user_id, body) values ($1, 'news')",
      [uid],
    ],
    "post through a function": ["select public.test_share('shared')", []],
    "comment on a post": [
      "insert into public.post_comments (user_id, body) values ($1, 'reply')",
      [uid],
    ],
    "profile name": [
      "update public.profiles set display_name = 'Taken over' where user_id = $1",
      [uid],
    ],
    "profile picture": [
      "insert into storage.objects (bucket_id, name, metadata) values ('avatars', $1, '{\"size\": 1000}')",
      [`${uid}/avatar-${Date.now()}${Math.floor(Math.random() * 1000)}.jpg`],
    ],
  };
  return Object.entries(sql);
}

async function tryAll(db, uid, options) {
  const out = {};
  for (const [name, [text, params]] of publicWrites(db, uid)) {
    out[name] = await refusal(() =>
      asAccount(db, uid, () => db.query(text, params), options),
    );
  }
  return out;
}

const count = async (db, table, uid) =>
  Number(
    (await one(db, `select count(*) as n from ${table} where user_id = $1`, [uid])).n,
  );

test("S-05 before: the password alone speaks, edits and deletes as the official account", async () => {
  const db = await before();
  const result = await tryAll(db, OFFICIAL);
  for (const [name, message] of Object.entries(result)) {
    assert.equal(message, null, name);
  }
  assert.equal(
    (
      await one(db, "select display_name from public.profiles where user_id = $1", [
        OFFICIAL,
      ])
    ).display_name,
    "Taken over",
  );
  assert.equal(
    await refusal(() =>
      asAccount(db, OFFICIAL, () => db.query("select public.delete_my_account()")),
    ),
    null,
  );
  assert.equal(
    Number(
      (await one(db, "select count(*) as n from auth.users where id = $1", [OFFICIAL])).n,
    ),
    0,
  );
  assert.equal(await count(db, "public.user_roles", OFFICIAL), 0);
});

test("the password alone does nothing in public", async () => {
  const db = await after();
  const result = await tryAll(db, OFFICIAL);
  for (const [name, message] of Object.entries(result)) {
    if (name === "profile picture") {
      assert.match(message, /row-level security/, name);
    } else {
      assert.match(message, NEEDED, name);
    }
  }
  assert.equal(await count(db, "public.event_comments", OFFICIAL), 0);
  assert.equal(await count(db, "public.profile_posts", OFFICIAL), 0);
  assert.equal(await count(db, "public.post_comments", OFFICIAL), 0);
  assert.equal(
    (
      await one(db, "select display_name from public.profiles where user_id = $1", [
        OFFICIAL,
      ])
    ).display_name,
    "Bumelerze",
  );
});

test("the password alone cannot delete the account; nothing is removed", async () => {
  const db = await after();
  await db.query(
    "insert into public.event_comments (user_id, body) values ($1, 'official note')",
    [OFFICIAL],
  );
  const message = await refusal(() =>
    asAccount(db, OFFICIAL, () => db.query("select public.delete_my_account()")),
  );
  assert.match(message, /delete_my_account: two_step_needed/);
  assert.equal(
    Number(
      (await one(db, "select count(*) as n from auth.users where id = $1", [OFFICIAL])).n,
    ),
    1,
  );
  assert.equal(await count(db, "public.user_roles", OFFICIAL), 1);
  assert.equal(await count(db, "public.event_comments", OFFICIAL), 1);
});

test("with the code entered everything works, account deletion too", async () => {
  const db = await after();
  const result = await tryAll(db, OFFICIAL, { code: true });
  for (const [name, message] of Object.entries(result)) {
    assert.equal(message, null, name);
  }
  assert.equal(
    await refusal(() =>
      asAccount(db, OFFICIAL, () => db.query("select public.delete_my_account()"), {
        code: true,
      }),
    ),
    null,
  );
  assert.equal(
    Number(
      (await one(db, "select count(*) as n from auth.users where id = $1", [OFFICIAL])).n,
    ),
    0,
  );
  // 0083's rule still holds: the comment stays without its author
  assert.equal(
    Number(
      (
        await one(
          db,
          "select count(*) as n from public.event_comments where account_deleted_at is not null",
        )
      ).n,
    ),
    1,
  );
});

test("an account without two-step sign-in is not affected", async () => {
  const db = await after();
  const result = await tryAll(db, MEMBER);
  for (const [name, message] of Object.entries(result)) {
    assert.equal(message, null, name);
  }
  assert.equal(
    await refusal(() =>
      asAccount(db, MEMBER, () => db.query("select public.delete_my_account()")),
    ),
    null,
  );
});

test("a factor that was started but never confirmed does not count", async () => {
  const db = await after();
  const half = "cccccccc-3333-4333-8333-cccccccccccc";
  await addAccount(db, half, { factor: "unverified" });
  const result = await tryAll(db, half);
  for (const [name, message] of Object.entries(result)) {
    assert.equal(message, null, name);
  }
});

test("other people's actions on the account's rows, and its own on theirs, still pass", async () => {
  const db = await after();
  const official = (
    await one(
      db,
      "insert into public.event_comments (user_id, body) values ($1, 'note') returning comment_id",
      [OFFICIAL],
    )
  ).comment_id;
  const members = (
    await one(
      db,
      "insert into public.event_comments (user_id, body) values ($1, 'hi') returning comment_id",
      [MEMBER],
    )
  ).comment_id;
  // a member marks the official note helpful (a counter on the official row)
  assert.equal(
    await refusal(() =>
      asAccount(db, MEMBER, () =>
        db.query("select public.test_mark_helpful($1)", [official]),
      ),
    ),
    null,
  );
  // the password-only session marks a member's comment helpful (not its own row)
  assert.equal(
    await refusal(() =>
      asAccount(db, OFFICIAL, () =>
        db.query("select public.test_mark_helpful($1)", [members]),
      ),
    ),
    null,
  );
  // ... but not its own
  assert.match(
    await refusal(() =>
      asAccount(db, OFFICIAL, () =>
        db.query("select public.test_mark_helpful($1)", [official]),
      ),
    ),
    NEEDED,
  );
  // the server's own jobs carry no session
  await db.query(
    "update public.event_comments set status = 'hidden' where comment_id = $1",
    [official],
  );
  await db.query(
    "insert into public.profile_posts (user_id, body) values ($1, 'by the server')",
    [OFFICIAL],
  );
});

test("delete_my_account is the 0083 function with one check added", async () => {
  const strip = (text) => text.replace(/\s+/g, " ").trim();
  const body = (file) => {
    const sql = readMigration(file);
    const from = sql.indexOf("create or replace function public.delete_my_account()");
    return strip(sql.slice(from, sql.indexOf("$$;", from) + 3));
  };
  const added = strip(`
    if not public.session_two_step_ok() then
      raise exception 'delete_my_account: two_step_needed' using errcode = '42501',
        hint = 'Enter the sign-in code on this device first.';
    end if;`);
  const now = body(FILE);
  assert.ok(now.includes(added));
  assert.equal(now.replace(` ${added}`, ""), body("0083_retention.sql"));
});

test("my_roles returns the caller's own badges only", async () => {
  const db = await after();
  const mine = await asAccount(
    db,
    OFFICIAL,
    async () => (await db.query("select * from public.my_roles()")).rows,
  );
  assert.deepEqual(mine, [{ role: "official", org_name: "Bumelerze" }]);
  const theirs = await asAccount(
    db,
    MEMBER,
    async () => (await db.query("select * from public.my_roles()")).rows,
  );
  assert.deepEqual(theirs, [{ role: "verified_resident", org_name: null }]);
  const may = async (role, fn) =>
    (await one(db, "select has_function_privilege($1, $2, 'execute') as ok", [role, fn]))
      .ok;
  assert.equal(await may("anon", "public.my_roles()"), false);
  assert.equal(await may("authenticated", "public.my_roles()"), true);
  assert.equal(await may("anon", "public.delete_my_account()"), false);
  assert.equal(await may("authenticated", "public.two_step_guard()"), false);
});

test("the paste runs twice, and its final check names what is missing", async () => {
  const db = await after();
  await db.exec(MIGRATION);
  const check = MIGRATION.slice(MIGRATION.lastIndexOf("do $$ declare v_missing"));
  await db.exec(check);
  await db.exec(
    "drop trigger a0_two_step_guard on public.profiles; alter table public.post_comments disable trigger a0_two_step_guard; drop policy avatars_update_own on storage.objects; grant execute on function public.my_roles() to anon",
  );
  const message = await refusal(() => db.exec(check));
  assert.match(message, /0091: not in place/);
  for (const part of [
    "trigger on profiles",
    "trigger on post_comments",
    "avatar policies",
    "grants",
  ]) {
    assert.ok(message.includes(part), part);
  }
});
