// Test helper only (never imported by index.ts): a stand-in for the REST
// server with the two limits measured on the live one on 2026-12-23. A
// request gets at most 1,000 rows, and an address of about 25,000 characters
// is refused (600 report ids passed, 800 did not).

import type { FeltCellInsertRow, FeltReportDetailRow, FeltReportRow } from "./types.ts";

export const ROW_LIMIT = 1000;
export const ADDRESS_LIMIT = 25_000;

type StoredCell = FeltCellInsertRow & { computed_at: string };
type Row = Record<string, unknown>;

export function testServer() {
  const reports: FeltReportRow[] = [];
  const details: FeltReportDetailRow[] = [];
  const cells: StoredCell[] = [];
  const requests: { name: string; body: unknown }[] = [];
  /** Answers of functions the server offers, by name. */
  const functions: Record<string, (args: Row) => unknown> = {
    felt_cells_latest: (args) => {
      const latest = new Map<string, StoredCell>();
      for (const cell of cells) {
        const known = latest.get(cell.geohash);
        if (cell.event_id === args.p_event_id && (!known || known.version < cell.version)) {
          latest.set(cell.geohash, cell);
        }
      }
      return [...latest.values()];
    },
  };
  /** Moves the stored cells back, past the one-minute pause between runs. */
  const pass = (minutes: number) => {
    for (const cell of cells) {
      cell.computed_at = new Date(Date.parse(cell.computed_at) - minutes * 60_000).toISOString();
    }
  };

  const reply = (status: number, body: unknown) =>
    new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  function select(rows: Row[], params: URLSearchParams): Row[] {
    let out = rows;
    for (const [column, value] of params) {
      if (value.startsWith("eq.")) {
        out = out.filter((row) => String(row[column]) === value.slice(3));
      } else if (value.startsWith("gt.")) {
        out = out.filter((row) => String(row[column]) > value.slice(3));
      } else if (value.startsWith("in.(")) {
        const wanted = new Set(value.slice(4, -1).split(","));
        out = out.filter((row) => wanted.has(String(row[column])));
      }
    }
    const order = params.get("order")?.split(".")[0];
    if (order) {
      out = [...out].sort((a, b) => (String(a[order]) < String(b[order]) ? -1 : 1));
    }
    return out.slice(0, Math.min(Number(params.get("limit") ?? ROW_LIMIT), ROW_LIMIT));
  }

  const fetch = async (input: unknown, init: { body?: unknown } = {}): Promise<Response> => {
    const url = new URL(String(input));
    const name = url.pathname.split("/").pop() ?? "";
    const body = init.body ? JSON.parse(String(init.body)) : null;
    requests.push({ name, body });
    if (url.href.length > ADDRESS_LIMIT) {
      return new Response("Bad Request", { status: 400 });
    }
    if (url.pathname.includes("/rpc/")) {
      const run = functions[name];
      if (!run) {
        return reply(404, { message: `no function ${name}` });
      }
      const answer = run((body ?? {}) as Row);
      return reply(200, Array.isArray(answer) ? select(answer as Row[], url.searchParams) : (answer ?? null));
    }
    if (name === "felt_cells" && body) {
      const rows = [body].flat() as FeltCellInsertRow[];
      const taken = rows.some((row) =>
        cells.some(
          (cell) =>
            cell.event_id === row.event_id &&
            cell.geohash === row.geohash &&
            cell.version === row.version,
        ),
      );
      if (taken) {
        return reply(409, { message: "duplicate key value violates felt_cells_pk" });
      }
      const now = new Date().toISOString();
      cells.push(...rows.map((row) => ({ ...row, computed_at: now })));
      return reply(201, null);
    }
    const tables: Record<string, unknown[]> = {
      felt_reports: reports,
      felt_report_details: details,
      felt_cells: cells,
    };
    return reply(200, select((tables[name] ?? []) as Row[], url.searchParams));
  };

  return { reports, details, cells, requests, functions, pass, fetch };
}
