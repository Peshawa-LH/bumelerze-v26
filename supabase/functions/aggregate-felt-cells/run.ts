// The work on one earthquake and the run over all of them, separate from
// index.ts (HTTP, Deno) so it can be tested with the real client.

import {
  fetchDetailsForReports,
  fetchDueEvents,
  fetchLatestCells,
  fetchReportsForEvent,
  insertCellVersions,
  markEventDone,
  recordRun,
} from "./db.ts";
import {
  cellRowUnchanged,
  computeCellRow,
  emptiedCellRows,
  groupIntoCells,
  isDebounced,
  joinReportsAndDetails,
  onePerReporter,
  pickLatestPerGeohash,
} from "./aggregate-event.ts";
import type { FeltCellInsertRow } from "./types.ts";

export interface EventResult {
  eventId: string;
  debounced: boolean;
  cellsComputed: number;
  cellsWritten: number;
  cellsUnchanged: number;
}

export async function aggregateOneEvent(
  // deno-lint-ignore no-explicit-any
  client: any,
  eventId: string,
): Promise<EventResult> {
  const existingRows = await fetchLatestCells(client, eventId);

  const latestComputedAt = existingRows.reduce<string | null>(
    (max, row) => (max === null || row.computed_at > max ? row.computed_at : max),
    null,
  );
  if (isDebounced(latestComputedAt)) {
    return { eventId, debounced: true, cellsComputed: 0, cellsWritten: 0, cellsUnchanged: 0 };
  }

  const reports = await fetchReportsForEvent(client, eventId);
  const latestByGeohash = pickLatestPerGeohash(existingRows);
  if (reports.length === 0 && latestByGeohash.size === 0) {
    return { eventId, debounced: false, cellsComputed: 0, cellsWritten: 0, cellsUnchanged: 0 };
  }

  const details = await fetchDetailsForReports(
    client,
    reports.map((r) => r.report_id),
  );
  // One report per reporter per event (migration 0073) before any cell.
  const cellReports = onePerReporter(joinReportsAndDetails(reports, details));
  const groups = groupIntoCells(cellReports);

  const changed: FeltCellInsertRow[] = [];
  let unchanged = 0;
  // Cells whose every report was withdrawn (migration 0064) or is not counted
  // (migration 0086): a zero version replaces the old numbers.
  for (const emptied of emptiedCellRows(eventId, groups, latestByGeohash)) {
    changed.push(emptied);
  }
  for (const group of groups) {
    const existing = latestByGeohash.get(group.geohash);
    const nextVersion = existing ? existing.version + 1 : 1;
    const computed: FeltCellInsertRow | null = computeCellRow(eventId, group, nextVersion);
    if (!computed) {
      continue;
    }
    if (cellRowUnchanged(computed, existing)) {
      unchanged += 1;
      continue;
    }
    changed.push(computed);
  }
  await insertCellVersions(client, changed);

  return {
    eventId,
    debounced: false,
    cellsComputed: groups.length,
    cellsWritten: changed.length,
    cellsUnchanged: unchanged,
  };
}

export type RunLog = (level: "info" | "error", msg: string, extra?: unknown) => void;

/**
 * Works out the map of every earthquake whose reports changed. One that fails
 * does not stop the others and stays due. How the run ended is stored for the
 * watchdog (migration 0099); before that, a failure was only in the log.
 */
export async function sweep(
  // deno-lint-ignore no-explicit-any
  client: any,
  sinceHours: number,
  log: RunLog,
): Promise<EventResult[]> {
  const due = await fetchDueEvents(client, sinceHours);
  log("info", "starting", { eventCount: due.length, mode: "sweep" });
  const results: EventResult[] = [];
  let failed = 0;
  let lastError: string | null = null;
  for (const event of due) {
    try {
      const result = await aggregateOneEvent(client, event.event_id);
      if (!result.debounced) {
        await markEventDone(client, event);
      }
      results.push(result);
      log("info", "event done", result);
    } catch (err) {
      failed += 1;
      lastError = err instanceof Error ? err.message : String(err);
      log("error", "event failed", { eventId: event.event_id, error: lastError });
    }
  }
  try {
    await recordRun(client, failed, lastError);
  } catch (err) {
    log("error", "outcome not stored", { error: err instanceof Error ? err.message : String(err) });
  }
  return results;
}
