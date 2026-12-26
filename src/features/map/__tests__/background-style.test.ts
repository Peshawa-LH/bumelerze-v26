import {
  backgroundErrorAction,
  backgroundSettledAction,
  buildPlainMapStyle,
  isPlainMapStyle,
  loadBackgroundStyle,
} from "../background-style";

const MAPTILER = { provider: "maptiler", url: "https://api.maptiler.com/x" } as const;
const OPENFREEMAP = {
  provider: "openfreemap",
  url: "https://tiles.openfreemap.org/x",
} as const;
const DOC = { version: 8, sources: { planet: { type: "vector" } }, layers: [] };

function answer(status: number, body: unknown = DOC) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** The pins have to be on screen before any background has arrived
 * (map review, 2026-12-26), so the map starts on its own plain ground. */
describe("buildPlainMapStyle", () => {
  it("needs nothing from the network", () => {
    for (const scheme of ["light", "dark"] as const) {
      const style = buildPlainMapStyle(scheme);
      expect(style.sources).toEqual({});
      expect(style.layers.map((layer) => layer.type)).toEqual(["background"]);
      expect(JSON.stringify(style)).not.toContain("http");
      expect(isPlainMapStyle(style)).toBe(true);
    }
    expect(buildPlainMapStyle("light")).not.toEqual(buildPlainMapStyle("dark"));
    expect(isPlainMapStyle(DOC)).toBe(false);
  });
});

describe("loadBackgroundStyle", () => {
  const run = (
    fetchImpl: jest.Mock,
    candidates: readonly (typeof MAPTILER | typeof OPENFREEMAP)[] = [
      MAPTILER,
      OPENFREEMAP,
    ],
    signal = new AbortController().signal,
  ) => loadBackgroundStyle({ candidates, signal, timeoutMs: 50, fetchImpl });

  it("takes the first provider that answers", async () => {
    const fetchImpl = jest.fn().mockResolvedValue(answer(200));
    expect(await run(fetchImpl)).toEqual({ provider: "maptiler", style: DOC });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("moves on when a provider refuses, is unreachable or sends something else", async () => {
    for (const first of [
      () => Promise.resolve(answer(429)),
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => Promise.resolve(answer(200, { hello: "not a style" })),
    ]) {
      const fetchImpl = jest
        .fn()
        .mockImplementationOnce(first)
        .mockResolvedValue(answer(200));
      expect(await run(fetchImpl)).toEqual({ provider: "openfreemap", style: DOC });
    }
  });

  it("does not wait forever for a provider that never answers", async () => {
    const fetchImpl = jest
      .fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue(answer(200));
    expect(await run(fetchImpl)).toEqual({ provider: "openfreemap", style: DOC });
  });

  it("answers null when nobody has a background", async () => {
    expect(await run(jest.fn().mockRejectedValue(new TypeError("offline")))).toBeNull();
  });

  it("stops asking once it is no longer wanted", async () => {
    const controller = new AbortController();
    const fetchImpl = jest.fn().mockImplementation(async () => {
      controller.abort();
      throw new TypeError("aborted");
    });
    expect(await run(fetchImpl, undefined, controller.signal)).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("backgroundErrorAction (one failed file is not a failed map)", () => {
  const base = { fromBackground: true, hasTile: false, provider: "maptiler" } as const;

  it("changes provider at once when MapTiler refuses its tiles", () => {
    for (const status of [401, 402, 403, 429]) {
      expect(backgroundErrorAction({ ...base, status })).toBe("switch");
    }
  });

  it("only notes any other failure", () => {
    expect(backgroundErrorAction({ ...base, status: 500 })).toBe("note");
    expect(backgroundErrorAction({ ...base, status: undefined })).toBe("note");
    expect(backgroundErrorAction({ ...base, provider: "openfreemap", status: 403 })).toBe(
      "note",
    );
  });

  it("ignores failures once tiles are on screen, and failures of our own layers", () => {
    expect(backgroundErrorAction({ ...base, hasTile: true, status: 429 })).toBe("ignore");
    expect(backgroundErrorAction({ ...base, fromBackground: false, status: 404 })).toBe(
      "ignore",
    );
  });
});

describe("backgroundSettledAction (the map has stopped loading)", () => {
  it("is ready with a tile, or with nothing gone wrong", () => {
    expect(
      backgroundSettledAction({ hasTile: true, hadError: true, provider: "maptiler" }),
    ).toBe("ready");
    expect(
      backgroundSettledAction({ hasTile: false, hadError: false, provider: "maptiler" }),
    ).toBe("ready");
  });

  it("without a single tile it tries the other provider, then says so", () => {
    expect(
      backgroundSettledAction({ hasTile: false, hadError: true, provider: "maptiler" }),
    ).toBe("switch");
    expect(
      backgroundSettledAction({
        hasTile: false,
        hadError: true,
        provider: "openfreemap",
      }),
    ).toBe("failed");
  });
});
