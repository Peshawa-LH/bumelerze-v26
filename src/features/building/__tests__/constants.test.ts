import {
  CODE_PATTERN,
  buildJoinLink,
  KEY_PATTERN,
  isValidCode,
  isValidKey,
  normalizeCode,
  normalizeKey,
  joinLinkParts,
  parseJoinLink,
} from "../constants";

describe("codes and keys", () => {
  it("accepts the shape the database generates", () => {
    expect(CODE_PATTERN.test("BMH-7K3Q9P")).toBe(true);
    expect(CODE_PATTERN.test("BMH-7K3Q9I")).toBe(false);
    expect(KEY_PATTERN.test("ABCD2345")).toBe(true);
    expect(KEY_PATTERN.test("ABCD234")).toBe(false);
  });

  it("cleans what people type: case, spaces, dashes and look-alike letters", () => {
    expect(normalizeCode("bmh-7k3q9p")).toBe("BMH-7K3Q9P");
    expect(normalizeCode(" bmh 7k3q9p ")).toBe("BMH-7K3Q9P");
    expect(normalizeCode("7K3Q9P")).toBe("BMH-7K3Q9P");
    expect(normalizeCode("BMH-7K3Q9O")).toBe("BMH-7K3Q90");
    expect(normalizeCode("BMH-7K3QL9")).toBe("BMH-7K3Q19");
    expect(normalizeKey("abcd-2345")).toBe("ABCD2345");
    expect(normalizeKey("ABCD 2345")).toBe("ABCD2345");
  });

  it("validates after cleaning", () => {
    expect(isValidCode("bmh 7k3q9p")).toBe(true);
    expect(isValidCode("BMH-12")).toBe(false);
    expect(isValidKey("abcd 2345")).toBe(true);
    expect(isValidKey("abc")).toBe(false);
  });

  it("a code body that starts with the letters BMH is kept when the prefix is missing", () => {
    expect(normalizeCode("BMH123")).toBe("BMH-BMH123");
  });
});

describe("join link (N6)", () => {
  it("builds the link from the code and key and nothing else", () => {
    const link = buildJoinLink("BMH-7K3Q9P", "ABCD2345");
    // The app's own route on the app host (D-1); the old bumelerze.com/join
    // links below still parse.
    expect(link).toBe("https://app.bumelerze.com/home/join?code=BMH-7K3Q9P#key=ABCD2345");
    expect(link).not.toMatch(/lat|lon|location/i);
  });

  it("[regression] keeps the key out of what a server sees: it goes after # (audit APP-05)", () => {
    const url = new URL(buildJoinLink("BMH-7K3Q9P", "ABCD2345"));
    // What the browser sends: the path and the query, never the part after #.
    expect(`${url.pathname}${url.search}`).toBe("/home/join?code=BMH-7K3Q9P");
    expect(url.searchParams.has("key")).toBe(false);
    expect(url.hash).toBe("#key=ABCD2345");
  });

  it("takes a link apart, with the address left over without the key", () => {
    expect(
      joinLinkParts("https://app.bumelerze.com/home/join?code=BMH-7K3Q9P#key=ABCD2345"),
    ).toEqual({
      code: "BMH-7K3Q9P",
      key: "ABCD2345",
      withoutKey: "https://app.bumelerze.com/home/join?code=BMH-7K3Q9P",
    });
    // A printed QR code from before: the key leaves the query, the rest stays.
    expect(joinLinkParts("/home/join?key=ABCD2345&code=BMH-7K3Q9P&utm=x")).toEqual({
      code: "BMH-7K3Q9P",
      key: "ABCD2345",
      withoutKey: "/home/join?code=BMH-7K3Q9P&utm=x",
    });
    expect(joinLinkParts("/home/join")).toEqual({
      code: "",
      key: "",
      withoutKey: "/home/join",
    });
    expect(joinLinkParts("/event/bml1?key=x")).toBeNull();
  });

  it("reads back the short link, the app's own and older links, the app-scheme link and lowercase or spaced values", () => {
    const expected = { code: "BMH-7K3Q9P", key: "ABCD2345" };
    expect(parseJoinLink(buildJoinLink("BMH-7K3Q9P", "ABCD2345"))).toEqual(expected);
    expect(parseJoinLink("bumelerze://home/join?code=bmh-7k3q9p#key=abcd2345")).toEqual(
      expected,
    );
    // The key after # wins over one in the query.
    expect(
      parseJoinLink(
        "https://app.bumelerze.com/home/join?code=BMH-7K3Q9P&key=WRONG000#key=ABCD2345",
      ),
    ).toEqual(expected);
    // QR codes printed before the short link, and the app's own route
    expect(
      parseJoinLink("https://bumelerze.com/app/home/join?code=BMH-7K3Q9P&key=ABCD2345"),
    ).toEqual(expected);
    expect(
      parseJoinLink("https://app.bumelerze.com/home/join?code=BMH-7K3Q9P&key=ABCD2345"),
    ).toEqual(expected);
    expect(parseJoinLink("bumelerze://home/join?code=BMH-7K3Q9P&key=ABCD2345")).toEqual(
      expected,
    );
    expect(
      parseJoinLink("  https://bumelerze.com/join?key=abcd2345&code=bmh-7k3q9p "),
    ).toEqual(expected);
    expect(
      parseJoinLink(
        "https://bumelerze.com/app/home/join/?code=BMH7K3Q9P&key=ABCD%202345",
      ),
    ).toEqual(expected);
  });

  it("refuses anything else: other pages, missing or malformed parts, plain text", () => {
    expect(parseJoinLink("https://example.com/?code=BMH-7K3Q9P&key=ABCD2345")).toBeNull();
    expect(parseJoinLink("https://bumelerze.com/join?code=BMH-7K3Q9P")).toBeNull();
    expect(
      parseJoinLink("https://bumelerze.com/join?code=BMH-7K3Q9P#other=1"),
    ).toBeNull();
    expect(
      parseJoinLink("https://bumelerze.com/join?code=BMH-12&key=ABCD2345"),
    ).toBeNull();
    expect(parseJoinLink("https://bumelerze.com/join")).toBeNull();
    expect(
      parseJoinLink("https://bumelerze.com/joint?code=BMH-7K3Q9P&key=ABCD2345"),
    ).toBeNull();
    expect(parseJoinLink("BMH-7K3Q9P")).toBeNull();
    expect(parseJoinLink("")).toBeNull();
  });
});
