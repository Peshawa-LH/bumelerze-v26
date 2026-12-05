import { Platform } from "react-native";

import {
  PhotoUnusableError,
  dataUriMimeType,
  isPhotoUnusableError,
  toDurablePhotoUri,
} from "../durable-photo-uri";

/** What a refused photo looks like to the screens (security audit APP-10). */
const UNUSABLE = { name: "PhotoUnusableError" };

const mockWriteFile = jest.fn();
jest.mock("../durable-photo-file", () => ({
  writeDurablePhotoFile: (...args: unknown[]) => mockWriteFile(...args),
  releaseDurablePhoto: jest.fn(),
}));

/** Eleven feedback screenshots died on 2026-09-27 because a web `blob:`
 * uri was persisted and fetched later; this helper reads the bytes at pick
 * time instead. */
describe("dataUriMimeType", () => {
  it.each([
    ["data:image/png;base64,iVBOR", "image/png"],
    ["data:image/jpeg;base64,/9j/", "image/jpeg"],
    ["data:IMAGE/WEBP;base64,UklG", "image/webp"],
  ])("reads the declared type of %s", (uri, mime) => {
    expect(dataUriMimeType(uri)).toBe(mime);
  });

  it.each([
    "blob:https://bumelerze.com/1234",
    "file:///tmp/photo.jpg",
    "https://x/y.png",
    "",
  ])("returns null for a non-data uri %s", (uri) => {
    expect(dataUriMimeType(uri)).toBeNull();
  });
});

describe("toDurablePhotoUri", () => {
  const originalOS = Platform.OS;
  afterEach(() => {
    Object.defineProperty(Platform, "OS", { value: originalOS, configurable: true });
    delete (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
  });

  it("on a phone, keeps a downscaled copy at the web's size and quality, never the picker's cache file", async () => {
    // iOS parity item 14: the picker's file was passed straight through,
    // from a cache folder the system may empty before a queued upload.
    Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
    mockWriteFile.mockResolvedValue("file:///docs/photos/a.jpg");
    const asset = { uri: "file:///cache/p.jpg", width: 4032, height: 3024 };
    await expect(toDurablePhotoUri(asset)).resolves.toBe("file:///docs/photos/a.jpg");
    expect(mockWriteFile).toHaveBeenCalledWith(asset, 1600, 0.72);
    await toDurablePhotoUri(asset, { maxEdgePx: 256, quality: 0.8 });
    expect(mockWriteFile).toHaveBeenLastCalledWith(asset, 256, 0.8);
  });

  /** A browser canvas stand-in: draws the picked image and re-saves it as
   * JPEG (which, like the real canvas, carries no location). */
  function fakeCanvas(dataUrl: string) {
    const drawImage = jest.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toDataURL: jest.fn(() => dataUrl),
    };
    // This test runs without a browser page: a stand-in `document` that only
    // makes canvases (removed after each test).
    (globalThis as { document?: unknown }).document = { createElement: () => canvas };
    (globalThis as { createImageBitmap?: unknown }).createImageBitmap = jest.fn(
      async () => ({
        width: 4000,
        height: 3000,
        close: jest.fn(),
      }),
    );
    return { canvas, drawImage };
  }

  afterEach(() => {
    delete (globalThis as { document?: unknown }).document;
  });

  it("on web, re-saves the photo as a downscaled JPEG data uri", async () => {
    Object.defineProperty(Platform, "OS", { value: "web", configurable: true });
    const { canvas, drawImage } = fakeCanvas("data:image/jpeg;base64,/9j/AAA");
    const file = new Blob([Uint8Array.from([1, 2, 3])], { type: "image/jpeg" });
    const uri = await toDurablePhotoUri({ uri: "blob:https://bumelerze.com/abc", file });
    expect(uri).toBe("data:image/jpeg;base64,/9j/AAA");
    expect([canvas.width, canvas.height]).toEqual([1600, 1200]);
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(canvas.toDataURL).toHaveBeenCalledWith("image/jpeg", 0.72);
  });

  // Security audit APP-10: this path used to keep the picked file whole,
  // with the place it was taken, when the canvas could not redraw it.
  it("[regression] on web, refuses a photo the browser cannot redraw, never keeping the original", async () => {
    Object.defineProperty(Platform, "OS", { value: "web", configurable: true });
    // jsdom has no createImageBitmap, like a browser that cannot open a HEIC.
    const file = new Blob([Uint8Array.from([1, 2, 3])], { type: "image/heic" });
    await expect(
      toDurablePhotoUri({ uri: "blob:https://bumelerze.com/abc", file }),
    ).rejects.toMatchObject(UNUSABLE);
  });

  it("on web, refuses it when the canvas gives back no image", async () => {
    Object.defineProperty(Platform, "OS", { value: "web", configurable: true });
    fakeCanvas("data:,");
    const file = new Blob(["x"], { type: "image/jpeg" });
    await expect(
      toDurablePhotoUri({ uri: "blob:https://bumelerze.com/abc", file }),
    ).rejects.toMatchObject(UNUSABLE);
  });

  it("on web, refuses it when the picked file can no longer be read", async () => {
    Object.defineProperty(Platform, "OS", { value: "web", configurable: true });
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async () => {
      throw new TypeError("Load failed");
    }) as unknown as typeof fetch;
    try {
      await expect(
        toDurablePhotoUri({ uri: "blob:https://bumelerze.com/dead" }),
      ).rejects.toMatchObject(UNUSABLE);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("on a phone, passes the refusal on", async () => {
    Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
    mockWriteFile.mockRejectedValueOnce(new PhotoUnusableError());
    await expect(
      toDurablePhotoUri({ uri: "file:///cache/p.heic" }),
    ).rejects.toMatchObject(UNUSABLE);
  });
});

describe("isPhotoUnusableError", () => {
  it("knows a refused photo by name, and nothing else", () => {
    const copy = new Error("from another module copy");
    copy.name = "PhotoUnusableError";
    expect(isPhotoUnusableError(new PhotoUnusableError())).toBe(true);
    expect(isPhotoUnusableError(copy)).toBe(true);
    expect(isPhotoUnusableError(new Error("network"))).toBe(false);
    expect(isPhotoUnusableError("PhotoUnusableError")).toBe(false);
    expect(isPhotoUnusableError(null)).toBe(false);
  });
});
