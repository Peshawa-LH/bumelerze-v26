import { act, renderHook } from "@testing-library/react-native";

import type { Event } from "@/features/events";

import {
  resolveSheetSnapOutcome,
  selectedPinOffsetPx,
  sheetTotalHeightPx,
  sheetTranslateYForDetent,
  sheetVisibleHeightPx,
  SHEET_FLICK_VELOCITY_PX_PER_SEC,
  SHEET_OPEN_FULL_HEIGHT_FRACTION,
  SHEET_PEEK_HEIGHT_FRACTION,
  useEventSheetController,
} from "../event-sheet";

const CONTAINER_HEIGHT_PX = 1000;

function makeEvent(overrides: Partial<Event> = {}): Event {
  return {
    id: "us7000abcd",
    bumelerzeId: null,
    originTime: Date.UTC(2026, 7, 15, 12, 0, 0),
    lat: 35.56,
    lon: 45.43,
    depthKm: 10,
    magnitude: { value: 4.5, type: "mb" },
    placeName: "32 km SE of Halabja, Iraq",
    provenance: {
      provider: "usgs",
      providerId: "us7000abcd",
      fetchedAt: Date.now(),
      providerUpdatedAt: Date.now(),
    },
    sig: 300,
    isRegional: true,
    url: "https://earthquake.usgs.gov/earthquakes/eventpage/us7000abcd",
    ...overrides,
  };
}

/** One resting height since 2026-09-27: the sheet shows every basic fact
 * of an event at once, so there is nothing to expand to. The only ways out
 * are dismiss (down) and the full event route (up). */
describe("event-sheet: sizing helpers", () => {
  it("rests exactly as tall as its content once that is measured", () => {
    expect(sheetVisibleHeightPx(CONTAINER_HEIGHT_PX, 330)).toBe(330);
  });

  it("uses a fraction of the container only until the content is measured", () => {
    expect(sheetVisibleHeightPx(CONTAINER_HEIGHT_PX, null)).toBeCloseTo(
      CONTAINER_HEIGHT_PX * SHEET_PEEK_HEIGHT_FRACTION,
    );
  });

  it("never rests taller than the open-full height (small phone, large text)", () => {
    expect(sheetVisibleHeightPx(400, 700)).toBeCloseTo(
      400 * SHEET_OPEN_FULL_HEIGHT_FRACTION,
    );
  });

  it("computes the sheet's total rendered height as the open-full fraction", () => {
    expect(sheetTotalHeightPx(CONTAINER_HEIGHT_PX)).toBeCloseTo(
      CONTAINER_HEIGHT_PX * SHEET_OPEN_FULL_HEIGHT_FRACTION,
    );
  });

  it("derives translateY so exactly the resting height shows above the bottom edge", () => {
    const totalHeight = sheetTotalHeightPx(CONTAINER_HEIGHT_PX);
    expect(totalHeight - sheetTranslateYForDetent("peek", CONTAINER_HEIGHT_PX, 330)).toBe(
      330,
    );
  });
});

describe("event-sheet: snapping follows the measured height", () => {
  const SLOW_VELOCITY = 10;

  it("a sheet left at its own resting height stays, also when it is as tall as allowed", () => {
    for (const contentHeightPx of [250, 330, 860, 900, 1200]) {
      expect(
        resolveSheetSnapOutcome({
          currentHeightPx: sheetVisibleHeightPx(CONTAINER_HEIGHT_PX, contentHeightPx),
          velocityY: SLOW_VELOCITY,
          containerHeightPx: CONTAINER_HEIGHT_PX,
          contentHeightPx,
        }),
      ).toBe("peek");
    }
  });

  it("dismisses below half of the measured height", () => {
    const input = {
      velocityY: SLOW_VELOCITY,
      containerHeightPx: CONTAINER_HEIGHT_PX,
      contentHeightPx: 300,
    };
    expect(resolveSheetSnapOutcome({ ...input, currentHeightPx: 149 })).toBe("dismiss");
    expect(resolveSheetSnapOutcome({ ...input, currentHeightPx: 151 })).toBe("peek");
  });

  it("an upward flick still opens the full event from the tallest rest", () => {
    expect(
      resolveSheetSnapOutcome({
        currentHeightPx: 900,
        velocityY: -(SHEET_FLICK_VELOCITY_PX_PER_SEC + 100),
        containerHeightPx: CONTAINER_HEIGHT_PX,
        contentHeightPx: 1200,
      }),
    ).toBe("openFull");
  });
});

describe("event-sheet: selectedPinOffsetPx (the tapped pin stays in the visible strip)", () => {
  it("centres the pin between the controls and the sheet", () => {
    // 600 px map, controls 68 px, sheet 330 px: the strip is 68..270, its
    // middle 169, which is 131 px above the map's own middle.
    expect(
      selectedPinOffsetPx({ mapHeightPx: 600, controlsHeightPx: 68, sheetHeightPx: 330 }),
    ).toBe(-131);
  });

  it("keeps the pin above the sheet when there is almost no strip left", () => {
    const offset = selectedPinOffsetPx({
      mapHeightPx: 400,
      controlsHeightPx: 68,
      sheetHeightPx: 360,
    });
    expect(200 + offset).toBeLessThanOrEqual(40);
    expect(200 + offset).toBeGreaterThan(0);
  });

  it("does not move anything while the map has no size", () => {
    expect(
      selectedPinOffsetPx({ mapHeightPx: 0, controlsHeightPx: 68, sheetHeightPx: 0 }),
    ).toBe(0);
  });
});

