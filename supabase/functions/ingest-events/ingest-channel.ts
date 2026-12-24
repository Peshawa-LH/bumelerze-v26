// Orchestrates ingesting ONE channel's already-fetched records into the
// database. Deliberately takes a `Db` interface (not a live Supabase
// client) so this — the part of the pipeline the brief's tests
// specifically ask for ("the per-agency source-record write, the
// corroboration count, dedup across three sources producing one event with
// three source records, and the per-field derivation choosing the expected
// source") — is exercisable under Jest with a small in-memory fake, no
// live Postgres required. `index.ts` is the only caller that wires this to
// the real `db.ts` functions against a live service-role client.
//
// Per-record tolerance: one record's failure (a transient DB error, an
// unexpected RPC rejection) is caught, counted, and logged — it must never
// abort the rest of the channel's batch, same "partial progress beats an
// all-or-nothing failure" contract `aggregate-felt-cells/index.ts`'s own
// per-event loop already documents for this exact reason.

import { deriveCanonicalFields, type DerivedFields } from "./derivation.ts";
import { sourceRecordChanged } from "./matching.ts";
import type {
  ChannelFetchResult,
  ChannelIngestSummary,
  RawSourceRecord,
  RecordResult,
  StoredSourceRecord,
} from "./types.ts";

export interface Db {
  findSourceRecord(provider: string, providerEventId: string): Promise<StoredSourceRecord | null>;
  /** The known ones among these ids of one provider, in as few reads as possible. */
  findSourceRecords(provider: string, providerEventIds: string[]): Promise<StoredSourceRecord[]>;
  updateSourceRecord(sourceRecordId: string, record: RawSourceRecord): Promise<void>;
  /** First-sight path: resolves/creates the canonical event (via the
   * existing `upsert_event_from_client` RPC in the real implementation) and
   * writes this record's own `event_source_records` row. Returns the
   * canonical `event_id`. */
  createSourceRecordViaEventRegistry(record: RawSourceRecord): Promise<string>;
  fetchSourceRecordsForEvent(eventId: string): Promise<StoredSourceRecord[]>;
  applyDerivedFields(eventId: string, derived: DerivedFields | null): Promise<void>;
}

async function recomputeDerivation(db: Db, eventId: string): Promise<void> {
  const sourceRecords = await db.fetchSourceRecordsForEvent(eventId);
  const derived = deriveCanonicalFields(sourceRecords);
  await db.applyDerivedFields(eventId, derived);
}

const keyOf = (record: { provider: string; providerEventId: string }) =>
  `${record.provider} ${record.providerEventId}`;

/** What is already stored for these records, read together. Nearly every run
 * finds only known, unchanged records, and one request per record was nearly half of
 * all the server's log. Only a shortcut: a record missing here is looked up
 * on its own before it counts as new. */
async function readKnown(
  db: Db,
  records: RawSourceRecord[],
): Promise<Map<string, StoredSourceRecord>> {
  const ids = new Map<string, Set<string>>();
  for (const { provider, providerEventId } of records) {
    ids.set(provider, (ids.get(provider) ?? new Set()).add(providerEventId));
  }
  const known = new Map<string, StoredSourceRecord>();
  for (const [provider, wanted] of ids) {
    for (const stored of await db.findSourceRecords(provider, [...wanted])) {
      known.set(keyOf(stored), stored);
    }
  }
  return known;
}

async function ingestOneRecord(
  db: Db,
  record: RawSourceRecord,
  known: Map<string, StoredSourceRecord>,
): Promise<RecordResult> {
  const key = keyOf(record);
  const existing =
    known.get(key) ?? (await db.findSourceRecord(record.provider, record.providerEventId));

  if (existing) {
    if (!sourceRecordChanged(existing, record)) {
      return {
        outcome: "unchanged",
        provider: record.provider,
        providerEventId: record.providerEventId,
        eventId: existing.eventId,
      };
    }
    // From here on the copy read at the start is old: an agency that lists
    // the same earthquake twice gets a fresh look the second time.
    known.delete(key);
    await db.updateSourceRecord(existing.sourceRecordId, record);
    await recomputeDerivation(db, existing.eventId);
    return {
      outcome: "updated",
      provider: record.provider,
      providerEventId: record.providerEventId,
      eventId: existing.eventId,
    };
  }

  const eventId = await db.createSourceRecordViaEventRegistry(record);
  await recomputeDerivation(db, eventId);
  return {
    outcome: "created",
    provider: record.provider,
    providerEventId: record.providerEventId,
    eventId,
  };
}

export async function ingestChannel(
  fetchResult: ChannelFetchResult,
  db: Db,
): Promise<ChannelIngestSummary> {
  const results: RecordResult[] = [];
  let created = 0;
  let updated = 0;
  let unchanged = 0;
  let errors = 0;

  let known = new Map<string, StoredSourceRecord>();
  let lookupError: string | undefined;
  try {
    known = await readKnown(db, fetchResult.records);
  } catch (error) {
    // The run goes on with one look per record, as it did before.
    lookupError = error instanceof Error ? error.message : String(error);
  }

  for (const record of fetchResult.records) {
    try {
      const result = await ingestOneRecord(db, record, known);
      results.push(result);
      if (result.outcome === "created") created += 1;
      else if (result.outcome === "updated") updated += 1;
      else if (result.outcome === "unchanged") unchanged += 1;
    } catch (error) {
      errors += 1;
      results.push({
        outcome: "error",
        provider: record.provider,
        providerEventId: record.providerEventId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    channel: fetchResult.channel,
    fetched: fetchResult.records.length,
    skippedParsing: fetchResult.skippedCount,
    created,
    updated,
    unchanged,
    errors,
    results,
    ...(lookupError === undefined ? {} : { lookupError }),
  };
}
