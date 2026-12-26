// ingest-events — Supabase Edge Function (Deno).
//
// Scheduled (pg_cron + pg_net, same wiring as `aggregate-felt-cells` —
// migration 0024) server-side poller for the four buildable channels
// (the ingestion plan §5): EMSC/USGS every 60s, GEOFON every 5
// min, ISC once daily. Replaces every phone polling every agency directly
// (~180,000 requests/hour at 1,000 users) with three requests/minute plus
// one daily bulletin sweep, from one server — the client's own direct-fetch
// path (`src/features/events/`) is UNCHANGED and stays wired as the
// fallback for when this backend is unreachable (brief: "a Supabase
// outage does not leave people without earthquake data during an
// earthquake").
//
// Invocation (HTTP POST):
//   POST /functions/v1/ingest-events
//   { "channel": "emsc" | "usgs" | "geofon" | "isc" }
// with the shared secret in the header x-bumelerze-function-secret
// (migration 0074; the cron jobs send it through
// public.call_edge_function()). It is checked first, before the method or
// the body: missing or wrong -> 401 {"error":"unauthorized"}, unreadable ->
// 503 {"error":"unavailable"} (_shared/function-secret.ts).
//
// Response: `{ "data": { "requestId", "summary": ChannelIngestSummary } }`
// on success, `{ "error": { "code", "message", "requestId", "details"? } }`
// on failure — same standardized envelope as `aggregate-felt-cells`.
//
// Idempotency: proven at three layers (see `README.md` for the fuller
// story) — (1) `event_source_records`' own (provider, provider_event_id)
// unique index, (2) `matching.ts`'s `sourceRecordChanged` skip-if-unchanged
// check (a re-fetch of an unrevised record writes nothing), (3)
// `upsert_event_from_client`'s own existing idempotent-retry short-circuit.
// Replaying the exact same channel fetch twice in a row produces the exact
// same database state, never a duplicate event or a duplicate source
// record.

import { z } from "npm:zod@3.25.76";

import {
  createFunctionSecretCheck,
  refusalResponse,
  rpcSecretLoader,
} from "../_shared/function-secret.ts";
import { CHANNELS, isChannelId } from "./channels.ts";
import {
  applyDerivedFields,
  createReserveStore,
  createServiceRoleClient,
  createSourceRecordViaEventRegistry,
  fetchSourceRecordsForEvent,
  findSourceRecord,
  findSourceRecords,
  recordFeedHeartbeat,
  updateSourceRecord,
} from "./db.ts";
import type { FeedHeartbeat } from "./heartbeat.ts";
import { ingestChannel, type Db } from "./ingest-channel.ts";
import { writeReserveList } from "./reserve-list.ts";
import type { ChannelId } from "./types.ts";

const RequestSchema = z
  .object({
    channel: z.string().min(1),
  })
  .strict();

function jsonError(
  status: number,
  code: string,
  message: string,
  requestId: string,
  details?: unknown,
): Response {
  return new Response(
    JSON.stringify({
      error: { code, message, requestId, ...(details ? { details } : {}) },
    }),
    { status, headers: { "content-type": "application/json" } },
  );
}

function log(
  level: "info" | "error",
  requestId: string,
  msg: string,
  extra?: unknown,
): void {
  const line = JSON.stringify({ level, requestId, msg, ...(extra ? { extra } : {}) });
  if (level === "error") {
    console.error(line);
  } else {
    console.log(line);
  }
}

/** Best effort, never throws: the heartbeat (migration 0067) witnesses the
 * run for the watchdog; a problem writing it is logged, not propagated. */
