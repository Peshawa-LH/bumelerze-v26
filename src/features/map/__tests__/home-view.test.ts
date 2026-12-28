import { REGION_BBOX } from "@/features/events";

import { homeBbox, homeBboxAround } from "../home-view";

describe("homeBboxAround", () => {
  it("frames about 150 km around the reader, the same spans as the web map's Home", () => {
    expect(homeBboxAround(35.56, 45.43)).toEqual({
      minLat: 35.56 - 0.7,
      maxLat: 35.56 + 0.7,
      minLon: 45.43 - 0.9,
      maxLon: 45.43 + 0.9,
    });
  });
});

describe("[MP-7] homeBbox", () => {
  it("is the reader's own area inside the region", () => {
    expect(homeBbox({ lat: 35.56, lon: 45.43 })).toEqual(homeBboxAround(35.56, 45.43));
  });

  it("is all of Kurdistan for a reader abroad, or without a location", () => {
    expect(homeBbox({ lat: 50.98, lon: 11.33 })).toEqual(REGION_BBOX);
    expect(homeBbox(null)).toEqual(REGION_BBOX);
  });
});
