/** Focuses `element` without the browser scrolling it into view. A focused
 * element is scrolled to even inside a box with hidden overflow, which moved
 * the whole event preview sheet up over the map. */
export function focusWithoutScroll(element: HTMLElement | null | undefined): void {
  element?.focus?.({ preventScroll: true });
}
