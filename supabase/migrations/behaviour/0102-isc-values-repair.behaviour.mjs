// Migration 0102: earthquakes whose values came from a record ISC only passed
// on get their agency's values back; everything else stays as it is.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { one, oneLine, readMigration, slice } from "./harness.mjs";
import { registryDatabase } from "./harness-registry.mjs";

const MIGRATION = oneLine(readMigration("0102_isc_values_repair.sql"));
const open = [];
after(() => Promise.all(open.map((db) => db.close())));

/** The registry with the real election (the harness has a stand-in). */
async function database() {
  const db = await registryDatabase();
  open.push(db);
  await db.exec("drop function public.reelect_event_canonical(uuid)");
  await db.exec(
    slice(
      "0032_canonical_reelection.sql",
      "create or replace function public.provider_rank(",
      "create or replace function public.reelect_event_canonical(",
    ),
  );
  await db.exec(
    slice(
      "0033_security_hardening.sql",
      "create or replace function public.reelect_event_canonical(",
      "-- 5. Possible-event reconciliation",
    ),
  );
  return db;
}

let serial = 0;
/** One earthquake with an agency's record (or none) and an ISC one in charge. */
async function earthquake(db, { agency, author }) {
  serial += 1;
  const at = `2026-12-01T0${serial}:00:00Z`;
  const add = (provider, mag, depth) =>
    one(
      db,
      "select public.upsert_event_from_client($1, $2, $3, 36, 44, $4, $5, 'mb', $1) as id",
      [provider, `${provider}-${serial}`, at, depth, mag],
    );
  let id;
  if (agency) id = (await add(agency, 4.9, 10)).id;
  id = (await add("isc", 4.1, 0)).id;
  await db.query(
    "update public.event_source_records set author_agency = $2, magnitude_author = $2, review_status = 'reviewed' where event_id = $1 and provider = 'isc'",
    [id, author],
  );
  await db.query(
    `update public.events e set magnitude = 4.1, depth_km = 0, magnitude_source_id = r.source_record_id,
       location_source_id = r.source_record_id
     from public.event_source_records r where r.event_id = e.event_id and r.provider = 'isc' and e.event_id = $1`,
    [id],
  );
  return id;
}
const values = async (db, id) => {
  const row = await one(
    db,
    `select e.magnitude::float as mag, e.depth_km::float as depth, r.provider
     from public.events e join public.event_source_records r on r.source_record_id = e.magnitude_source_id
     where e.event_id = $1`,
    [id],
  );
  return [row.mag, row.depth, row.provider];
};

test("only a passed-on ISC record gives way, and only to another agency", async () => {
  const db = await database();
  const usgs = await earthquake(db, { agency: "usgs", author: "IDC" });
  const emsc = await earthquake(db, { agency: "emsc", author: "IDC" });
  const unnamed = await earthquake(db, { agency: "usgs", author: null });
  const bulletin = await earthquake(db, { agency: "usgs", author: "ISC" });
  const alone = await earthquake(db, { agency: null, author: "IDC" });
  for (let run = 0; run < 2; run += 1) {
    await db.exec(MIGRATION);
    assert.deepEqual(await values(db, usgs), [4.9, 10, "usgs"]);
    assert.deepEqual(await values(db, emsc), [4.9, 10, "emsc"]);
    assert.deepEqual(await values(db, unnamed), [4.9, 10, "usgs"]);
    assert.deepEqual(await values(db, bulletin), [4.1, 0, "isc"]);
    assert.deepEqual(await values(db, alone), [4.1, 0, "isc"]);
  }
});
