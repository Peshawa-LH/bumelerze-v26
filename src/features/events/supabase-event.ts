import { useQuery, type QueryClient } from "@tanstack/react-query";

import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";

import { normalizeSupabaseEventRow } from "./normalize";
import {
  lookupState,
  retryLookup,
  withLookupTimeout,
  type EventLookupState,
} from "./event-lookup";
import {
  eventsWithSourcesRowSchema,
  primarySourceRowSchema,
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
 * Fetches an event by its canonical bml id straight from Supabase (the
 * `/event/[id]` cold-start fallback for a bml id no cached feed knows —
 * `app/(tabs)/(home,map,sensor,profile,settings)/event/[id].tsx`'s own routing doc comment). Two selects, same shape
 * as `resolveBumelerzeId`'s own two-step join, just walked in the other
 * direction:
 *  1. `events_with_sources` (migration 0023) by `bumelerze_id` — every
 *     canonical field this screen needs, in one row.
 *  2. `event_source_records` (migration 0023) by `event_id`, earliest
 *     `fetched_at` first — the ORIGINAL provider sighting, for
 *     provenance/citation (same "first-seen" ordering
 *     `events_with_sources`' own `sources` jsonb_agg uses).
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
    .from("event_source_records")
    .select("provider, provider_event_id, fetched_at")
    .eq("event_id", parsedEvent.data.event_id)
    .order("fetched_at", { ascending: true })
    .limit(1)
    .retry(false)
    .maybeSingle();

  const parsedSource = sourceError
    ? null
    : (() => {
        const result = primarySourceRowSchema.safeParse(sourceRow);
        return result.success ? result.data : null;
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
