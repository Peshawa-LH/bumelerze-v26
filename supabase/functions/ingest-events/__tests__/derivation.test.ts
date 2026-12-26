import { readFileSync } from "fs";
import { join } from "path";

import { deriveCanonicalFields } from "../derivation";
import type { StoredSourceRecord } from "../types";

function sourceRecord(overrides: Partial<StoredSourceRecord> = {}): StoredSourceRecord {
  return {
    sourceRecordId: "src-1",
    eventId: "event-1",
    provider: "emsc",
    providerEventId: "emsc-1",
    parsedOriginTimeMs: 1_700_000_000_000,
    parsedLat: 36.19,
    parsedLon: 44.01,
    parsedDepthKm: 10,
    parsedMagnitude: 4.0,
    parsedMagType: "ml",
    parsedPlace: "Erbil",
    authorAgency: "EMSC",
    magnitudeAuthor: "EMSC",
    reviewStatus: "automatic",
    verified: true,
    fetchedAtMs: 1_700_000_000_000,
    ...overrides,
  };
}

/** The four records of one real earthquake (bml202603gc, 1 December 2026). */
const GEOFON = sourceRecord({
  sourceRecordId: "geofon",
  provider: "geofon",
  authorAgency: "GFZ",
  magnitudeAuthor: "GFZ",
  parsedMagnitude: 4.89,
  parsedMagType: "mb",
  fetchedAtMs: 1,
});
const USGS = sourceRecord({
  sourceRecordId: "usgs",
  provider: "usgs",
  authorAgency: "US",
  magnitudeAuthor: "US",
  parsedMagnitude: 4.9,
  parsedMagType: "mb",
  reviewStatus: "reviewed",
  fetchedAtMs: 2,
});
const EMSC = sourceRecord({
  sourceRecordId: "emsc",
  provider: "emsc",
  parsedMagnitude: 4.9,
  parsedMagType: "mb",
  fetchedAtMs: 3,
});
const ISC_FROM_IDC = sourceRecord({
  sourceRecordId: "isc-idc",
  provider: "isc",
  authorAgency: "IDC",
  magnitudeAuthor: "IDC",
  parsedMagnitude: 4.1,
  parsedMagType: "MS",
  parsedDepthKm: 0,
  reviewStatus: "reviewed",
  fetchedAtMs: 4,
});
const ISC_BULLETIN = sourceRecord({
  sourceRecordId: "isc-own",
  provider: "isc",
  authorAgency: "ISC",
  magnitudeAuthor: "ISC",
  parsedMagnitude: 4.8,
  parsedMagType: "mb",
  parsedDepthKm: 12,
  reviewStatus: "reviewed",
  fetchedAtMs: 5,
});

function chosen(...records: StoredSourceRecord[]) {
  const both = [records, [...records].reverse()].map((list) => {
    const result = deriveCanonicalFields(list);
    return [result?.magnitudeSourceId, result?.locationSourceId];
  });
  expect(both[0]).toEqual(both[1]);
  return both[0];
}

describe("which agency gives the values (order agreed with the owner, 2026-12-26)", () => {
  it("USGS, then EMSC, then GEOFON, as on Home", () => {
    expect(chosen(GEOFON, USGS, EMSC)).toEqual(["usgs", "usgs"]);
    expect(chosen(GEOFON, EMSC)).toEqual(["emsc", "emsc"]);
    expect(chosen(GEOFON)).toEqual(["geofon", "geofon"]);
  });

  it("a record ISC passes on from IDC never replaces a value, nor its depth 0", () => {
    const result = deriveCanonicalFields([GEOFON, USGS, EMSC, ISC_FROM_IDC]);
    expect(result).toMatchObject({ magnitude: 4.9, magType: "mb", depthKm: 10 });
    expect(chosen(GEOFON, ISC_FROM_IDC)).toEqual(["geofon", "geofon"]);
  });

  it("nor one it passes on from a local network, even as a reviewed Mw", () => {
    const passedOn = {
      ...ISC_FROM_IDC,
      authorAgency: "AFAD",
      magnitudeAuthor: "AFAD",
      parsedMagType: "Mw",
    };
    expect(chosen(USGS, passedOn)).toEqual(["usgs", "usgs"]);
  });

  it("nor one whose author ISC does not name", () => {
    const unnamed = { ...ISC_FROM_IDC, authorAgency: null, magnitudeAuthor: null };
    expect(chosen(EMSC, unnamed)).toEqual(["emsc", "emsc"]);
  });

  it("is still used when no other agency lists the earthquake", () => {
    expect(chosen(ISC_FROM_IDC)).toEqual(["isc-idc", "isc-idc"]);
  });

  it("ISC's own reviewed bulletin counts", () => {
    expect(chosen(USGS, EMSC, ISC_BULLETIN)).toEqual(["isc-own", "isc-own"]);
  });

  it("place and magnitude are judged separately in one ISC row", () => {
    expect(chosen(USGS, { ...ISC_BULLETIN, magnitudeAuthor: "IDC" })).toEqual([
      "usgs",
      "isc-own",
    ]);
  });

  it("a reviewed Mw leads for the magnitude, whatever its suffix; an automatic one does not", () => {
    for (const parsedMagType of ["Mw", "Mww", "mwr", "Mwc"]) {
      const mw = { ...USGS, parsedMagType, magnitude: 5 };
      expect(chosen(mw, ISC_BULLETIN)).toEqual(["usgs", "isc-own"]);
    }
    const automaticMw = { ...GEOFON, parsedMagType: "Mw" };
    expect(chosen(EMSC, automaticMw)).toEqual(["emsc", "emsc"]);
  });

  it("a local network leads for a small earthquake only", () => {
    const local = sourceRecord({
      sourceRecordId: "afad",
      authorAgency: "afad",
      magnitudeAuthor: "AFAD",
      parsedMagnitude: 3.6,
      parsedMagType: "ML",
    });
    const small = { ...USGS, parsedMagnitude: 3.9 };
    expect(chosen(small, local)).toEqual(["afad", "afad"]);
    expect(chosen({ ...USGS, parsedMagnitude: 4.0 }, local)).toEqual(["usgs", "usgs"]);
    // A size only ISC's passed-on record gives does not make it a large one.
    expect(chosen(small, local, ISC_FROM_IDC)).toEqual(["afad", "afad"]);
  });

  it("two records of one agency: the reviewed one, then the newest", () => {
    const later = { ...EMSC, sourceRecordId: "emsc-later", fetchedAtMs: 9 };
    expect(chosen(EMSC, later)).toEqual(["emsc-later", "emsc-later"]);
    const automatic = {
      ...USGS,
      sourceRecordId: "usgs-auto",
      reviewStatus: "automatic" as const,
      fetchedAtMs: 9,
    };
    expect(chosen(USGS, automatic)).toEqual(["usgs", "usgs"]);
  });
});

