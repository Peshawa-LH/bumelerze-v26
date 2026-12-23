// Supabase (service-role) data access for this function. Kept separate from
// `aggregate-event.ts`'s pure orchestration logic so the aggregation
// decision-making (grouping, dedup-via-vendored-aggregateCell, the
// idempotent skip-if-unchanged compare) can, in principle, be unit-tested
// without a live Postgres connection — this module is the only place that
// talks to the network.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.112.2";

import type { FeltCellInsertRow, FeltReportDetailRow, FeltReportRow } from "./types.ts";

/**
 * Creates the service-role Supabase client this function runs as.
 * `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided automatically
 * to every Supabase Edge Function's runtime environment (Deno.env) — never
 * committed to the repo, never read from anywhere else. The service-role
 * key has `BYPASSRLS` (supabase/README.md "service_role bypass is
 * implicit"), which is exactly what this function needs: it writes
 * `felt_cells` rows no anon/authenticated policy permits (0004_felt_cells.sql
 * has no client-facing insert/update policy on the base table by design).
 */
export function createServiceRoleClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceRoleKey) {
    throw new Error(
      "aggregate-felt-cells: missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY " +
        "in the function's environment — these are standard Supabase Edge " +
        "Function env vars, not something this repo sets; check the project's " +
        "function secrets, never hardcode them here.",
    );
  }
  return createClient(url, serviceRoleKey, { auth: { persistSession: false } });
}

/** The server answers with at most 1,000 rows, whatever is asked. */
const PAGE_ROWS = 1000;
/** Report ids in one address: about 8,000 characters. The server refused an
 * address with 800 ids (29,000 characters) on 2026-12-23. */
const IDS_PER_REQUEST = 200;
/** New cells in one insert. */
const CELLS_PER_INSERT = 500;

/** Reads every page. Each page starts after the last `key` of the one before
 * it, so rows that arrive meanwhile neither repeat nor hide a row. */
async function readAll<T>(
  key: keyof T & string,
  // deno-lint-ignore no-explicit-any
  page: (after: string | null) => PromiseLike<{ data: any; error: { message: string } | null }>,
  name: string,
): Promise<T[]> {
  const rows: T[] = [];
  let after: string | null = null;
  for (;;) {
    const { data, error } = await page(after);
    if (error) {
      throw new Error(`${name}: ${error.message}`);
    }
    const got = (data ?? []) as T[];
    rows.push(...got);
    if (got.length < PAGE_ROWS) {
      return rows;
    }
    after = String(got[got.length - 1]![key]);
  }
}

/** All counted `felt_reports` rows associated with one event (`event_id is not
 * null` is the DB's own invariant for any row this query returns, since we
 * filter on it; withdrawn reports, migration 0064, reports sent without a
 * location, migration 0093, and reports a reviewer
 * chose not to count, migration 0086, are left out). Unassociated reports (`event_id is null`) are out of
 * scope for `felt_cells`, which is keyed on `event_id` — they simply don't
 * contribute until the (separate, not-this-wave) association job attaches
 * them to an event. */
export async function fetchReportsForEvent(
  client: SupabaseClient,
  eventId: string,
): Promise<FeltReportRow[]> {
  return readAll<FeltReportRow>(
    "report_id",
    (after) => {
      const query = client
        .from("felt_reports")
        // user_id and created_at (migration 0073): one report per reporter per
        // event, the latest, before the cells are built (aggregate-event.ts).
        .select("report_id, device_id, user_id, event_id, created_at, cartoon_level, lat, lon, geohash_p5")
        .eq("event_id", eventId)
        // Migration 0064: a withdrawn report no longer counts anywhere public.
        .is("withdrawn_at", null)
        // Migration 0086: nor does a report a reviewer chose not to count.
        .is("excluded_at", null)
        // Migration 0093: a report sent without any location (the fallback town
        // only) is counted in the hub but never placed on the map, until its
        // own session names the town (it is then "manual").
        .neq("location_quality", "default");
      return (after === null ? query : query.gt("report_id", after))
        .order("report_id")
        .limit(PAGE_ROWS);
    },
    `fetchReportsForEvent(${eventId})`,
  );
}

/** Resolves a (provider, provider_event_id) pair — the shape callers get
 * from the client feed, before any canonical uuid exists in hand — to the
 * canonical `events.event_id` uuid via `event_source_records` (migration
 * 0002's own alias table, the same one `upsert_event_from_client`,
 * migration 0011, writes to from the app). Returns `null` when unknown
 * (never throws for a not-found pair — that's a normal "nothing to
 * aggregate yet" case, not a DB error); `index.ts` turns a `null` here into
 * a 404, distinct from an actual query failure. */
