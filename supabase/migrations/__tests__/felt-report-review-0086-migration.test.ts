import { readdirSync } from "fs";
import { join } from "path";

import {
  createdFunctions,
  functionSource,
  readCode,
  readMigration,
} from "../sql-test-utils";

/**
 * Static checks of migration 0086 (pre-launch checklist B2.6 stage 3):
 * felt-report review. Exercised against PGlite when it was written (live
 * order 0001-0075, 0077-0083, 0076, 0084, 0085, then 0086 twice in its
 * one-line form, 154 checks; the 0073, 0074, 0076, 0077, 0078, 0079, 0083,
 * 0084 and 0085 suites again on a chain ending in 0086, results identical
 * to the chain ending in 0085): admin, official and moderator in a two-step
 * session may list, find, mark and count again (authority, plain accounts,
 * guests, aal1 sessions and anon get 42501); every bad input answers 22023
 * with its name; a not-counted report leaves the hub numbers, towns,
 * timeline, comment and photo, my_stats and profile badges, busy time,
 * possible-earthquake detection, assignment, hub comment areas, admin stats
 * and the hide impact, and comes back after Count again; it keeps its slot,
 * moves with a hide like any report, can be withdrawn and restored by the
 * sender (still not counted); clients can neither write nor read the mark;
 * the far warning equals the alerts' rule negated on a 1235-point grid; the
 * 24-hour repeat rule is exact at its boundary; paging at whole
 * milliseconds skips nothing. These keep it from being edited away.
 */
const FILE = "0086_felt_report_review.sql";
const raw = readMigration(FILE);
const sql = readCode(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const line = flat(sql);
const fn = (name: string) => flat(functionSource(sql, name));

const ADMIN_FUNCTIONS = [
  "admin_felt_reports",
  "admin_felt_find_events",
  "admin_exclude_felt_report",
  "admin_include_felt_report",
];
const HELPERS: [string, string][] = [
  ["felt_review_set", "text\\[\\]"],
  ["felt_review_row", "uuid, text\\[\\]"],
];
const HELPER_NAMES = HELPERS.map(([name]) => name);

/** Every function 0086 replaces, the file of its live body, and exactly what it changes. */
const REPLACED: Record<
  string,
  { from: string; added: string[]; swaps?: [string, string][] }
> = {
  felt_reports_server_times: {
    from: "0085_hidden_earthquakes.sql",
    added: [
      " new.excluded_at := null; new.excluded_by := null; new.excluded_reason := null; new.excluded_note := null; new.withdrawn_at := null; new.withdrawn_by := null; new.restored_at := null;",
    ],
  },
  event_hub_summary: {
    from: "0073_felt_writes_need_session.sql",
    added: [" and r.excluded_at is null"],
  },
  event_felt_towns: {
    from: "0073_felt_writes_need_session.sql",
    added: [" and r.excluded_at is null"],
  },
  event_felt_timeline: {
    from: "0073_felt_writes_need_session.sql",
    added: [" and r.excluded_at is null"],
  },
  felt_report_is_live: {
    from: "0064_share_safe_withdraw.sql",
    added: [" and r.excluded_at is null"],
  },
  my_stats: {
    from: "0064_share_safe_withdraw.sql",
    added: [" and r.excluded_at is null"],
  },
  public_profile: {
    from: "0064_share_safe_withdraw.sql",
    added: [" and r.excluded_at is null"],
  },
  surge_state: {
    from: "0085_hidden_earthquakes.sql",
    added: [" and fr.excluded_at is null"],
  },
  assign_unassigned_felt_reports: {
    from: "0085_hidden_earthquakes.sql",
    added: [" and fr.excluded_at is null"],
  },
  detect_possible_events: {
    from: "0064_share_safe_withdraw.sql",
    added: [" and fr.excluded_at is null"],
  },
  event_comments_before_insert: {
    from: "0064_share_safe_withdraw.sql",
    added: [" and fr.excluded_at is null"],
  },
  admin_stats: {
    from: "0066_admin_authority.sql",
    added: [" and r.excluded_at is null"],
  },
  admin_hide_impact: {
    from: "0085_hidden_earthquakes.sql",
    added: [" and fr.excluded_at is null"],
  },
  admin_tool_counts: {
    from: "0085_hidden_earthquakes.sql",
    added: [
      " if public.has_permission(v_uid, 'felt.review') then v_out := v_out || jsonb_build_object('felt_reports', ( select jsonb_build_object( 'total', count(*), 'warned', count(*) filter (where x.excluded_at is null and cardinality(x.warnings) > 0), 'excluded', count(*) filter (where x.excluded_at is not null)) from public.felt_review_set(null) x)); end if;",
    ],
  },
  is_content_audit_action: {
    from: "0055_social_p1_people_directory.sql",
    added: [", 'felt_report_exclude', 'felt_report_include'"],
  },
  export_my_data: {
    from: "0082_officials_safeguards.sql",
    added: [
      " v_out jsonb;",
      " if jsonb_typeof(v_out -> 'felt_reports') = 'array' then v_out := jsonb_set(v_out, '{felt_reports}', coalesce(( select jsonb_agg(x.r - array['excluded_at', 'excluded_by', 'excluded_reason', 'excluded_note'] order by x.i) from jsonb_array_elements(v_out -> 'felt_reports') with ordinality as x(r, i)), '[]'::jsonb)); end if; return v_out;",
    ],
    swaps: [
      ["v_out := public.export_my_data_0065()", "return public.export_my_data_0065()"],
    ],
  },
};

function migrationFiles(): string[] {
  return readdirSync(join(__dirname, ".."))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && !f.startsWith("0041_"))
    .sort();
}

