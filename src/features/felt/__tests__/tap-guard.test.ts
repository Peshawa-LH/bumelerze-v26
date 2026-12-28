import { createTapGuard, TAP_GUARD_MS } from "../tap-guard";

/** Each window of the flow replaces the one before it at the tap, so the
 * second tap of a double tap landed on the next window (review FR-4). */
it("takes the first tap, not a second one right after it", () => {
  const take = createTapGuard();
  expect(take(1_000)).toBe(true);
  expect(take(1_000 + TAP_GUARD_MS - 1)).toBe(false);
  expect(take(1_000 + TAP_GUARD_MS)).toBe(true);
});

it("is not held back by a clock that was set back", () => {
  const take = createTapGuard();
  expect(take(10_000)).toBe(true);
  expect(take(5_000)).toBe(true);
});
