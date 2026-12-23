import { z } from "zod";

import { publicFileUrl } from "@/lib/supabase";

import { REGION_FEED_WINDOW_DAYS, RESERVE_REUSE_MS, RESERVE_TIMEOUT_MS } from "./config";
import { computeClientSig, isInRegionBbox } from "./normalize";
import type { Event, EventProvider } from "./types";

/**
 * The reserve copy of the region list: one public file our server keeps from
 * the agency records it stores anyway (`reserve_list_build()`, migration
 * 0097). Read only when an agency refuses or does not answer this phone
 * (`fetchRegionEventsMerged`), and then only for that agency's part.
 */
export interface ReservePart {
  events: Event[];
  /** When our server last got an answer from this agency. */
  checkedAt: number;
}
export type ReserveList = Partial<Record<EventProvider, ReservePart>>;

const DAY_MS = 24 * 60 * 60 * 1000;
/** An older part is no list of today's earthquakes any more (the same week
 * after which the phone drops its own saved list). */
const MAX_PART_AGE_MS = 7 * DAY_MS;

const PROVIDERS: readonly EventProvider[] = ["usgs", "emsc", "geofon"];

const rowSchema = z.tuple([
  z.string().min(1),
  z.number(),
  z.number(),
  z.number(),
  z.number().nullable(),
  z.number(),
  z.string().nullable(),
  z.string().nullable(),
  z.number().nullable(),
]);
const partSchema = z.object({
  checkedAt: z.number().nullable(),
  rows: z.array(z.unknown()),
});
const fileSchema = z.object({
  v: z.literal(1),
  parts: z.record(z.string(), z.unknown()),
});

const EVENT_PAGE: Record<EventProvider, string> = {
  usgs: "https://earthquake.usgs.gov/earthquakes/eventpage/",
  emsc: "https://www.seismicportal.eu/eventdetails.html?unid=",
  geofon: "https://geofon.gfz.de/event/",
};

function toEvent(provider: EventProvider, raw: unknown, checkedAt: number): Event | null {
  const parsed = rowSchema.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  const [id, originTime, lat, lon, depthKm, magnitude, magType, place, updatedAt] =
    parsed.data;
  return {
    id,
    bumelerzeId: null,
    originTime,
    lat,
    lon,
    depthKm: depthKm ?? 0,
    magnitude: { value: magnitude, type: magType || "unknown" },
    placeName: place ?? "",
    provenance: {
      provider,
      providerId: id,
      fetchedAt: checkedAt,
      providerUpdatedAt: updatedAt ?? originTime,
    },
    sig: computeClientSig(magnitude, null),
    isRegional: isInRegionBbox(lat, lon),
    url: `${EVENT_PAGE[provider]}${id}`,
  };
}

/** Exported for tests. Tolerant like the agency parsers: a bad row is left
 * out; an unreadable file throws. */
export function parseReserveList(json: unknown, now: number): ReserveList {
  const file = fileSchema.parse(json);
  const list: ReserveList = {};
  for (const provider of PROVIDERS) {
    const part = partSchema.safeParse(file.parts[provider]);
    if (!part.success || part.data.checkedAt === null) {
      continue;
    }
    const { checkedAt, rows } = part.data;
    if (now - checkedAt > MAX_PART_AGE_MS) {
      continue;
    }
    const events = rows
      .map((row) => toEvent(provider, row, checkedAt))
      .filter((event) => event !== null)
      .filter((event) => now - event.originTime <= REGION_FEED_WINDOW_DAYS * DAY_MS);
    list[provider] = { events, checkedAt };
  }
  return list;
}

let lastRead: { list: ReserveList; at: number } | null = null;
let running: Promise<ReserveList | null> | null = null;

async function read(): Promise<ReserveList | null> {
  const url = publicFileUrl("public-lists", "region.json");
  if (url === null) {
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RESERVE_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      return null;
    }
    const now = Date.now();
    lastRead = { list: parseReserveList(await response.json(), now), at: now };
    return lastRead.list;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The reserve copy, or null when it cannot be had. Never throws. One read
 * serves this phone for five minutes, however often an agency fails. */
export function fetchReserveList(): Promise<ReserveList | null> {
  if (lastRead && Math.abs(Date.now() - lastRead.at) < RESERVE_REUSE_MS) {
    return Promise.resolve(lastRead.list);
  }
  running ??= read().finally(() => {
    running = null;
  });
  return running;
}

export function __resetReserveForTests(): void {
  lastRead = null;
  running = null;
}
