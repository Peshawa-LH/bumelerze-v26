/**
 * Android's Back button on the Map tab closes what is open on the map
 * before it leaves the tab (Android check A1-2, 2 Dec 2026: Back with an
 * earthquake preview open jumped to Home). One step per press, top first:
 * an open control (filters, map style), then the earthquake preview, then
 * a layer's info card. Nothing open: Back leaves the tab as usual.
 */
export type MapBackTarget = "control" | "sheet" | "info";

export interface MapBackState {
  controlOpen: boolean;
  sheetOpen: boolean;
  infoOpen: boolean;
}

export function mapBackTarget({ controlOpen, sheetOpen, infoOpen }: MapBackState): MapBackTarget | null {
  if (controlOpen) return "control";
  if (sheetOpen) return "sheet";
  if (infoOpen) return "info";
  return null;
}
