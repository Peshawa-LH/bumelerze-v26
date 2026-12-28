import { useQuery, type QueryClient } from "@tanstack/react-query";

import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";

import { KNOWN_EVENT_PROVIDERS, normalizeSupabaseEventRow } from "./normalize";
import {
  lookupState,
  retryLookup,
  withLookupTimeout,
  type EventLookupState,
} from "./event-lookup";
import {
  eventsWithSourcesRowSchema,
  eventSourcesRowSchema,
  type EventSourceRecord,
} from "./supabase-event-schema";
import type { Event } from "./types";

export type { EventsWithSourcesRow, PrimarySourceRow } from "./supabase-event-schema";
// Re-exported here too (its "real" home is `normalize.ts`, alongside every
// other provider's normalizer — see that module's own doc comment) so
// every OTHER Supabase-row concern (the fetch, the hook, the row schemas)
// keeps living in this one file, mirroring `usgs.ts`'s own "fetch module
// re-exports nothing, calls into normalize.ts" split, just with the schema
// held in its own file since (unlike USGS/EMSC/GEOFON) two different row
// shapes feed one normalizer here.
export { normalizeSupabaseEventRow };

/**
 * The agency the page names as "Source": the one whose magnitude is shown
 * (review HE-11), or the first one the app can name when it is another
 * (`Event.provenance` knows USGS, EMSC and GEOFON).
 */
export function pickPrimarySource(
  records: readonly EventSourceRecord[],
  magnitudeSourceId: string | null,
): EventSourceRecord | null {
  const known = (record: EventSourceRecord) =>
    (KNOWN_EVENT_PROVIDERS as readonly string[]).includes(record.provider);
  const oldestFirst = [...records].sort((a, b) =>
    a.fetched_at.localeCompare(b.fetched_at),
  );
  return (
    oldestFirst.find(
      (record) => record.source_record_id === magnitudeSourceId && known(record),
    ) ??
    oldestFirst.find(known) ??
    oldestFirst[0] ??
    null
  );
}

/**
 * Fetches an event by its canonical bml id straight from Supabase (the
 * `/event/[id]` cold-start fallback for a bml id no cached feed knows —
 * `app/(tabs)/(home,map,sensor,profile,settings)/event/[id].tsx`'s own routing doc comment). Two selects, same shape
 * as `resolveBumelerzeId`'s own two-step join, just walked in the other
 * direction:
 *  1. `events_with_sources` (migration 0023) by `bumelerze_id` — every
 *     canonical field this screen needs, in one row.
 *  2. `events` with its `event_source_records` — which agency's record to
 *     name as the source (`pickPrimarySource`).
 * Returns `null` only when the server answered that it has no such event (or
 * Supabase is not configured). Throws when it could not answer: a link opened
 * on a bad connection must not say "not found" (review finding HE-3).
 */
export async function fetchSupabaseEventByBumelerzeId(
  bumelerzeId: string,
): Promise<Event | null> {
  const client = getSupabaseClient();
  if (!client) {
    return null;
  }

  const { data: eventRow, error: eventError } = await client
    .from("events_with_sources")
    .select(
      "event_id, bumelerze_id, origin_time, lat, lon, depth_km, magnitude, mag_type, place, updated_at",
    )
    .eq("bumelerze_id", bumelerzeId)
    // Tried again by the hook, once: the library's own tries took 7 seconds.
    .retry(false)
    .maybeSingle();

  if (eventError) {
    throw new Error(eventError.message);
  }
  if (eventRow === null) {
    return null;
  }
  const parsedEvent = eventsWithSourcesRowSchema.safeParse(eventRow);
  if (!parsedEvent.success) {
    throw new Error("Unreadable event row");
  }

  const { data: sourceRow, error: sourceError } = await client
    .from("events")
    .select(
      "magnitude_source_id, records:event_source_records!event_source_records_event_id_fkey(source_record_id, provider, provider_event_id, fetched_at)",
    )
    .eq("event_id", parsedEvent.data.event_id)
    .retry(false)
    .maybeSingle();

  const parsedSource = sourceError
    ? null
    : (() => {
        const result = eventSourcesRowSchema.safeParse(sourceRow);
        return result.success
          ? pickPrimarySource(result.data.records, result.data.magnitude_source_id)
          : null;
      })();

  return normalizeSupabaseEventRow(parsedEvent.data, parsedSource);
}

export function supabaseEventByBumelerzeIdQueryKey(
  bumelerzeId: string,
): readonly [string, string, string] {
  return ["events", "byBumelerzeId", bumelerzeId] as const;
}

/**
 * The page is about to switch from the agency's address of an earthquake to
 * its Bumelerze one: what it shows stays while the server is asked, and when
 * the server cannot be reached. Saved as old, so it is always asked again.
 */
export function keepEventForBumelerzeId(
  client: QueryClient,
  event: Event,
  bumelerzeId: string,
): void {
  const queryKey = supabaseEventByBumelerzeIdQueryKey(bumelerzeId);
  if (!client.getQueryData(queryKey)) {
    client.setQueryData(queryKey, { ...event, bumelerzeId }, { updatedAt: 1 });
  }
}

export interface UseEventByBumelerzeIdResult extends EventLookupState {
  event: Event | null;
}

/**
 * `/event/[id]` cold-start bml-id lookup — only fires when `enabled` is
 * true (the caller has already checked every cached feed/alias and come up
 * empty), mirroring `queries.ts`'s own `useEventById`'s "enabled guarantees
 * we actually need this network request" convention.
 */
export function useEventByBumelerzeId(
  bumelerzeId: string | undefined,
  enabled: boolean,
): UseEventByBumelerzeIdResult {
  const active = isSupabaseConfigured() && enabled && Boolean(bumelerzeId);

  const query = useQuery({
    queryKey: supabaseEventByBumelerzeIdQueryKey(bumelerzeId ?? ""),
    queryFn: () =>
      withLookupTimeout(() => fetchSupabaseEventByBumelerzeId(bumelerzeId as string)),
    enabled: active,
    retry: retryLookup,
  });

  return {
    event: query.data ?? null,
    ...lookupState(query, active),
  };
}
