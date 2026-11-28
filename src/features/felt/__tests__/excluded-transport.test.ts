import { SupabaseTransport } from "../supabase-transport";

/** Migration 0086's `excluded_report_ids`: which of the phone's sent reports
 * a reviewer left out of the maps and counts. */
const mockRpc = jest.fn();
jest.mock("@/lib/supabase", () => ({
  getSupabaseClient: () => ({ rpc: (...args: unknown[]) => mockRpc(...args) }),
  signInAnonymously: jest.fn(() => Promise.resolve()),
}));

describe("excludedReportIds over Supabase", () => {
  beforeEach(() => mockRpc.mockReset());

  it("asks with the report ids and the device id (the ownership proof)", async () => {
    mockRpc.mockResolvedValue({ data: ["r2"], error: null });
    const result = await SupabaseTransport.excludedReportIds?.(["r1", "r2"], "device-1");
    expect(result).toEqual(new Set(["r2"]));
    expect(mockRpc).toHaveBeenCalledWith("excluded_report_ids", {
      p_report_ids: ["r1", "r2"],
      p_device_id: "device-1",
    });
  });

  it("an empty answer means every report counts", async () => {
    mockRpc.mockResolvedValue({ data: [], error: null });
    expect(await SupabaseTransport.excludedReportIds?.(["r1"], "d")).toEqual(new Set());
  });

  it("answers null on any failure: an older server, offline, a strange answer", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "PGRST202", message: "Could not find the function" },
    });
    expect(await SupabaseTransport.excludedReportIds?.(["r1"], "d")).toBeNull();
    mockRpc.mockRejectedValueOnce(new Error("Failed to fetch"));
    expect(await SupabaseTransport.excludedReportIds?.(["r1"], "d")).toBeNull();
    mockRpc.mockResolvedValueOnce({ data: { r1: true }, error: null });
    expect(await SupabaseTransport.excludedReportIds?.(["r1"], "d")).toBeNull();
  });
});
