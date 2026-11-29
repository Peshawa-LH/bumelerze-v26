import { CommunityError } from "@/features/community/types";
import { parseToolCounts } from "../../tools/transport";

import {
  cleanExcludeNote,
  feltReviewErrorKind,
  parseFeltFoundEvents,
  parseFeltReportCounts,
  parseFeltReportsPage,
  SupabaseFeltReportsAdminTransport,
} from "../transport";

const mockRpc = jest.fn();
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  getSupabaseClient: () => ({ rpc: (...args: unknown[]) => mockRpc(...args) }),
}));

const event = {
  event_id: "11111111-1111-1111-1111-111111111111",
  bumelerze_id: "bml2026x02",
  magnitude: 4.6,
  place: "12 km SW of Halabja",
  time: "2026-11-26T08:15:00Z",
  status: "published",
  possible: false,
  hidden: false,
};

const row = {
  report_id: "r-1",
  submitted_at: "2026-11-28T10:00:00.123456+00:00",
  level: 4,
  state: "counted",
  excluded: null,
  event,
  town: "halabja",
  distance_km: 14,
  phone: "a1b2c3d4",
  comment: " Shook hard ",
  photo: {
    photo_id: "p-1",
    storage_path: "device/r-1/photo.jpg",
    status: "pending",
  },
  warnings: ["far", "repeat"],
};

describe("Admin > Felt reports parsers (migration 0086)", () => {
  it("reads a full row, the phone code upper case", () => {
    const page = parseFeltReportsPage({
      rows: [row],
      next_before: "2026-11-28T10:00:00Z",
    });
    expect(page.nextBefore).toBe("2026-11-28T10:00:00Z");
    expect(page.rows).toEqual([
      {
        reportId: "r-1",
        submittedAt: Date.parse("2026-11-28T10:00:00.123Z"),
        level: 4,
        state: "counted",
        excluded: null,
        event: {
          eventId: event.event_id,
          bumelerzeId: "bml2026x02",
          place: "12 km SW of Halabja",
          magnitude: 4.6,
          originTime: Date.parse("2026-11-26T08:15:00Z"),
          status: "published",
          possible: false,
          hidden: false,
        },
        town: "halabja",
        distanceKm: 14,
        phone: "A1B2C3D4",
        comment: "Shook hard",
        photo: { photoId: "p-1", storagePath: "device/r-1/photo.jpg", status: "pending" },
        warnings: ["far", "repeat"],
      },
    ]);
  });

  it("reads a not-counted row with its reason and note", () => {
    const [parsed] = parseFeltReportsPage({
      rows: [
        {
          ...row,
          state: "excluded",
          excluded: {
            at: "2026-11-28T11:00:00Z",
            reason: "other",
            note: " Stadium test ",
          },
        },
      ],
      next_before: null,
    }).rows;
    expect(parsed?.state).toBe("excluded");
    expect(parsed?.excluded).toEqual({
      at: Date.parse("2026-11-28T11:00:00Z"),
      reason: "other",
      note: "Stadium test",
    });
  });

  it("a reason a newer server adds reads as Other", () => {
    const [parsed] = parseFeltReportsPage({
      rows: [
        {
          ...row,
          state: "excluded",
          excluded: { at: "2026-11-28T11:00:00Z", reason: "bot", note: null },
        },
      ],
    }).rows;
    expect(parsed?.excluded?.reason).toBe("other");
  });

  it("drops bad rows and never throws", () => {
    const page = parseFeltReportsPage({
      rows: [
        row,
        { ...row, report_id: "r-2", submitted_at: "not a date" },
        { ...row, report_id: "r-3", level: 13 },
        { ...row, report_id: "r-4", state: "deleted" },
        // A full device id is never accepted as the phone code.
        { ...row, report_id: "r-5", phone: "3f9a1c2e-1111-2222-3333-444455556666" },
        // Not counted without its mark.
        { ...row, report_id: "r-6", state: "excluded", excluded: null },
        { report_id: "r-7" },
        "junk",
        null,
      ],
      next_before: 12,
    });
    expect(page.rows.map((r) => r.reportId)).toEqual(["r-1"]);
    expect(page.nextBefore).toBeNull();
    expect(parseFeltReportsPage(null)).toEqual({ rows: [], nextBefore: null });
    expect(parseFeltReportsPage("x")).toEqual({ rows: [], nextBefore: null });
    expect(parseFeltReportsPage({ rows: "x" })).toEqual({ rows: [], nextBefore: null });
  });

  it("keeps a row whose event, photo or warnings are odd, without them", () => {
    const [parsed] = parseFeltReportsPage({
      rows: [
        {
          ...row,
          event: { event_id: "e" },
          photo: { photo_id: "p" },
          warnings: ["far", "mystery", "far"],
          town: "  ",
          comment: "",
        },
      ],
    }).rows;
    expect(parsed?.event).toBeNull();
    // No earthquake, no distance.
    expect(parsed?.distanceKm).toBeNull();
    expect(parsed?.photo).toBeNull();
    expect(parsed?.warnings).toEqual(["far"]);
    expect(parsed?.town).toBeNull();
    expect(parsed?.comment).toBeNull();
  });

  it("reads a possible earthquake from either field, and the Stage 2 time name", () => {
    const [byFlag] = parseFeltFoundEvents([
      {
        ...event,
        bumelerze_id: null,
        magnitude: null,
        place: null,
        possible: true,
        reports: 7,
      },
    ]);
    expect(byFlag).toMatchObject({ possible: true, reports: 7, magnitude: null });
    const [byStatus] = parseFeltFoundEvents([
      {
        event_id: "e2",
        status: "possible",
        origin_time: "2026-11-26T08:15:00Z",
        reports: "3",
      },
    ]);
    expect(byStatus).toMatchObject({
      eventId: "e2",
      possible: true,
      hidden: false,
      reports: 3,
      originTime: Date.parse("2026-11-26T08:15:00Z"),
    });
    expect(parseFeltFoundEvents([{ event_id: "e3" }, "x"])).toEqual([]);
    expect(parseFeltFoundEvents(null)).toEqual([]);
  });

  it("reads the launcher counts, null when missing", () => {
    expect(parseFeltReportCounts({ total: 12, warned: "3", excluded: 1 })).toEqual({
      total: 12,
      warned: 3,
      excluded: 1,
    });
    expect(parseFeltReportCounts(undefined)).toBeNull();
    expect(parseFeltReportCounts({ warned: 1 })).toBeNull();
    expect(
      parseToolCounts({ felt_reports: { total: 0, warned: 0, excluded: 0 } }).feltReports,
    ).toEqual({
      total: 0,
      warned: 0,
      excluded: 0,
    });
    // An older server: no field, the tile has no status line.
    expect(parseToolCounts({ accounts: 3 }).feltReports).toBeNull();
    expect(parseToolCounts({ felt_reports: "x" }).feltReports).toBeNull();
  });

  it("cleans the note like the server", () => {
    expect(cleanExcludeNote("  ‮hi⁦ ")).toBe("hi");
    expect(cleanExcludeNote("   ")).toBeNull();
    expect(cleanExcludeNote("x".repeat(300))).toHaveLength(200);
  });

  it("maps the server's refusals", () => {
    const err = (message: string) => new CommunityError("unknown", message);
    expect(feltReviewErrorKind(err("admin_exclude_felt_report: already_excluded"))).toBe(
      "changed",
    );
    expect(feltReviewErrorKind(err("admin_include_felt_report: not_excluded"))).toBe(
      "changed",
    );
    expect(feltReviewErrorKind(err("admin_exclude_felt_report: withdrawn"))).toBe(
      "withdrawn",
    );
    expect(feltReviewErrorKind(err("admin_include_felt_report: withdrawn"))).toBe(
      "withdrawn",
    );
    expect(feltReviewErrorKind(err("admin_exclude_felt_report: note_required"))).toBe(
      "note",
    );
    expect(feltReviewErrorKind(err("admin_exclude_felt_report: note_too_long"))).toBe(
      "note",
    );
    expect(feltReviewErrorKind(err("admin_exclude_felt_report: not_found"))).toBe(
      "stale",
    );
    expect(feltReviewErrorKind(err("admin_exclude_felt_report: invalid_reason"))).toBe(
      "stale",
    );
    expect(feltReviewErrorKind(err("not_allowed"))).toBeNull();
    expect(feltReviewErrorKind("withdrawn")).toBeNull();
  });
});

