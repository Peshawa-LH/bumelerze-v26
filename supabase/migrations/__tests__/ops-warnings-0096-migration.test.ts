import { functionSource, readCode, readMigration } from "../sql-test-utils";

/**
 * Static checks of migration 0096. What it DOES is tested on a real database
 * in `behaviour/0096-ops-warnings.behaviour.mjs` (`npm run test:sql`).
 */
const FILE = "0096_ops_warnings.sql";
const raw = readMigration(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const code = readCode(FILE);
const before = readCode("0072_shake_worker_dispatch.sql");

describe("migration 0096: warnings that are hard to miss", () => {
  it("can be pasted as one line", () => {
    expect(/^[\x00-\x7F]*$/.test(raw)).toBe(true);
    expect(raw).not.toContain("?");
    for (const text of raw.split("\n")) {
      const part = text.trimStart();
      if (!part.startsWith("--")) {
        expect(part).not.toContain("--");
      }
    }
    expect(flat(code)).not.toMatch(/\b(begin|commit|rollback)\s*;/i);
  });

  it("admin_source_status is its 0072 body plus the two new fields", () => {
    const now = flat(functionSource(code, "admin_source_status"));
    const added =
      " 'token_expires_at', s.token_expires_at, 'maps_overdue', public.shake_maps_overdue(),";
    expect(now).toContain(added);
    expect(now.replace(added, "")).toBe(
      flat(functionSource(before, "admin_source_status")),
    );
  });

  it("the token is read in one place, for the request header, and never stored", () => {
    const dispatch = functionSource(code, "dispatch_shake_worker");
    expect(dispatch.match(/into v_token\b/g)).toHaveLength(1);
    expect(dispatch.match(/v_token/g)).toHaveLength(
      functionSource(before, "dispatch_shake_worker").match(/v_token/g)?.length ?? 0,
    );
    expect(code.replace(dispatch, "")).not.toContain("decrypted_secret");
  });
});
