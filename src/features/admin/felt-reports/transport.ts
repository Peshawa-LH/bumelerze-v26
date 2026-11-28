import { z } from "zod";

import { stripBidiControls } from "@/lib/bidi-text";
import { call } from "../transport";
import type { HiddenEventCard } from "../hidden-events/transport";

/**
 * Admin > Felt reports (`felt.review`, migration 0086): the felt reports of
 * the last 30 days, with "Don't count" (the report leaves the felt maps and
 * every public count, nothing is deleted) and "Count again". Every function
 * checks the permission and the two-step session on the server (42501) and
 * refuses bad input (22023, "<function>: <code>").
 *
 * Parsing is strict and never throws: a row that does not match is dropped.
 * The server never sends a name, an account, a coordinate or the full
 * device id; `phone` is the 8-character device fingerprint.
 */

/** The reasons, in the order the sheet offers them (wording 3.15). */
export const EXCLUDE_REASONS = [
  "joke_spam",
  "wrong_place",
  "wrong_event",
  "test",
  "other",
] as const;
export type ExcludeReason = (typeof EXCLUDE_REASONS)[number];
/** The longest note, as on the server. */
export const EXCLUDE_NOTE_MAX_LENGTH = 200;
/** One page of the list (the server clamps to 1..50). */
export const FELT_REPORTS_PAGE_SIZE = 50;

export const FELT_REPORT_FILTERS = ["all", "warned", "excluded"] as const;
export type FeltReportFilter = (typeof FELT_REPORT_FILTERS)[number];

export const FELT_REPORT_WARNINGS = ["far", "repeat"] as const;
export type FeltReportWarning = (typeof FELT_REPORT_WARNINGS)[number];

/** The earthquake a report belongs to, in the admin card shape
 * (`event-line.ts`), plus whether it is a possible earthquake and hidden. */
export interface FeltReportEvent extends HiddenEventCard {
  possible: boolean;
  hidden: boolean;
}

/** A finder result: the earthquake and its not-withdrawn reports in 30 days. */
export interface FeltFoundEvent extends FeltReportEvent {
  reports: number;
}

export interface FeltReportPhoto {
  photoId: string;
  storagePath: string;
  status: "pending" | "approved" | "rejected";
}

export interface FeltReportExclusion {
  /** UTC ms. */
  at: number;
  reason: ExcludeReason;
  note: string | null;
}

export interface AdminFeltReport {
  reportId: string;
  /** UTC ms. */
  submittedAt: number;
  /** The level the sender picked (1-12). */
  level: number;
  state: "counted" | "excluded";
  excluded: FeltReportExclusion | null;
  event: FeltReportEvent | null;
  town: string | null;
  /** Whole km to the epicentre; null without an earthquake. */
  distanceKm: number | null;
  /** The phone's short code (8 hex), shown upper case. */
  phone: string;
  comment: string | null;
  photo: FeltReportPhoto | null;
  warnings: FeltReportWarning[];
}

export interface FeltReportsPage {
  rows: AdminFeltReport[];
  /** The raw `submitted_at` to pass as `p_before` for the next page. */
  nextBefore: string | null;
}

export interface FeltReportCounts {
  total: number;
  warned: number;
  excluded: number;
}

export interface ExcludeInput {
  reportId: string;
  reason: ExcludeReason;
  note: string | null;
}

const optText = z.string().nullable().optional().catch(null);

const eventSchema = z.object({
  event_id: z.string().min(1),
  bumelerze_id: optText,
  magnitude: z.coerce.number().nullable().optional().catch(null),
  place: optText,
  // The contract names it `time`; the Stage 2 cards say `origin_time`.
  time: z.string().optional().catch(undefined),
  origin_time: z.string().optional().catch(undefined),
  status: optText,
  possible: z.boolean().optional().catch(false),
  hidden: z.boolean().optional().catch(false),
});