/** The last definition of a function in the files before 0086. */
function latestBefore(name: string): { file: string; text: string } {
  let found: { file: string; text: string } | null = null;
  for (const file of migrationFiles().filter((f) => f < FILE)) {
    const code = readCode(file);
    if (
      new RegExp(`create or replace function public\\.${name}\\s*\\(`, "i").test(code)
    ) {
      found = { file, text: flat(functionSource(code, name)) };
    }
  }
  if (!found) {
    throw new Error(`function ${name} not defined before ${FILE}`);
  }
  return found;
}

describe("0086 can be pasted into the SQL editor as one line", () => {
  it("has no transaction statements, only full-line comments, ASCII, no question marks", () => {
    expect(sql).not.toMatch(/^\s*(begin|commit|rollback)\s*;/im);
    for (const text of sql.split("\n")) {
      expect(text).not.toContain("--");
    }
    expect(raw).not.toMatch(/[^\x00-\x7f]/);
    expect(raw).not.toContain("?");
    expect(raw).not.toContain("/*");
    expect(raw.split("\n")[0]).toMatch(/^-- 0086:/);
  });

  it("is idempotent", () => {
    for (const col of [
      "excluded_at timestamptz",
      "excluded_reason text",
      "excluded_note text",
    ]) {
      expect(line).toContain(
        `alter table public.felt_reports add column if not exists ${col};`,
      );
    }
    expect(line).toContain(
      "alter table public.felt_reports add column if not exists excluded_by uuid references auth.users (id) on delete set null;",
    );
    expect(line).toContain(
      "alter table public.felt_reports drop constraint if exists felt_reports_excluded_check;",
    );
    expect(line).toContain(
      "alter table public.felt_reports drop constraint if exists felt_reports_excluded_note_check;",
    );
    expect(sql).not.toMatch(/create (unique )?index (?!if not exists)/i);
    expect(sql).not.toMatch(/create function /i);
    expect(sql).not.toMatch(/create policy /i);
    expect(sql).not.toMatch(/create trigger /i);
    expect(sql).not.toMatch(/cron\.schedule/i);
    expect(line).toContain(
      "insert into public.role_permissions (role, permission) values ('admin', 'felt.review'), ('official', 'felt.review'), ('moderator', 'felt.review') on conflict do nothing;",
    );
  });

  it("ends with a check that fails the whole paste when a part is missing", () => {
    expect(line).toContain("raise exception '0086: not in place: %'");
    for (const name of Object.keys(REPLACED)) {
      expect(line.includes(`'${name}'`) || line.includes(`'public.${name}(`)).toBe(true);
    }
  });
});

