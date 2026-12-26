import { focusWithoutScroll } from "../focus-without-scroll";

/** The browser scrolls a focused element into view, even inside a box with
 * hidden overflow: that pushed the event preview up over the map (2026-12-26). */
describe("focusWithoutScroll", () => {
  it("moves the focus and forbids the scroll that comes with it", () => {
    const focus = jest.fn();
    focusWithoutScroll({ focus } as unknown as HTMLElement);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("does nothing without an element", () => {
    expect(() => focusWithoutScroll(null)).not.toThrow();
  });
});
