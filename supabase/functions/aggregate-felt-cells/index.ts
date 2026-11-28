// aggregate-felt-cells — Supabase Edge Function (Deno).
//
// Recomputes `felt_cells` rows (CDI aggregates) for one event, or sweeps
// every event with felt reports in a recent lookback window, using the
// vendored copy of `src/lib/felt-aggregation/` (see that folder's
// `answer-types.ts` for the vendoring story) for the actual per-cell CDI
// math — this file's own job is I/O, request validation, cell grouping,
// and the idempotent skip-if-unchanged write path (`aggregate-event.ts`).
//
// Every call carries the shared secret in the header
// x-bumelerze-function-secret (migration 0074; the cron job sends it through
// public.call_edge_function()). It is checked first, before the method or
// the body: missing or wrong -> 401 {"error":"unauthorized"}, unreadable ->
// 503 {"error":"unavailable"} (_shared/function-secret.ts).
//
// Invocation (HTTP POST, service-role auth internal to the function — see
// `db.ts`'s `createServiceRoleClient`):
//   POST /functions/v1/aggregate-felt-cells
//   { "eventId": "<uuid>" }                 -- recompute just this event
//   { "provider": "usgs", "providerEventId": "us1000abcd" }
//                                            -- recompute the event known by
//                                               this (provider,
//                                               provider_event_id) pair
//                                               (migration 0011: resolved
//                                               via event_source_records —
//                                               the caller may not have the
//                                               canonical uuid in hand yet)
//   { "sinceHours": 48 }                    -- sweep events with reports in
//                                               the last 48h (default 24)
//   {}                                      -- sweep, default 24h lookback
// `eventId` and `provider`/`providerEventId` are mutually exclusive; see
// `event-key.ts`'s `classifyAggregateRequest` for the exact rules.
//
// Response: `{ "data": { "requestId": ..., "results": [...] } }` on
// success, `{ "error": { "code", "message", "requestId", "details"? } }`
// on failure (standardized envelope, matches the project's other
// client-facing surfaces' error-shape convention).
//
// Idempotency: re-invoking with the SAME underlying report data — whether
// because the caller retried after a dropped response, or a sweep
// re-selects an event nothing new happened to — writes nothing new
// (`aggregate-event.ts`'s `cellRowUnchanged`); a >=60s debounce
// (the felt-report method §3.2 step 5) additionally skips an event
// outright if it was JUST recomputed. See `README.md` in this folder for
// the fuller design notes (grouping, p6 trigger, pg_cron alternative).
//
// Trigger wiring: the `pg_cron` job `aggregate_felt_cells` (migration 0017)
// calls the sweep mode every 5 minutes. The alternative, a Postgres webhook
// (Database Webhooks) on `felt_reports`/`felt_report_details` INSERT POSTing
// `{ "eventId": NEW.event_id }` here, was not needed.

import { z } from "npm:zod@3.25.76";