describe("event-sheet: resolveSheetSnapOutcome (slow release — nearest by position)", () => {
  const SLOW_VELOCITY = 10;
  const peekPx = CONTAINER_HEIGHT_PX * SHEET_PEEK_HEIGHT_FRACTION;
  const openFullPx = CONTAINER_HEIGHT_PX * SHEET_OPEN_FULL_HEIGHT_FRACTION;

  it("snaps to dismiss when released below half of the resting height", () => {
    expect(
      resolveSheetSnapOutcome({
        currentHeightPx: peekPx / 2 - 1,
        velocityY: SLOW_VELOCITY,
        containerHeightPx: CONTAINER_HEIGHT_PX,
      }),
    ).toBe("dismiss");
  });

  it("snaps back to rest just above the dismiss boundary", () => {
    expect(
      resolveSheetSnapOutcome({
        currentHeightPx: peekPx / 2 + 1,
        velocityY: SLOW_VELOCITY,
        containerHeightPx: CONTAINER_HEIGHT_PX,
      }),
    ).toBe("peek");
  });

  it("snaps to rest exactly at the resting height", () => {
    expect(
      resolveSheetSnapOutcome({
        currentHeightPx: peekPx,
        velocityY: SLOW_VELOCITY,
        containerHeightPx: CONTAINER_HEIGHT_PX,
      }),
    ).toBe("peek");
  });

  it("stays at rest just short of the rest/openFull midpoint", () => {
    expect(
      resolveSheetSnapOutcome({
        currentHeightPx: (peekPx + openFullPx) / 2 - 1,
        velocityY: SLOW_VELOCITY,
        containerHeightPx: CONTAINER_HEIGHT_PX,
      }),
    ).toBe("peek");
  });

  it("hands off to openFull once dragged past the rest/openFull midpoint", () => {
    expect(
      resolveSheetSnapOutcome({
        currentHeightPx: (peekPx + openFullPx) / 2 + 1,
        velocityY: SLOW_VELOCITY,
        containerHeightPx: CONTAINER_HEIGHT_PX,
      }),
    ).toBe("openFull");
  });
});

describe("event-sheet: resolveSheetSnapOutcome (fast release — flick one step)", () => {
  const peekPx = CONTAINER_HEIGHT_PX * SHEET_PEEK_HEIGHT_FRACTION;

  it("a fast downward flick from near rest dismisses, even with little travel", () => {
    expect(
      resolveSheetSnapOutcome({
        currentHeightPx: peekPx - 5,
        velocityY: SHEET_FLICK_VELOCITY_PX_PER_SEC + 100,
        containerHeightPx: CONTAINER_HEIGHT_PX,
      }),
    ).toBe("dismiss");
  });

  it("a fast upward flick from near rest hands off to openFull, even with little travel", () => {
    expect(
      resolveSheetSnapOutcome({
        currentHeightPx: peekPx + 5,
        velocityY: -(SHEET_FLICK_VELOCITY_PX_PER_SEC + 100),
        containerHeightPx: CONTAINER_HEIGHT_PX,
      }),
    ).toBe("openFull");
  });

  it("a flick that would overshoot past openFull clamps at openFull", () => {
    expect(
      resolveSheetSnapOutcome({
        currentHeightPx: CONTAINER_HEIGHT_PX * SHEET_OPEN_FULL_HEIGHT_FRACTION,
        velocityY: -(SHEET_FLICK_VELOCITY_PX_PER_SEC + 100),
        containerHeightPx: CONTAINER_HEIGHT_PX,
      }),
    ).toBe("openFull");
  });

  it("a flick that would undershoot past dismiss clamps at dismiss", () => {
    expect(
      resolveSheetSnapOutcome({
        currentHeightPx: 0,
        velocityY: SHEET_FLICK_VELOCITY_PX_PER_SEC + 100,
        containerHeightPx: CONTAINER_HEIGHT_PX,
      }),
    ).toBe("dismiss");
  });

  it("velocity just under the threshold is NOT a flick: position alone decides", () => {
    const openFullPx = CONTAINER_HEIGHT_PX * SHEET_OPEN_FULL_HEIGHT_FRACTION;
    // Just short of the rest/openFull midpoint, moving up fast but under
    // the flick threshold: a flick would hand off, a slow release rests.
    expect(
      resolveSheetSnapOutcome({
        currentHeightPx: (peekPx + openFullPx) / 2 - 1,
        velocityY: -(SHEET_FLICK_VELOCITY_PX_PER_SEC - 1),
        containerHeightPx: CONTAINER_HEIGHT_PX,
      }),
    ).toBe("peek");
  });
});

describe("useEventSheetController", () => {
  it("starts closed (no content)", async () => {
    const { result } = await renderHook(() => useEventSheetController());
    expect(result.current.content).toBeNull();
    expect(result.current.detent).toBe("peek");
  });

  it("select() opens the sheet with the given event as content", async () => {
    const { result } = await renderHook(() => useEventSheetController());
    const event = makeEvent();

    await act(() => {
      result.current.select(event);
    });

    expect(result.current.content).toEqual(event);
    expect(result.current.detent).toBe("peek");
  });

  it("selecting a DIFFERENT event replaces the content", async () => {
    const { result } = await renderHook(() => useEventSheetController());
    const first = makeEvent({ id: "first" });
    const second = makeEvent({ id: "second" });

    await act(() => {
      result.current.select(first);
    });
    await act(() => {
      result.current.select(second);
    });

    expect(result.current.content).toEqual(second);
  });

  it("dismiss() clears the content", async () => {
    const { result } = await renderHook(() => useEventSheetController());

    await act(() => {
      result.current.select(makeEvent());
    });
    await act(() => {
      result.current.dismiss();
    });

    expect(result.current.content).toBeNull();
    expect(result.current.detent).toBe("peek");
  });
});
