# aggregate-felt-cells

Supabase Edge Function (Deno) that recomputes `felt_cells` rows — the CDI
aggregates the felt-map (`src/features/feltmap/`, reading
`felt_cells_public`) displays — from `felt_reports`/`felt_report_details`.

## Why this shape

- **The CDI math is not reimplemented here.** `felt-aggregation/` in this
  folder is a verbatim, hand-synced copy of `src/lib/felt-aggregation/`
  (the RN app's own pure-TS CDI library) — Deno can't resolve the app's
  `@/features/felt/types` path alias, so the source lib can't be imported
  unchanged; see `felt-aggregation/answer-types.ts`'s doc comment for the
  full vendoring story. `src/lib/felt-aggregation/__tests__/
  vendored-sync.test.ts` feeds golden fixtures through BOTH copies and
  asserts identical output, so a drift between them fails a jest test
  rather than silently shipping a different number on the map than the
  science pack specifies.
- **This function's own code (`db.ts`, `aggregate-event.ts`,
  `cell-extras.ts`, `index.ts`) is the "caller" layer the source lib's
  README describes**: resolving reports to (event, geohash) cells,
  triggering the p6 city-refinement pass, computing the two JSONB columns
  the CDI module deliberately doesn't own (`damage_dist`, `ground_effects`
  — plain frequency counts, no CDI/EMS weighting), and the idempotent
  version-write path.
- **One report per reporter per event** (migration 0073), before any cell
  is built: the reporter is the report's account (`user_id`, present on
  every report since 0073 requires a session), else its legacy device id. A
  tier-2 report (with details) beats a tier-1 one; within a tier the latest
  `created_at` wins (`aggregate-event.ts`'s `onePerReporter`). The vendored
  `aggregateCell` still dedupes inside a cell, but only there; without this
  step one person with several device ids counted once in every cell they
  reported into.
- **Only placed reports make cells** (migration 0093): a report sent without
  any location (`location_quality = 'default'`, the fallback town only) is
  left out of every cell and of the shaking estimate; it still counts in the
  hub. When its own session names the town (`set_felt_report_place`) it
  becomes `manual`, and the event is queued in `felt_cells_refresh`.
- **Minimal-ops, HTTP-invoked.** No queue, no dedicated scheduler process —
  just a POST endpoint. The `pg_cron` job `aggregate_felt_cells` (migration
  0017) calls it every 5 minutes in sweep mode (empty body); the debounce and
  the skip-if-unchanged write below keep that cheap.

## Request / response

Every call carries the shared secret in the header
`x-bumelerze-function-secret` (migration 0074; the cron job sends it through
`public.call_edge_function`). It is checked before the body is read: missing
or wrong gets 401 `{"error":"unauthorized"}`, an unreadable secret 503
(`../_shared/function-secret.ts`).

```
POST /functions/v1/aggregate-felt-cells
{ "eventId": "<uuid>" }              -- recompute one event now
{ "provider": "usgs", "providerEventId": "us1000abcd" }
                                      -- recompute the event known by this
                                         (provider, provider_event_id) pair,
                                         resolved via event_source_records
                                         (migration 0011 — the caller may
                                         not have the canonical uuid yet)
{ "sinceHours": 48 }                 -- sweep events w/ reports in 48h (default 24)
{}                                    -- sweep, default 24h lookback
```

`eventId` and `provider`/`providerEventId` are mutually exclusive; `provider`
and `providerEventId` must be supplied together. See `event-key.ts`'s
`classifyAggregateRequest` for the exact rules (unit-tested independently of
the zod/Deno layer) and `db.ts`'s `resolveEventIdFromProvider` for the
lookup. An unknown (provider, providerEventId) pair returns
`404 event_not_found`, not a 500 — nothing to aggregate is an expected,
not exceptional, case.

Success: `{ "data": { "requestId", "results": [{ eventId, debounced, cellsComputed, cellsWritten, cellsUnchanged }] } }`.
Failure: `{ "error": { "code", "message", "requestId", "details"? } }` (zod
validation errors land here with `code: "invalid_request"`).

## Idempotency

Two independent mechanisms, so the function is idempotent per event:

1. **>=60s debounce** (the felt-report method's aggregation step) —
   `aggregate-event.ts`'s `isDebounced`: an event whose latest stored cell
   is younger than 60s is skipped entirely for this invocation.
2. **Skip-if-unchanged write** — `cellRowUnchanged` compares a freshly
   computed cell against the latest stored version (ignoring `version`/
   `computed_at`) and only inserts a new version row when the content
   actually differs. Replaying the exact same underlying report data —
   whether a retried request or a sweep re-selecting an event nothing new
   happened to — writes nothing, so `felt_cells`'s version history only
   grows when a recompute genuinely changed something.

## Many reports (migration 0099)

The REST server answers with at most 1,000 rows and refuses very long
addresses, so reports and cells are read in pages, details 200 reports at a
time, and new cells are inserted 500 at a time (`db.ts`). The sweep asks
`felt_map_due()` for the earthquakes whose reports changed since their map was
last worked out, and stores how it ended (`felt_map_ran()`);
`ops_check_felt_map()` opens a warning when no run ended well for 20 minutes.
After a change of the method itself, empty `public.felt_map_events`.

## What's NOT here

Same boundary as `src/lib/felt-aggregation/README.md`'s "What is
deliberately NOT here": the IMS-25 diagnostic path (`ems_int`,
`ems_range`, `ems_method` — always written `null`/omitted by this
function), the Bumelerze-specific cartoon-correction table, and the
report-to-event association job (this function only touches reports that
already have `event_id` set).