describe("Admin > Felt reports calls (the 0086 contract)", () => {
  beforeEach(() => mockRpc.mockReset());

  it("names the functions and arguments of the contract", async () => {
    mockRpc.mockResolvedValue({ data: { rows: [], next_before: null }, error: null });
    await SupabaseFeltReportsAdminTransport.fetchPage({
      filter: "warned",
      eventId: "e1",
      before: "2026-11-28T10:00:00Z",
    });
    expect(mockRpc).toHaveBeenLastCalledWith("admin_felt_reports", {
      p_filter: "warned",
      p_event_id: "e1",
      p_before: "2026-11-28T10:00:00Z",
      p_limit: 50,
    });

    mockRpc.mockResolvedValue({ data: [], error: null });
    await SupabaseFeltReportsAdminTransport.findEvents("  ");
    expect(mockRpc).toHaveBeenLastCalledWith("admin_felt_find_events", {
      p_query: null,
      p_limit: 20,
    });
    await SupabaseFeltReportsAdminTransport.findEvents(" bml2026 ");
    expect(mockRpc).toHaveBeenLastCalledWith("admin_felt_find_events", {
      p_query: "bml2026",
      p_limit: 20,
    });

    mockRpc.mockResolvedValue({ data: { report_id: "r1" }, error: null });
    await SupabaseFeltReportsAdminTransport.exclude({
      reportId: "r1",
      reason: "test",
      note: null,
    });
    expect(mockRpc).toHaveBeenLastCalledWith("admin_exclude_felt_report", {
      p_report_id: "r1",
      p_reason: "test",
      p_note: null,
    });
    await SupabaseFeltReportsAdminTransport.include("r1");
    expect(mockRpc).toHaveBeenLastCalledWith("admin_include_felt_report", {
      p_report_id: "r1",
    });
  });

  it("throws the server's refusal with its message", async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "22023", message: "admin_exclude_felt_report: already_excluded" },
    });
    const error = await SupabaseFeltReportsAdminTransport.exclude({
      reportId: "r1",
      reason: "test",
      note: null,
    }).catch((e: unknown) => e);
    expect(feltReviewErrorKind(error)).toBe("changed");
  });
});
