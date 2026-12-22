import { readdirSync } from "fs";
import { join } from "path";

import { functionSource, readCode, readMigration } from "../sql-test-utils";

/**
 * Static checks of migration 0095. What it DOES is tested on a real database
 * in `behaviour/0095-border-alerts.behaviour.mjs` (`npm run test:sql`). These
 * keep the file pasteable, keep the three functions equal to their 0085
 * bodies apart from the area condition, and keep a later migration from
 * quietly going back to the home box alone.
 */
const FILE = "0095_border_alerts.sql";
const raw = readMigration(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const code = readCode(FILE);
const before = readCode("0085_hidden_earthquakes.sql");
const NAMES = ["events_alert_enqueue", "alert_plan_event", "alert_plan_run"];
const WIDER =
  /\((\w+)\.region_flag or public\.shake_worker_wanted\(\1\.lat, \1\.lon, \1\.magnitude\)\)/g;

describe("migration 0095: alerts for border earthquakes", () => {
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

  it.each(NAMES)("%s is its 0085 body with only the area condition widened", (name) => {
    const now = flat(functionSource(code, name));
    expect(now.match(WIDER)).toHaveLength(1);
    expect(now.replace(WIDER, "$1.region_flag")).toBe(flat(functionSource(before, name)));
  });

  it("is not undone by a later migration", () => {
    const later = readdirSync(join(__dirname, "..")).filter(
      (f) => /^\d{4}_.*\.sql$/.test(f) && f > FILE,
    );
    for (const file of later) {
      const text = readCode(file);
      for (const name of NAMES) {
        if (new RegExp(`create or replace function public\\.${name}\\s*\\(`).test(text)) {
          expect(functionSource(text, name)).toContain("shake_worker_wanted(");
        }
      }
    }
  });
});