export function parseFeltReportEvent(value: unknown): FeltReportEvent | null {
  const parsed = eventSchema.safeParse(value);
  if (!parsed.success) {
    return null;
  }
  const d = parsed.data;
  const originTime = Date.parse(d.time ?? d.origin_time ?? "");
  if (Number.isNaN(originTime)) {
    return null;
  }
  const status = d.status ?? null;
  return {
    eventId: d.event_id,
    bumelerzeId: d.bumelerze_id ?? null,
    place: d.place ?? null,
    magnitude: d.magnitude ?? null,
    originTime,
    status,
    possible: d.possible ?? status === "possible",
    hidden: d.hidden ?? false,
  };
}

const photoSchema = z.object({
  photo_id: z.string().min(1),
  storage_path: z.string().min(1),
  status: z.enum(["pending", "approved", "rejected"]),
});

const exclusionSchema = z.object({
  at: z.string(),
  // A reason a newer server adds reads as "Other" (its note says why).
  reason: z.enum(EXCLUDE_REASONS).catch("other"),
  note: optText,
});

const rowSchema = z.object({
  report_id: z.string().min(1),
  submitted_at: z.string(),
  level: z.coerce.number().int().min(1).max(12),
  state: z.enum(["counted", "excluded"]),
  excluded: z.unknown().optional(),
  event: z.unknown().optional(),
  town: optText,
  distance_km: z.coerce.number().nonnegative().nullable().optional().catch(null),
  phone: z.string().regex(/^[0-9a-fA-F]{8}$/),
  comment: optText,
  photo: z.unknown().optional(),
  warnings: z.array(z.unknown()).optional().catch([]),
});

function parseRow(value: unknown): AdminFeltReport | null {
  const parsed = rowSchema.safeParse(value);
  const submittedAt = parsed.success ? Date.parse(parsed.data.submitted_at) : NaN;
  if (!parsed.success || Number.isNaN(submittedAt)) {
    return null;
  }
  const d = parsed.data;
  let excluded: FeltReportExclusion | null = null;
  if (d.excluded != null) {
    const ex = exclusionSchema.safeParse(d.excluded);
    const at = ex.success ? Date.parse(ex.data.at) : NaN;
    if (ex.success && !Number.isNaN(at)) {
      const note = ex.data.note?.trim() ? ex.data.note.trim() : null;
      excluded = { at, reason: ex.data.reason, note };
    }
  }
  // A not-counted row without its mark is not drawn half-right: dropped.
  if (d.state === "excluded" && excluded === null) {
    return null;
  }
  const photo = d.photo != null ? photoSchema.safeParse(d.photo) : null;
  const comment = d.comment?.trim() ? d.comment.trim() : null;
  const warnings = (d.warnings ?? []).filter((w): w is FeltReportWarning =>
    (FELT_REPORT_WARNINGS as readonly unknown[]).includes(w),
  );
  const event = d.event != null ? parseFeltReportEvent(d.event) : null;
  return {
    reportId: d.report_id,
    submittedAt,
    level: d.level,
    state: d.state,
    excluded: d.state === "excluded" ? excluded : null,
    event,
    town: d.town?.trim() ? d.town.trim() : null,
    distanceKm: event && d.distance_km != null ? Math.round(d.distance_km) : null,
    phone: d.phone.toUpperCase(),
    comment,
    photo:
      photo?.success === true
        ? {
            photoId: photo.data.photo_id,
            storagePath: photo.data.storage_path,
            status: photo.data.status,
          }
        : null,
    warnings: [...new Set(warnings)],
  };
}

const pageSchema = z.object({
  rows: z.array(z.unknown()).catch([]),
  next_before: z.string().nullable().optional().catch(null),
});