async function heartbeat(
  requestId: string,
  provider: ChannelId,
  value: FeedHeartbeat,
): Promise<void> {
  try {
    await recordFeedHeartbeat(createServiceRoleClient(), provider, value);
  } catch (error) {
    log("error", requestId, "heartbeat failed", {
      channel: provider,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Best effort, never throws: the reserve copy for phones an agency does not
 * answer (reserve-list.ts, migration 0097). */
async function reserveList(requestId: string): Promise<void> {
  try {
    if (await writeReserveList(createReserveStore(createServiceRoleClient()))) {
      log("info", requestId, "reserve list written");
    }
  } catch (error) {
    log("error", requestId, "reserve list failed", {
      error: error instanceof Error ? error.message : String(error),
    });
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
      return jsonError(
        400,
        "invalid_json",
        "Request body must be valid JSON.",
        requestId,
      );
    }
  }

  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) {
    // The validation detail stays in the log, not the reply (security
    // audit CI-08: it describes the request schema).
    log("error", requestId, "request failed validation", {
      issues: parsed.error.flatten(),
    });
    return jsonError(400, "invalid_request", "Request failed validation.", requestId);
  }

  if (!isChannelId(parsed.data.channel)) {
    return jsonError(
      400,
      "unknown_channel",
      `Unknown channel "${parsed.data.channel}". Known channels: ${Object.keys(CHANNELS).join(", ")}.`,
      requestId,
    );
  }
  const channelDef = CHANNELS[parsed.data.channel];

  try {
    const fetchResult = await channelDef.fetch(Date.now());
    log("info", requestId, "fetched", {
      channel: fetchResult.channel,
      fetched: fetchResult.records.length,
      skippedParsing: fetchResult.skippedCount,
      // "no events" said with an empty body (204) vs. with an empty list.
      emptyBody: fetchResult.emptyBody === true,
      border: fetchResult.border,
      late: fetchResult.late,
    });
    if (fetchResult.late?.error) {
      log("error", requestId, "late records request failed", {
        channel: fetchResult.channel,
        error: fetchResult.late.error,
      });
    }
    if (fetchResult.border?.error) {
      log("error", requestId, "border request failed", {
        channel: fetchResult.channel,
        error: fetchResult.border.error,
      });
    }

    const client = createServiceRoleClient();
    const db: Db = {
      findSourceRecord: (provider, providerEventId) =>
        findSourceRecord(client, provider, providerEventId),
      findSourceRecords: (provider, providerEventIds) =>
        findSourceRecords(client, provider, providerEventIds),
      updateSourceRecord: (sourceRecordId, record) =>
        updateSourceRecord(client, sourceRecordId, record),
      createSourceRecordViaEventRegistry: (record) =>
        createSourceRecordViaEventRegistry(client, record),
      fetchSourceRecordsForEvent: (eventId) =>
        fetchSourceRecordsForEvent(client, eventId),
      applyDerivedFields: (eventId, derived) =>
        applyDerivedFields(client, eventId, derived),
    };

    const summary = await ingestChannel(fetchResult, db);
    if (summary.lookupError) {
      log("error", requestId, "reading the known records together failed", {
        channel: summary.channel,
        error: summary.lookupError,
      });
    }
    log("info", requestId, "done", {
      channel: summary.channel,
      created: summary.created,
      updated: summary.updated,
      unchanged: summary.unchanged,
      errors: summary.errors,
    });
    await heartbeat(requestId, channelDef.provider, {
      ok: true,
      summary,
      emptyBody: fetchResult.emptyBody === true,
      border: fetchResult.border,
    });
    await reserveList(requestId);

    return new Response(JSON.stringify({ data: { requestId, summary } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  } catch (err) {
    // A whole-channel failure (feed unreachable, HTTP error after the
    // bounded retry in http.ts is exhausted, malformed top-level payload) —
    // logged and reported, never thrown past this handler. The next
    // scheduled cron tick for this channel is the retry (see http.ts's own
    // header comment on why this function does not itself build a longer
    // backoff loop).
    const message = err instanceof Error ? err.message : String(err);
    log("error", requestId, "channel failed", { channel: channelDef.id, error: message });
    // The failure itself is the heartbeat's news: the watchdog opens an
    // alert once a feed has had no successful run for an hour (D-2).
    await heartbeat(requestId, channelDef.provider, { ok: false, error: message });
    // A fixed text: the reason (upstream address, status) stays in the log
    // and the heartbeat (security audit CI-08).
    return jsonError(
      502,
      "channel_fetch_failed",
      `Channel "${channelDef.id}" failed; see the function log.`,
      requestId,
    );
  }
});
