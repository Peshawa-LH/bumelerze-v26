import { getSupabaseClient } from "@/lib/supabase";
import { FELT_CELL_ROW_COLUMNS, parseFeltCellRows, type FeltCellRow } from "./types";

/**
 * Small transport seam (same shape/spirit as `features/felt/queue.ts`'s
 * `FeltTransport`) so `useFeltMap` never talks to `@supabase/supabase-js`
 * directly — tests inject a fixture-backed `FeltMapTransport` instead of
 * mocking the Supabase client's query-builder chain.
 */
export interface FeltMapTransport {
  fetchFeltCells(eventId: string): Promise<FeltCellRow[]>;
}

/** The most rows the server gives in one answer. */
const ROWS_PER_ANSWER = 1000;

/**
 * The real transport, wired the moment a Supabase project exists
 * (`isSupabaseConfigured()` — `lib/supabase.ts`). Reads only
 * `felt_cells_public` (supabase/migrations/0004_felt_cells.sql) — the view
 * itself enforces the >=3-report display threshold and the latest-version-
 * only rule, so this query is a plain unfiltered select on `event_id`. An
 * earthquake felt very widely has more squares than one answer holds: the
 * next request starts after the last square of the full answer, so a square
 * that changes in between is neither lost nor doubled.
 */
export const SupabaseFeltMapTransport: FeltMapTransport = {
  async fetchFeltCells(eventId: string): Promise<FeltCellRow[]> {
    const client = getSupabaseClient();
    if (!client) {
      // Defensive only — `useFeltMap` gates the query itself on
      // `isSupabaseConfigured()`, so this branch shouldn't run in practice.
      // Matches `SupabaseTransport`'s own "nothing was attempted" fallback
      // rather than a confusing throw for a state the caller already
      // guarded against.
      return [];
    }

    const cells: FeltCellRow[] = [];
    let after: string | null = null;
    for (;;) {
      let request = client
        .from("felt_cells_public")
        .select(FELT_CELL_ROW_COLUMNS.join(", "))
        .eq("event_id", eventId);
      if (after !== null) {
        request = request.gt("geohash", after);
      }
      const { data, error } = await request.order("geohash").limit(ROWS_PER_ANSWER);

      if (error) {
        // No silent catches (repo rule) — rethrown so React Query's `isError`
        // path drives `useFeltMap`'s offline/failure state.
        throw error;
      }

      const rows = (data ?? []) as unknown as { geohash: string }[];
      cells.push(...parseFeltCellRows(rows).rows);
      const last = rows.at(-1);
      if (!last || rows.length < ROWS_PER_ANSWER) {
        return cells;
      }
      after = last.geohash;
    }
  },
};