describe("the mark", () => {
  it("is all four columns null, or a time and a known reason (a note for other, at most 200)", () => {
    expect(line).toContain(
      "(excluded_at is null and excluded_by is null and excluded_reason is null and excluded_note is null) or (excluded_at is not null and excluded_reason in ('joke_spam', 'wrong_place', 'wrong_event', 'test', 'other') and (excluded_reason <> 'other' or excluded_note is not null))",
    );
    expect(line).toContain(
      "excluded_note is null or char_length(excluded_note) between 1 and 200",
    );
  });

  it("never touches the slot index or withdrawn_at", () => {
    expect(sql).not.toMatch(/felt_reports_device_event_live_uq\s+on/i);
    expect(sql).not.toMatch(/drop index/i);
    expect(sql).not.toMatch(/set\s+withdrawn_at/i);
    expect(line).toContain("and indexdef not like '%excluded_at%'");
  });

  it("clears the withdraw columns on insert too (only withdraw and restore set them)", () => {
    expect(fn("felt_reports_server_times")).toContain(
      "new.withdrawn_at := null; new.withdrawn_by := null; new.restored_at := null;",
    );
  });

  it("is reset on every insert and cannot be read by the sender", () => {
    expect(fn("felt_reports_server_times")).toContain(
      "new.excluded_at := null; new.excluded_by := null; new.excluded_reason := null; new.excluded_note := null;",
    );
    expect(line).toContain(
      "revoke select on public.felt_reports from anon, authenticated;",
    );
    expect(line).toContain(
      "grant select (report_id, device_id, user_id, event_id, cartoon_level, lat, lon, location_quality, created_at, submitted_at, geohash_p5, withdrawn_at, withdrawn_by, restored_at) on public.felt_reports to authenticated;",
    );
    expect(line).not.toMatch(/grant (update|insert)[^;]*on public\.felt_reports/);
    expect(line).toContain(
      "or has_any_column_privilege('authenticated', 'public.felt_reports', 'update')",
    );
  });
});

describe("the permission and the activity log", () => {
  it("gives felt.review to admin, official and moderator only (owner choice 1)", () => {
    expect(line).not.toMatch(/\('authority', 'felt\.review'\)/);
    expect(line).toContain("role not in ('admin', 'official', 'moderator')");
  });

  it("adds the two actions and the felt_report target type as unions with the live lists", () => {
    expect(line).toContain(
      "v_actions text[] := array['felt_report_exclude', 'felt_report_include'];",
    );
    expect(line).toContain("pg_get_constraintdef(oid) like '%comment_approve%'");
    expect(line).toContain("v_types text[] := array['felt_report'];");
    expect(line).toContain("pg_get_constraintdef(oid) like '%target_type%'");
  });
});

