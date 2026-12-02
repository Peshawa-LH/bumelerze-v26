import { mapBackTarget } from "../map-back";

const closed = { controlOpen: false, sheetOpen: false, infoOpen: false };

describe("mapBackTarget (Android Back on the Map tab, A1-2)", () => {
  it("closes the earthquake preview instead of leaving the tab", () => {
    expect(mapBackTarget({ ...closed, sheetOpen: true })).toBe("sheet");
  });

  it("closes an open filter or style panel first, one step per press", () => {
    expect(mapBackTarget({ controlOpen: true, sheetOpen: true, infoOpen: true })).toBe("control");
    expect(mapBackTarget({ ...closed, sheetOpen: true, infoOpen: true })).toBe("sheet");
    expect(mapBackTarget({ ...closed, infoOpen: true })).toBe("info");
  });

  it("nothing open: Back leaves the tab as usual", () => {
    expect(mapBackTarget(closed)).toBeNull();
  });
});