describe("deriveCanonicalFields", () => {
  it("returns null when every source record is deleted", () => {
    const result = deriveCanonicalFields([sourceRecord({ reviewStatus: "deleted" })]);
    expect(result).toBeNull();
  });

  it("picks location/time/depth/place from the single available source when there is only one", () => {
    const only = sourceRecord({ parsedPlace: "5 km SSE of Darreh Shahr" });
    const result = deriveCanonicalFields([only]);
    expect(result?.locationSourceId).toBe(only.sourceRecordId);
    expect(result?.place).toBe("5 km SSE of Darreh Shahr");
    expect(result?.magnitudeSourceId).toBe(only.sourceRecordId);
  });

  it("never mixes a magnitude value from one record with a magType from another", () => {
    const a = sourceRecord({
      sourceRecordId: "a",
      magnitudeAuthor: "NEIC",
      parsedMagType: "Mww",
      parsedMagnitude: 5.0,
      reviewStatus: "reviewed",
    });
    const b = sourceRecord({
      sourceRecordId: "b",
      magnitudeAuthor: "GFZ",
      parsedMagType: "mb",
      parsedMagnitude: 5.4,
      reviewStatus: "automatic",
    });
    const result = deriveCanonicalFields([a, b]);
    expect(result?.magnitudeSourceId).toBe("a");
    expect(result?.magnitude).toBe(5.0);
    expect(result?.magType).toBe("Mww");
  });

  it("leaves magnitude null when no attached source record has one", () => {
    const noMagnitude = sourceRecord({ parsedMagnitude: null, parsedMagType: null });
    const result = deriveCanonicalFields([noMagnitude]);
    expect(result?.magnitude).toBeNull();
    expect(result?.magnitudeSourceId).toBeNull();
    // Location still resolves even with no magnitude anywhere (a crowd-
    // detected 'possible' event's own source record, for instance).
    expect(result?.locationSourceId).toBe(noMagnitude.sourceRecordId);
  });

  it("excludes deleted source records from both picks", () => {
    const deleted = sourceRecord({
      sourceRecordId: "deleted",
      authorAgency: "ISN",
      reviewStatus: "deleted",
    });
    const fallback = sourceRecord({ sourceRecordId: "fallback", authorAgency: "EMSC" });
    const result = deriveCanonicalFields([deleted, fallback]);
    expect(result?.locationSourceId).toBe("fallback");
  });

  it("leaves a record sent from an app out of every pick until an agency stands behind it", () => {
    // Status check 2026-12-15, S-02: a made-up "Mw 5.9" must not outrank
    // the agency's automatic ML 4.4 (a USGS record would lead).
    const agency = sourceRecord({
      sourceRecordId: "agency",
      authorAgency: "EMSC",
      magnitudeAuthor: "EMSC",
      parsedMagnitude: 4.4,
      parsedMagType: "ML",
    });
    const fromApp = sourceRecord({
      sourceRecordId: "from-app",
      provider: "usgs",
      providerEventId: "made-up",
      authorAgency: "ISN",
      magnitudeAuthor: null,
      parsedLat: 35.0,
      parsedLon: 45.0,
      parsedMagnitude: 5.9,
      parsedMagType: "Mw",
      verified: false,
      fetchedAtMs: 1_700_000_100_000,
    });
    const result = deriveCanonicalFields([agency, fromApp]);
    expect(result?.magnitude).toBe(4.4);
    expect(result?.magType).toBe("ML");
    expect(result?.magnitudeSourceId).toBe("agency");
    expect(result?.locationSourceId).toBe("agency");
    expect(result?.lat).toBe(agency.parsedLat);

    // The same record once the agency confirmed it takes part again.
    const confirmed = deriveCanonicalFields([agency, { ...fromApp, verified: true }]);
    expect(confirmed?.magnitudeSourceId).toBe("from-app");
  });

  it("changes nothing when an earthquake has only unverified records", () => {
    expect(deriveCanonicalFields([sourceRecord({ verified: false })])).toBeNull();
  });
});

describe("the records read from the database", () => {
  it("carry whether an agency verified them", () => {
    const db = readFileSync(join(__dirname, "..", "db.ts"), "utf8");
    expect(db).toContain("review_status, verified_at, fetched_at");
    expect(db).toContain("verified: row.verified_at !== null,");
  });
});