export function parseFeltReportsPage(data: unknown): FeltReportsPage {
  const parsed = pageSchema.safeParse(data ?? {});
  if (!parsed.success) {
    return { rows: [], nextBefore: null };
  }
  return {
    rows: parsed.data.rows.flatMap((row) => {
      const parsedRow = parseRow(row);
      return parsedRow ? [parsedRow] : [];
    }),
    nextBefore: parsed.data.next_before ?? null,
  };
}

const foundSchema = z.object({ reports: z.coerce.number().int().nonnegative().catch(0) });

export function parseFeltFoundEvents(data: unknown): FeltFoundEvent[] {
  if (!Array.isArray(data)) {
    return [];
  }
  return data.flatMap((row) => {
    const event = parseFeltReportEvent(row);
    if (!event) {
      return [];
    }
    const found = foundSchema.safeParse(row);
    return [{ ...event, reports: found.success ? found.data.reports : 0 }];
  });
}

const count = z.coerce.number().int().nonnegative();
const countsSchema = z.object({
  total: count,
  warned: count.catch(0),
  excluded: count.catch(0),
});

/** `admin_tool_counts().felt_reports`; null when missing (an old server, or
 * no `felt.review`). */
export function parseFeltReportCounts(value: unknown): FeltReportCounts | null {
  if (value == null) {
    return null;
  }
  const parsed = countsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The note as it is sent: plain text, no direction controls, at most 200
 * characters, null when empty (the server does the same). */
export function cleanExcludeNote(note: string): string | null {
  const clean = stripBidiControls(note).trim().slice(0, EXCLUDE_NOTE_MAX_LENGTH);
  return clean === "" ? null : clean;
}

/**
 * What a refusal from the server means (0086's messages, "<function>:
 * <code>"): `changed` (already_excluded, not_excluded: another reviewer
 * acted first, wording 3.20), `withdrawn` (the sender withdrew it, 3.21),
 * `note` (note_required, note_too_long), `stale` (not_found, invalid_reason:
 * the generic line). After `changed`, `withdrawn` and `stale` the list is
 * read again. Anything else (not_allowed is 42501) goes through the shared
 * words.
 */
export type FeltReviewErrorKind = "changed" | "withdrawn" | "note" | "stale" | null;

export function feltReviewErrorKind(error: unknown): FeltReviewErrorKind {
  const message = error instanceof Error ? error.message : "";
  if (/(^|:\s*)(already_excluded|not_excluded)\b/.test(message)) {
    return "changed";
  }
  if (/(^|:\s*)withdrawn\b/.test(message)) {
    return "withdrawn";
  }
  if (/(^|:\s*)note_(required|too_long)\b/.test(message)) {
    return "note";
  }
  if (/(^|:\s*)(not_found|invalid_reason)\b/.test(message)) {
    return "stale";
  }
  return null;
}

export interface FeltReportsAdminTransport {
  fetchPage(input: {
    filter: FeltReportFilter;
    eventId: string | null;
    before: string | null;
  }): Promise<FeltReportsPage>;
  findEvents(query: string): Promise<FeltFoundEvent[]>;
  exclude(input: ExcludeInput): Promise<void>;
  include(reportId: string): Promise<void>;
}

export const SupabaseFeltReportsAdminTransport: FeltReportsAdminTransport = {
  async fetchPage({ filter, eventId, before }) {
    return parseFeltReportsPage(
      await call("admin_felt_reports", {
        p_filter: filter,
        p_event_id: eventId,
        p_before: before,
        p_limit: FELT_REPORTS_PAGE_SIZE,
      }),
    );
  },
  async findEvents(query) {
    const q = query.trim();
    return parseFeltFoundEvents(
      await call("admin_felt_find_events", { p_query: q === "" ? null : q, p_limit: 20 }),
    );
  },
  async exclude({ reportId, reason, note }) {
    await call("admin_exclude_felt_report", {
      p_report_id: reportId,
      p_reason: reason,
      p_note: note,
    });
  },
  async include(reportId) {
    await call("admin_include_felt_report", { p_report_id: reportId });
  },
};