describe("the admin functions", () => {
  it.each(ADMIN_FUNCTIONS)(
    "%s needs felt.review (two-step since 0076, like the photo review)",
    (name) => {
      const body = fn(name);
      expect(body).toContain(
        "if v_uid is null or not public.has_permission(v_uid, 'felt.review') then",
      );
      expect(body).toContain(
        `raise exception '${name}: not_allowed' using errcode = '42501';`,
      );
      expect(body).toContain("security definer");
      expect(body).toContain("set search_path = public, pg_temp");
    },
  );

  it.each(ADMIN_FUNCTIONS)("%s is for signed-in callers only", (name) => {
    expect(line).toMatch(
      new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon;`),
    );
    expect(line).toMatch(
      new RegExp(
        `grant execute on function public\\.${name}\\([^)]*\\) to authenticated;`,
      ),
    );
  });

  it.each(HELPERS)("%s is internal", (name, args) => {
    expect(line).toMatch(
      new RegExp(
        `revoke all on function public\\.${name}\\(${args}\\) from public, anon, authenticated;`,
      ),
    );
    expect(line).not.toMatch(new RegExp(`grant execute on function public\\.${name}\\(`));
  });

  it("refuse every bad input with its own name (22023)", () => {
    const ex = fn("admin_exclude_felt_report");
    for (const code of [
      "invalid_reason",
      "note_required",
      "note_too_long",
      "not_found",
      "withdrawn",
      "already_excluded",
    ]) {
      expect(ex).toContain(
        `raise exception 'admin_exclude_felt_report: ${code}' using errcode = '22023';`,
      );
    }
    const inc = fn("admin_include_felt_report");
    for (const code of ["not_found", "withdrawn", "not_excluded"]) {
      expect(inc).toContain(
        `raise exception 'admin_include_felt_report: ${code}' using errcode = '22023';`,
      );
    }
    expect(fn("admin_felt_reports")).toContain(
      "raise exception 'admin_felt_reports: invalid_filter' using errcode = '22023';",
    );
    expect(ex).toContain("v_note text := public.home_notice_clean(p_note);");
  });

  it("lock the report row so two reviewers cannot both succeed", () => {
    for (const name of ["admin_exclude_felt_report", "admin_include_felt_report"]) {
      expect(fn(name)).toMatch(
        /from public\.felt_reports fr where fr\.report_id = p_report_id for update;/,
      );
    }
  });

  it("write the activity log with the report as target and no person", () => {
    expect(fn("admin_exclude_felt_report")).toContain(
      "perform public.write_audit( v_uid, 'felt_report_exclude', 'felt_report', p_report_id::text, null, null, null, p_reason, v_note, jsonb_build_object('reason', p_reason, 'note', v_note, 'event_id', v_row.event_id, 'bumelerze_id', v_bml));",
    );
    expect(fn("admin_include_felt_report")).toContain(
      "perform public.write_audit( v_uid, 'felt_report_include', 'felt_report', p_report_id::text, null, null, null, v_row.excluded_reason, v_row.excluded_note,",
    );
  });

  it("queue the felt map rebuild of the report's earthquake", () => {
    for (const name of ["admin_exclude_felt_report", "admin_include_felt_report"]) {
      expect(fn(name)).toContain(
        "if v_row.event_id is not null then insert into public.felt_cells_refresh (event_id, requested_at) values (v_row.event_id, now()) on conflict (event_id) do update set requested_at = excluded.requested_at; end if;",
      );
    }
  });

  it("return the agreed keys", () => {
    expect(fn("admin_exclude_felt_report")).toContain(
      "return jsonb_build_object('report_id', p_report_id, 'excluded_at', v_at, 'reason', p_reason);",
    );
    expect(fn("admin_include_felt_report")).toContain(
      "return jsonb_build_object('report_id', p_report_id);",
    );
    expect(fn("admin_felt_reports")).toContain(
      "return jsonb_build_object('rows', v_rows, 'next_before', v_next);",
    );
    const row = fn("felt_review_row");
    for (const key of [
      "report_id",
      "submitted_at",
      "level",
      "state",
      "excluded",
      "event",
      "town",
      "distance_km",
      "phone",
      "comment",
      "photo",
      "warnings",
      "bumelerze_id",
      "magnitude",
      "place",
      "time",
      "status",
      "possible",
      "hidden",
    ]) {
      expect(row).toContain(`'${key}'`);
    }
    expect(fn("admin_felt_find_events")).toContain("'reports', n.reports");
  });

  it("show no name, account, user id, full device id or location", () => {
    const row = fn("felt_review_row");
    expect(row).not.toMatch(
      /'(user_id|device_id|lat|lon|geohash_p5|username|display_name)'/,
    );
    expect(row).not.toContain("profiles");
    expect(row).toContain("'phone', public.device_fingerprint(fr.device_id)");
    expect(row).toContain("'town', public.area_town(fr.lat, fr.lon)");
  });

  it("page with a limit for every filter, at whole milliseconds, 30 days, not withdrawn, 1 to 50", () => {
    const list = fn("admin_felt_reports");
    expect(list).toContain(
      "v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 50);",
    );
    expect(list).toContain("v_since timestamptz := now() - interval '30 days';");
    expect(list).toContain(
      "where fr.submitted_at > v_since and fr.withdrawn_at is null and (not v_excluded or fr.excluded_at is not null)",
    );
    expect(list).toContain(
      "order by fr.submitted_at desc, fr.report_id desc limit v_limit ) t;",
    );
    expect(list).toContain("v_cut := date_trunc('milliseconds', v_last);");
    expect(list).toContain(
      "from public.felt_review_set(null) x where x.excluded_at is null and cardinality(x.warnings) > 0",
    );
    expect(list).toContain("offset v_limit - 1 limit 1");
    expect(list).toContain("select date_trunc('milliseconds', t.submitted_at) as cut_at");
    // no array of every id; per-row work only for the page, warnings from the helper for its phones
    expect(list).not.toMatch(/v_times/);
    expect(list).toContain(
      "left join public.felt_review_set(v_devices) w on w.report_id = u.id;",
    );
    expect(list).toContain("public.felt_review_row(u.id, w.warnings)");
  });
});

describe("the warnings", () => {
  const w = fn("felt_review_set");
  const body = (file: string, name: string) => {
    const src = flat(functionSource(readCode(file), name));
    return src.slice(
      src.indexOf("as $$ select ") + "as $$ select ".length,
      src.lastIndexOf(" $$;"),
    );
  };

  it("far is the alerts' rule (alert_context_min, 0062) negated, never for Not felt or no magnitude", () => {
    const alerts = flat(
      functionSource(readCode("0062_alert_sender.sql"), "alert_context_min"),
    );
    expect(alerts).toContain(
      "if v_km <= 100 then return v_min; end if; if public.ipe_aww2012_mmi( p_magnitude::double precision, sqrt(power(v_km, 2) + power(coalesce(p_depth_km, 10)::double precision, 2)) ) >= 2.0 then",
    );
    expect(w).toContain(
      "case when r.cartoon_level >= 2 and e.magnitude is not null and d.km > 100 and (",
    );
    expect(w).toContain(") < 2.0 then 'far' end");
    expect(w).toContain(
      "select e.magnitude::double precision as p_mag, sqrt(power(d.km, 2) + power(coalesce(e.depth_km, 10)::double precision, 2)) as p_rhyp_km",
    );
    expect(w).toContain(
      "select r.lat::double precision as p_lat1, r.lon::double precision as p_lon1, e.lat::double precision as p_lat2, e.lon::double precision as p_lon2",
    );
  });

  it("writes the bodies of alert_distance_km (0062) and ipe_aww2012_mmi (0034) in place, unchanged", () => {
    const dist = body("0062_alert_sender.sql", "alert_distance_km").replace(
      /p_(lat|lon)([12])/g,
      "v.p_$1$2",
    );
    const ipe = body("0034_crowd_detection_v2.sql", "ipe_aww2012_mmi").replace(
      /p_(mag|rhyp_km)/g,
      "h.p_$1",
    );
    expect(w).toContain(`else ${dist} end as km`);
    expect(w).toContain(`and (${ipe}) < 2.0 then 'far' end`);
  });

  it("skips the distance only where it is surely at most 99 km", () => {
    expect(w).toContain(
      "when abs(v.p_lat1 - v.p_lat2) + abs(v.p_lon1 - v.p_lon2) <= 0.89 then 0",
    );
    // 6371.0088 km * 0.89 degrees in radians < 99 km
    expect(6371.0088 * ((0.89 * Math.PI) / 180)).toBeLessThan(99);
  });

  it("repeat: two for one earthquake (any age), or three in 24 hours (all the phone's reports)", () => {
    expect(w).toContain(
      "window w as (partition by x.device_id order by x.submitted_at, x.report_id)",
    );
    expect(w).toContain(
      "r.submitted_at - r.lag2 <= interval '24 hours' or r.lead2 - r.submitted_at <= interval '24 hours' or r.lead1 - r.lag1 <= interval '24 hours'",
    );
    expect(w).toContain("group by o.device_id, o.event_id having count(*) >= 2");
    expect(w).toContain("and fr.submitted_at > now() - interval '31 days'");
    expect(w).toContain(
      "where r.withdrawn_at is null and r.submitted_at > now() - interval '30 days'",
    );
  });

  it("one pass over the window, no per-report lookups", () => {
    expect(w).not.toMatch(/public\.(alert_distance_km|ipe_aww2012_mmi)\(/);
    expect(w).toContain("set work_mem = '32MB'");
    expect(w.match(/from public\.felt_reports/g)).toHaveLength(4);
  });

  it("one helper behind the list, the filter and the tile count", () => {
    expect(fn("admin_tool_counts")).toContain("from public.felt_review_set(null) x");
    expect(fn("admin_felt_reports")).toContain("from public.felt_review_set(null) x");
    expect(fn("felt_review_row")).toContain(
      "'warnings', to_jsonb(coalesce(p_warnings, '{}'::text[]))",
    );
    expect(sql).not.toMatch(/felt_report_warn/);
  });
});

describe("review fixes", () => {
  it("moderators and officials see the two actions in the activity log", () => {
    expect(fn("is_content_audit_action")).toContain(
      "'felt_report_exclude', 'felt_report_include'",
    );
    expect(line).toContain(
      "revoke all on function public.is_content_audit_action(text) from public, anon;",
    );
    expect(line).toContain(
      "grant execute on function public.is_content_audit_action(text) to authenticated;",
    );
  });

  it("the review row shows only the sender's own comment", () => {
    expect(fn("felt_review_row")).toContain(
      "where c.report_id = fr.report_id and c.user_id is not distinct from fr.user_id order by c.created_at desc",
    );
  });

  it("both log rows carry the earthquake's Bumelerze id", () => {
    for (const name of ["admin_exclude_felt_report", "admin_include_felt_report"]) {
      expect(fn(name)).toContain(
        "select e.bumelerze_id into v_bml from public.events e where e.event_id = v_row.event_id;",
      );
      expect(fn(name)).toContain("'bumelerze_id', v_bml");
    }
  });
});

describe("the sender", () => {
  it("excluded_report_ids is the twin of existing_report_ids", () => {
    const twin = fn("excluded_report_ids");
    const original = flat(
      functionSource(readCode("0064_share_safe_withdraw.sql"), "existing_report_ids"),
    );
    expect(
      twin
        .replace("excluded_report_ids", "existing_report_ids")
        .replace(" and excluded_at is not null", ""),
    ).toBe(original);
    expect(line).toContain(
      "revoke all on function public.excluded_report_ids(uuid[], text) from public;",
    );
    expect(line).toContain(
      "grant execute on function public.excluded_report_ids(uuid[], text) to anon, authenticated;",
    );
  });

  it("existing_report_ids, withdraw and restore stay as they are (26.5.2 phones keep a not-counted report)", () => {
    for (const name of [
      "existing_report_ids",
      "withdraw_felt_report",
      "restore_felt_report",
      "owns_felt_report",
      "check_in",
    ]) {
      expect(createdFunctions(sql)).not.toContain(name);
    }
  });

  it("the export keeps its rows without the mark", () => {
    expect(fn("export_my_data")).toContain(
      "x.r - array['excluded_at', 'excluded_by', 'excluded_reason', 'excluded_note']",
    );
    expect(fn("export_my_data")).toContain("'officials_view'");
  });
});

describe("slot logic stays on withdrawn_at", () => {
  it("hide, show again, merge and purge are not replaced", () => {
    for (const name of [
      "admin_hide_event",
      "admin_unhide_event",
      "merge_possible_event",
      "purge_retention",
    ]) {
      expect(createdFunctions(sql)).not.toContain(name);
    }
  });

  it("assignment keeps its slot check on withdrawn_at", () => {
    expect(fn("assign_unassigned_felt_reports")).toContain(
      "where fr2.device_id = fr.device_id and fr2.event_id = e.event_id and fr2.withdrawn_at is null )",
    );
  });
});

describe("every replaced function is its live body plus the not-counted check", () => {
  it("replaces exactly these functions and adds only the new ones", () => {
    const created = createdFunctions(sql).sort();
    expect(created).toEqual(
      [
        ...Object.keys(REPLACED),
        ...ADMIN_FUNCTIONS,
        ...HELPER_NAMES,
        "excluded_report_ids",
      ].sort(),
    );
    for (const name of [...ADMIN_FUNCTIONS, ...HELPER_NAMES, "excluded_report_ids"]) {
      expect(() => latestBefore(name)).toThrow();
    }
  });

  it.each(Object.entries(REPLACED))("%s", (name, { from, added, swaps }) => {
    const before = latestBefore(name);
    expect(before.file).toBe(from);
    let body = fn(name);
    for (const text of added) {
      expect(body).toContain(text);
      body = body.split(text).join("");
    }
    for (const [now, was] of swaps ?? []) {
      expect(body).toContain(now);
      body = body.split(now).join(was);
    }
    expect(body).toBe(before.text);
  });
});
