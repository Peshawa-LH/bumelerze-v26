// Which agency's values an earthquake shows. One place, so the order can
// change without a search: `ingest-channel.ts` calls it after every change
// and `db.ts` writes the result. The database's own election
// (`reelect_event_canonical`, `provider_rank`) has the same agency order.
//
// The order (agreed with the owner, 2026-12-26):
//  1. For the magnitude, a reviewed moment magnitude (Mw).
//  2. For a small earthquake, the nearest national network.
//  3. ISC's own reviewed bulletin.
//  4. USGS, then EMSC, then GEOFON, as on Home.
//  5. A record ISC only passes on (IDC, AFAD, ...): used when no other agency
//     lists the earthquake. It arrives about two weeks later and replaced
//     better values: 4.9 mb became 4.1 MS with a fixed depth of 0 km.

import type { StoredSourceRecord } from "./types.ts";

const NEAREST_NETWORKS = new Set(["ISN", "ISK", "TEH", "THR", "AFAD"]);

/** Small = no agency gives this much. USGS lists nothing below it here. */
const SMALL_BELOW_MAGNITUDE = 4.0;

/** KEEP IN SYNC with `public.provider_rank`. */
const PROVIDER_ORDER: Record<string, number> = {
  manual: 0,
  usgs: 1,
  emsc: 2,
  geofon: 3,
  afad: 4,
  irsc: 5,
  kur: 6,
  isc: 7,
  iscgem: 8,
};

const RANK = {
  reviewedMw: 1,
  nearestNetwork: 2,
  iscBulletin: 3,
  provider: 10,
  passedOnByIsc: 100,
} as const;

/** `author` is who made the value in question: place and magnitude can have
 * different authors in one ISC row (e.g. Author=AFAD, MagAuthor=ISK). */
function isPassedOnByIsc(record: StoredSourceRecord, author: string | null): boolean {
  return record.provider === "isc" && author?.toUpperCase() !== "ISC";
}

function rankFor(
  record: StoredSourceRecord,
  author: string | null,
  isSmall: boolean,
): number {
  if (isPassedOnByIsc(record, author)) return RANK.passedOnByIsc;
  if (isSmall && author !== null && NEAREST_NETWORKS.has(author.toUpperCase())) {
    return RANK.nearestNetwork;
  }
  if (record.provider === "isc") return RANK.iscBulletin;
  return RANK.provider + (PROVIDER_ORDER[record.provider] ?? 9);
}

/** Mw, Mww, Mwr, Mwc, ...: agencies spell the suffix differently. */
function isReviewedMw(record: StoredSourceRecord): boolean {
  return (
    record.reviewStatus === "reviewed" &&
    record.parsedMagType?.toUpperCase().startsWith("MW") === true
  );
}

function magnitudeRank(record: StoredSourceRecord, isSmall: boolean): number {
  const rank = rankFor(record, record.magnitudeAuthor, isSmall);
  return rank !== RANK.passedOnByIsc && isReviewedMw(record) ? RANK.reviewedMw : rank;
}

interface RankedPick {
  record: StoredSourceRecord;
  rank: number;
}

/** Shared tie-break for both field groups: lower `rank` wins; among equal
 * ranks, a `reviewed` record beats an `automatic` one, then the
 * most-recently-fetched record wins (a later poll's revision supersedes an
 * earlier one), then `sourceRecordId` (stable, deterministic final
 * tie-break — never actually observed to matter, but removes any
 * dependence on array iteration order). */
function pickBest(candidates: RankedPick[]): StoredSourceRecord | null {
  let best: RankedPick | null = null;
  for (const candidate of candidates) {
    if (best === null) {
      best = candidate;
      continue;
    }
    if (candidate.rank !== best.rank) {
      if (candidate.rank < best.rank) best = candidate;
      continue;
    }
    const candidateReviewed = candidate.record.reviewStatus === "reviewed";
    const bestReviewed = best.record.reviewStatus === "reviewed";
    if (candidateReviewed !== bestReviewed) {
      if (candidateReviewed) best = candidate;
      continue;
    }
    if (candidate.record.fetchedAtMs !== best.record.fetchedAtMs) {
      if (candidate.record.fetchedAtMs > best.record.fetchedAtMs) best = candidate;
      continue;
    }
    if (candidate.record.sourceRecordId < best.record.sourceRecordId) {
      best = candidate;
    }
  }
  return best?.record ?? null;
}

export interface DerivedFields {
  originTimeMs: number;
  lat: number;
  lon: number;
  depthKm: number | null;
  place: string | null;
  locationSourceId: string;
  magnitude: number | null;
  magType: string | null;
  magnitudeSourceId: string | null;
}

/**
 * Computes the canonical per-field values for one event from ALL of its
 * (non-deleted) `event_source_records`. Two independent picks, matching the
 * plan's own framing exactly ("Origin time: follows location"): a LOCATION
 * pick supplies origin_time + lat/lon + depth + place together (they always
 * come from the same origin solution — never mixed across sources), and a
 * SEPARATE magnitude pick supplies (magnitude, magType) together (never a
 * magnitude value from one record paired with another record's type).
 *
 * Only records an agency stands behind take part: an unverified record
 * (sent from an app, not yet checked at the agency) is left out, the rule
 * the database's own election (`reelect_event_canonical`) already has. So
 * a made-up "Mw" record can never outrank an agency's magnitude.
 *
 * Returns `null` for the whole result only when there are no eligible
 * source records at all (every one deleted or unverified) — the caller (`db.ts`) then
 * leaves the event's existing canonical fields untouched rather than
 * nulling out a NOT-NULL column.
 */
export function deriveCanonicalFields(
  sourceRecords: readonly StoredSourceRecord[],
): DerivedFields | null {
  const eligible = sourceRecords.filter(
    (r) => r.verified && r.reviewStatus !== "deleted",
  );
  if (eligible.length === 0) {
    return null;
  }

  const isSmall = !eligible.some(
    (r) =>
      (r.parsedMagnitude ?? 0) >= SMALL_BELOW_MAGNITUDE &&
      !isPassedOnByIsc(r, r.magnitudeAuthor),
  );

  const locationPick = pickBest(
    eligible.map((record) => ({
      record,
      rank: rankFor(record, record.authorAgency, isSmall),
    })),
  );
  // `eligible.length > 0` guarantees `locationPick` is non-null.
  const location = locationPick as StoredSourceRecord;

  const magnitudeCandidates = eligible.filter((r) => r.parsedMagnitude !== null);
  const magnitudePick = pickBest(
    magnitudeCandidates.map((record) => ({
      record,
      rank: magnitudeRank(record, isSmall),
    })),
  );

  return {
    originTimeMs: location.parsedOriginTimeMs,
    lat: location.parsedLat,
    lon: location.parsedLon,
    depthKm: location.parsedDepthKm,
    place: location.parsedPlace,
    locationSourceId: location.sourceRecordId,
    magnitude: magnitudePick?.parsedMagnitude ?? null,
    magType: magnitudePick?.parsedMagType ?? null,
    magnitudeSourceId: magnitudePick?.sourceRecordId ?? null,
  };
}
