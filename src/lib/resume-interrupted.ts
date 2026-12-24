/**
 * Offline queues keep `state: "syncing"` while a request is out, and save it.
 * When the app is closed at that moment, no request is out any more at the
 * next start, so the item goes back to "queued" and is sent again. Sending
 * twice is harmless: every queue sends its own client-made id, and the server
 * answers "already there" for one it has.
 *
 * The `merge` step of a persisted queue: only SAVED items are resumed. The
 * saved queue is read back a moment after the start, and an item added before
 * that may really be on its way.
 */
export function restoreQueue<
  Item extends { state: string },
  State extends { items: Item[] },
>(saved: unknown, current: State): State {
  const restored = { ...current, ...(saved as Partial<State> | undefined) };
  const savedItems = (saved as Partial<State> | undefined)?.items;
  if (!savedItems) {
    return restored;
  }
  return {
    ...restored,
    items: savedItems.map((item) =>
      item.state === "syncing" ? { ...item, state: "queued" } : item,
    ),
  };
}
