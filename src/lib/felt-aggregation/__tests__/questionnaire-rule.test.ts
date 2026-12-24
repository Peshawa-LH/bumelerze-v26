/**
 * When a report counts through the questionnaire and when through its chosen
 * level (review of the felt report, 2026-12-24): at least 5 of the 7 shaking
 * questions answered, the shelf question among them. Skipped questions add
 * nothing to the community weighted sum, so before this rule a level VII
 * report sent with "no damage" and no questionnaire counted as 1.0.
 */
import { EMPTY_TIER2_ANSWERS, type Tier2Answers } from "@/features/felt/types";

import { aggregateCell, countsByQuestionnaire } from "../index";
import type { AggregationInputReport } from "../types";

const FULL: Partial<Tier2Answers> = {
  felt: "yes",
  othersFelt: "everyone",
  motion: "strong",
  reaction: "very_frightened",
  stand: "difficult",
  shelf: "many_fell",
  picture: "yes",
  furniture: "yes",
  buildingDamageLevel: 3,
};

function answers(overrides: Partial<Tier2Answers>): Tier2Answers {
  return { ...EMPTY_TIER2_ANSWERS, ...overrides };
}

function people(
  count: number,
  cartoonLevel: 1 | 3 | 5 | 6 | 7 | 9,
  given: Partial<Tier2Answers> | null,
): AggregationInputReport[] {
  return Array.from({ length: count }, (_, i) => {
    const deviceId = `${cartoonLevel}-${given ? "d" : "l"}-${i}`;
    return given
      ? { tier: "tier2", deviceId, cartoonLevel, answers: answers(given) }
      : { tier: "tier1", deviceId, cartoonLevel };
  });
}

function cell(reports: AggregationInputReport[]) {
  const outcome = aggregateCell(reports);
  if (!outcome.ok) {
    throw new Error("no cell");
  }
  return outcome.cell;
}

describe("countsByQuestionnaire", () => {
  it.each([
    ["everything answered", FULL, true],
    ["nothing answered", {}, false],
    ["only the damage", { buildingDamageLevel: 1 }, false],
    ["only the pre-filled felt answer", { felt: "yes" }, false],
    [
      "five with the shelves",
      { felt: "yes", motion: "strong", reaction: "noticed", stand: "no", shelf: "no" },
      true,
    ],
    [
      "four with the shelves",
      { felt: "yes", motion: "strong", reaction: "noticed", shelf: "no" },
      false,
    ],
    ["six without the shelves", { ...FULL, shelf: null }, false],
  ] as const)("%s", (_name, given, expected) => {
    expect(countsByQuestionnaire(answers(given))).toBe(expected);
  });

  it("a moving car: motion and standing are never scored, so they do not count as answered", () => {
    expect(countsByQuestionnaire(answers({ ...FULL, situation: "moving_car" }))).toBe(
      true,
    );
    expect(
      countsByQuestionnaire(answers({ ...FULL, situation: "moving_car", picture: null })),
    ).toBe(false);
  });

  it("who else felt it and the damage answers are not shaking questions", () => {
    expect(
      countsByQuestionnaire(
        answers({
          felt: "yes",
          othersFelt: "everyone",
          motion: "strong",
          reaction: "noticed",
          shelf: "no",
          buildingDamageLevel: 5,
          roadDamageLevel: 3,
        }),
      ),
    ).toBe(false);
  });
});

describe("aggregateCell with the rule", () => {
  it.each([3, 5, 7, 9] as const)(
    "level %i sent with a damage answer only keeps its level",
    (level) => {
      for (const grade of [1, 3, 5] as const) {
        const result = cell(people(3, level, { buildingDamageLevel: grade }));
        expect(result.cdi).toBe(level);
        expect(result.nReports).toBe(3);
        expect(result.nTier2).toBe(0);
        expect(result.cws).toBeNull();
      }
    },
  );

  it("level only and level with damage are the same evidence", () => {
    const mixed = cell([
      ...people(5, 6, null),
      ...people(5, 6, { buildingDamageLevel: 1 }),
    ]);
    expect(mixed.cdi).toBe(6);
    expect(mixed.nReports).toBe(10);
  });

  it("a full questionnaire still counts by the formula, not by the level", () => {
    const result = cell(people(3, 9, FULL));
    expect(result.cdi).toBe(7);
    expect(result.nTier2).toBe(3);
  });

  it("a report without the damage window's level (old callers) keeps the formula", () => {
    const result = cell([
      { tier: "tier2", deviceId: "x", answers: answers({ felt: "yes" }) },
    ]);
    expect(result.nTier2).toBe(1);
    expect(result.cdi).toBe(2);
  });

  it("questionnaire and level reports combine by count, without the damage of level reports", () => {
    const result = cell([
      ...people(2, 7, FULL),
      ...people(2, 5, { buildingDamageLevel: 5 }),
    ]);
    expect(result.nTier2).toBe(2);
    expect(result.indexMeans.damage).toBe(0.75);
    expect(result.cdi).toBe(6);
  });
});