export async function resolveEventIdFromProvider(
  client: SupabaseClient,
  provider: string,
  providerEventId: string,
): Promise<string | null> {
  const { data, error } = await client
    .from("event_source_records")
    .select("event_id")
    .eq("provider", provider)
    .eq("provider_event_id", providerEventId)
    .maybeSingle();
  if (error) {
    throw new Error(
      `resolveEventIdFromProvider(${provider}, ${providerEventId}): ${error.message}`,
    );
  }
  return (data as { event_id: string } | null)?.event_id ?? null;
}

/** `felt_report_details` rows for a batch of `felt_report_id`s — the tier-2
 * upgrade, one-to-one with a subset of the reports `fetchReportsForEvent`
 * returned (migration 0003: `felt_report_id uuid not null unique`). A
 * report with no matching row here is tier-1-only. */
export async function fetchDetailsForReports(
  client: SupabaseClient,
  reportIds: readonly string[],
): Promise<FeltReportDetailRow[]> {
  const rows: FeltReportDetailRow[] = [];
  for (let i = 0; i < reportIds.length; i += IDS_PER_REQUEST) {
    const { data, error } = await client
      .from("felt_report_details")
      .select(
        "felt_report_id, situation, felt_answer, others_felt_answer, motion_answer, " +
          "reaction_answer, stand_answer, shelf_answer, picture_answer, furniture_answer, " +
          "building_damage_level, damage_typology, road_damage_level",
      )
      .in("felt_report_id", reportIds.slice(i, i + IDS_PER_REQUEST));
    if (error) {
      throw new Error(`fetchDetailsForReports: ${error.message}`);
    }
    rows.push(...((data ?? []) as unknown as FeltReportDetailRow[]));
  }
  return rows;
}

/** One earthquake whose felt map is to be worked out, and the state of its
 * reports at that moment. */
export interface DueEvent {
  event_id: string;
  signature: string;
}

/** The earthquakes with a report sent, withdrawn, restored or not counted in
 * the last hours whose reports changed since their map was last worked out
 * (felt_map_due(), migration 0099). */
export async function fetchDueEvents(
  client: SupabaseClient,
  sinceHours: number,
): Promise<DueEvent[]> {
  const { data, error } = await client.rpc("felt_map_due", { p_since_hours: sinceHours });
  if (error) {
    throw new Error(`fetchDueEvents: ${error.message}`);
  }
  return (data ?? []) as DueEvent[];
}

/** Remembers which state of the reports the map now shows. A report that
 * arrived during the work makes the next run do it again. */
export async function markEventDone(client: SupabaseClient, due: DueEvent): Promise<void> {
  const { error } = await client.rpc("felt_map_done", {
    p_event_id: due.event_id,
    p_signature: due.signature,
  });
  if (error) {
    throw new Error(`markEventDone(${due.event_id}): ${error.message}`);
  }
}

/** Stores how a run ended; ops_check_felt_map() (0099) warns when none has
 * ended well for 20 minutes. */
export async function recordRun(
  client: SupabaseClient,
  failed: number,
  lastError: string | null,
): Promise<void> {
  const { error } = await client.rpc("felt_map_ran", { p_failed: failed, p_error: lastError });
  if (error) {
    throw new Error(`recordRun: ${error.message}`);
  }
}

/** The latest stored version of every cell of an event (felt_cells_latest(),
 * migration 0099): for the 60-second pause (latest `computed_at`) and the
 * skip-if-unchanged compare. Older versions stay in the table. */
export async function fetchLatestCells(
  client: SupabaseClient,
  eventId: string,
): Promise<(FeltCellInsertRow & { computed_at: string })[]> {
  return readAll<FeltCellInsertRow & { computed_at: string }>(
    "geohash",
    (after) => {
      const query = client
        .rpc("felt_cells_latest", { p_event_id: eventId })
        .select(
          "event_id, geohash, precision, n_reports, n_tier2, cdi, cws, index_means, " +
            "damage_dist, ground_effects, version, computed_at",
        );
      return (after === null ? query : query.gt("geohash", after))
        .order("geohash")
        .limit(PAGE_ROWS);
    },
    `fetchLatestCells(${eventId})`,
  );
}

/** Inserts new `felt_cells` rows, each a new version: this table's rows are
 * append-only ("old versions retained"), never updated. The caller only
 * passes cells whose content differs from the latest stored version, so a
 * repeat with unchanged reports writes nothing. */
export async function insertCellVersions(
  client: SupabaseClient,
  rows: readonly FeltCellInsertRow[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += CELLS_PER_INSERT) {
    const { error } = await client.from("felt_cells").insert(rows.slice(i, i + CELLS_PER_INSERT));
    if (error) {
      throw new Error(`insertCellVersions(${rows[i]!.event_id}): ${error.message}`);
    }
  }
}
