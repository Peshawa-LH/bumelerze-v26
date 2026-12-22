import { useCallback, useMemo, useState } from "react";

import { DEFAULT_PLACE_ID, gazetteerPlaceById, type Place } from "@/features/geo";
import { useUserDistanceAnchor } from "@/features/location";
import { usePrefsStore } from "@/features/onboarding";
import { roundFeltCoordinate } from "./location-precision";
import type { FeltLocation, LocationQuality } from "./types";

export interface UseFeltLocationResult {
  location: FeltLocation;
  /** True when the GPS fix supplied the location (no manual picker shown). */
  isGps: boolean;
  /** Meaningful only when `!isGps` — the place picked (or pre-selected) in
   * the inline place search. Always a real place, never a state that would
   * block submission. */
  manualPlace: Place;
  setManualPlace: (place: Place) => void;
}

/**
 * Resolves the location to attach to a felt report (the v1 spec §4.6): a GPS
 * fix if permission is already granted (read-only check, reused from
 * `features/location` — never itself prompts, matching that hook's own
 * no-surprise-prompt contract), else a place the reader picks with the place
 * search. That place starts as the silent background reference place (the
 * nearest main town to the last fix, else Hawler), so tier 1's one-tap
 * submission is never blocked waiting on a choice. Only lat/lon and the
 * quality are uploaded; the place id is local bookkeeping. A GPS fix is
 * rounded to about 100 m here already, so the offline queue never holds a
 * finer position (migration 0083). Without a fix the quality is "manual",
 * or "default" while the place is only the untouched fallback town
 * (`placeQualityWithoutFix`, migration 0093): such a report is counted but
 * not mapped until the person names the town.
 */
export function useFeltLocation(): UseFeltLocationResult {
  const userFix = useUserDistanceAnchor();
  const referencePlace = usePrefsStore((state) => state.referencePlace);
  const referenceSource = usePrefsStore((state) => state.referenceSource);
  const referenceCheckedAt = usePrefsStore((state) => state.referenceCheckedAt);
  const referenceOutOfRange = usePrefsStore((state) => state.referenceOutOfRange);
  const [placeChosen, setPlaceChosen] = useState(false);
  const [manualPlace, setManualPlaceState] = useState<Place>(
    () =>
      (referencePlace ? gazetteerPlaceById(referencePlace.placeId) : null) ??
      gazetteerPlaceById(DEFAULT_PLACE_ID) ??
      FALLBACK_PLACE,
  );

  const location = useMemo<FeltLocation>(() => {
    if (userFix.hasFix) {
      return {
        quality: "gps",
        lat: roundFeltCoordinate(userFix.lat),
        lon: roundFeltCoordinate(userFix.lon),
      };
    }
    return {
      quality: placeQualityWithoutFix({
        placeChosen,
        placeId: manualPlace.id,
        referencePlaceId: referencePlace?.placeId ?? null,
        referenceSource,
        referenceCheckedAt,
        referenceOutOfRange,
      }),
      lat: manualPlace.lat,
      lon: manualPlace.lon,
      placeId: manualPlace.id,
    };
  }, [
    userFix,
    manualPlace,
    placeChosen,
    referencePlace,
    referenceSource,
    referenceCheckedAt,
    referenceOutOfRange,
  ]);

  const setManualPlace = useCallback((place: Place) => {
    setPlaceChosen(true);
    setManualPlaceState(place);
  }, []);

  return { location, isGps: userFix.hasFix, manualPlace, setManualPlace };
}

export interface PlaceWithoutFix {
  /** The person picked a place in the search (even the same town). */
  placeChosen: boolean;
  /** The place the report would be sent with. */
  placeId: string;
  /** The background reference place (prefs), null when none is stored. */
  referencePlaceId: string | null;
  referenceSource: "auto" | "manual";
  /** When a device fix last checked the reference place; null = never. */
  referenceCheckedAt: number | null;
  /** The last fix was outside every town's range. */
  referenceOutOfRange: boolean;
}

/**
 * The quality of a felt report sent without a location fix (migration 0093,
 * first-visitor walk F-1): "default" when nothing but the silent fallback
 * town stands behind the place — the person never chose one here or in
 * settings, and no fix ever put them near that town (never checked, or
 * checked and found outside every town). Otherwise "manual": a place the
 * person chose, or the nearest town to an earlier fix.
 */
export function placeQualityWithoutFix(input: PlaceWithoutFix): LocationQuality {
  if (input.placeChosen || input.referenceSource === "manual") {
    return "manual";
  }
  if (input.placeId !== DEFAULT_PLACE_ID) {
    return "manual";
  }
  if (input.referencePlaceId !== null && input.referencePlaceId !== DEFAULT_PLACE_ID) {
    return "manual";
  }
  const fixPutThemHere = input.referenceCheckedAt !== null && !input.referenceOutOfRange;
  return fixPutThemHere ? "manual" : "default";
}

/** Unreachable in practice (Hawler is in the bundled gazetteer); keeps the
 * state non-null so a report is never created without a location. */
const FALLBACK_PLACE: Place = {
  id: DEFAULT_PLACE_ID,
  kind: "city",
  lat: 36.19,
  lon: 44.01,
  names: { en: "Hawler" },
};