import {
  createFunctionSecretCheck,
  refusalResponse,
  rpcSecretLoader,
} from "../_shared/function-secret.ts";
import {
  createServiceRoleClient,
  fetchAllCellVersionsForEvent,
  fetchDetailsForReports,
  fetchEventIdsWithRecentReports,
  fetchReportsForEvent,
  insertCellVersion,
  resolveEventIdFromProvider,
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
import { classifyAggregateRequest } from "./event-key.ts";
import type { FeltCellInsertRow } from "./types.ts";

const MAX_SWEEP_LOOKBACK_HOURS = 24 * 30; // 30 days — generous but bounded

// Permissive at the zod layer (per-field type/format only) — the
// mutual-exclusivity / "which mode is this" decision is
// `classifyAggregateRequest`'s job (event-key.ts), kept separately
// unit-testable without a zod/Deno dependency.
const RequestSchema = z
  .object({
    eventId: z.string().uuid().optional(),
    provider: z.string().min(1).optional(),
    providerEventId: z.string().min(1).optional(),
    sinceHours: z.number().positive().max(MAX_SWEEP_LOOKBACK_HOURS).optional(),
  })
  .strict();

interface EventResult {
  eventId: string;
  debounced: boolean;
  cellsComputed: number;
  cellsWritten: number;
  cellsUnchanged: number;
}

async function aggregateOneEvent(
  // deno-lint-ignore no-explicit-any
  client: any,
  eventId: string,
): Promise<EventResult> {
  const existingRows = await fetchAllCellVersionsForEvent(client, eventId);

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

  let written = 0;
  let unchanged = 0;
  // Cells whose every report was withdrawn (migration 0064) or is not counted
  // (migration 0086): a zero version replaces the old numbers.
  for (const emptied of emptiedCellRows(eventId, groups, latestByGeohash)) {
    await insertCellVersion(client, emptied);
    written += 1;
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
    await insertCellVersion(client, computed);
    written += 1;
  }

  return {
    eventId,
    debounced: false,
    cellsComputed: groups.length,
    cellsWritten: written,
    cellsUnchanged: unchanged,
  };
}

function jsonError(
  status: number,
  code: string,
  message: string,
  requestId: string,
  details?: unknown,
): Response {
  return new Response(
    JSON.stringify({ error: { code, message, requestId, ...(details ? { details } : {}) } }),
    { status, headers: { "content-type": "application/json" } },
  );
}

function log(level: "info" | "error", requestId: string, msg: string, extra?: unknown): void {
  const line = JSON.stringify({ level, requestId, msg, ...(extra ? { extra } : {}) });
  if (level === "error") {
    console.error(line);
  } else {
    console.log(line);
  }
}

// Once per isolate: the shared secret (migration 0074), read through the
// service-role client.
const checkSecret = createFunctionSecretCheck(rpcSecretLoader(createServiceRoleClient), {
  onLoadError: (message) => log("error", "function-secret", message),
});

Deno.serve(async (req: Request) => {
  const refused = await checkSecret(req.headers);
  if (refused) return refusalResponse(refused);
  const requestId = crypto.randomUUID();

  if (req.method !== "POST") {
    return jsonError(405, "method_not_allowed", "Only POST is supported.", requestId);
  }

  let body: unknown = {};
  const text = await req.text();
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      return jsonError(400, "invalid_json", "Request body must be valid JSON.", requestId);
    }
  }

  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) {
    // The validation detail stays in the log, not the reply (security
    // audit CI-08: it describes the request schema).
    log("error", requestId, "request failed validation", { issues: parsed.error.flatten() });
    return jsonError(400, "invalid_request", "Request failed validation.", requestId);
  }

  const classified = classifyAggregateRequest(parsed.data);
  if (!classified.ok) {
    return jsonError(400, "invalid_request", classified.reason, requestId);
  }
  const request = classified.request;

  try {
    const client = createServiceRoleClient();

    let eventIds: string[];
    if (request.mode === "single-by-id") {
      eventIds = [request.eventId];
    } else if (request.mode === "single-by-provider") {
      const resolvedEventId = await resolveEventIdFromProvider(
        client,
        request.provider,
        request.providerEventId,
      );
      if (!resolvedEventId) {
        return jsonError(
          404,
          "event_not_found",
          `No known event for provider="${request.provider}" providerEventId="${request.providerEventId}".`,
          requestId,
        );
      }
      eventIds = [resolvedEventId];
    } else {
      eventIds = await fetchEventIdsWithRecentReports(client, request.sinceHours);
    }

    log("info", requestId, "starting", {
      eventCount: eventIds.length,
      mode: request.mode,
    });

    const results: EventResult[] = [];
    for (const eventId of eventIds) {
      try {
        const result = await aggregateOneEvent(client, eventId);
        results.push(result);
        log("info", requestId, "event done", result);
      } catch (err) {
        // One bad event must not abort the whole sweep — same "tolerant of
        // partial failure" spirit as the feed-ingestion function's own
        // brief ("tolerant of feed downtime and duplicate events"):
        // partial progress beats an all-or-nothing failure for a batch job
        // like this.
        log("error", requestId, "event failed", {
          eventId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return new Response(JSON.stringify({ data: { requestId, results } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  } catch (err) {
    log("error", requestId, "unhandled error", {
      error: err instanceof Error ? err.message : String(err),
    });
    return jsonError(500, "internal_error", "Unexpected error.", requestId);
  }
});
