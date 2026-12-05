import fs from "node:fs";
import path from "node:path";

import { Platform } from "react-native";

import {
  forgetJoinKey,
  heldJoinKey,
  holdJoinKey,
  takeJoinKeyFrom,
  takeJoinKeyFromWebAddress,
} from "../join-key";

/**
 * Security audit APP-05: a family invite's key used to sit in the address
 * (`/home/join?code=…&key=…`): in the host's request logs, the browser's
 * history and the link kept for after the welcome steps. Now it goes after
 * `#` and is taken out of the address the moment a link arrives.
 */

// `pending-link` imports the router; only its load-time note is used here.
jest.mock("expo-router", () => ({ useRouter: jest.fn(), usePathname: jest.fn() }));

const originalOS = Platform.OS;

function setOS(os: string) {
  Object.defineProperty(Platform, "OS", { value: os, configurable: true });
}

/** Inside `jest.isolateModules` every module is a fresh copy, `react-native`
 * too: the copy has to be told it runs in a browser as well. */
function freshWeb() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- the isolated copy of react-native
  const fresh = require("react-native") as typeof import("react-native");
  Object.defineProperty(fresh.Platform, "OS", { value: "web", configurable: true });
}

/** A browser page stand-in: address, history and this tab's storage. */
function fakePage(address: string) {
  const [pathAndQuery, hash = ""] = address.split("#");
  const [pathname = "", query = ""] = (pathAndQuery ?? "").split("?");
  const session = new Map<string, string>();
  const replaceState = jest.fn();
  const page = {
    location: {
      pathname,
      search: query ? `?${query}` : "",
      hash: hash ? `#${hash}` : "",
    },
    history: { state: { router: 1 }, replaceState },
    sessionStorage: {
      getItem: (name: string) => session.get(name) ?? null,
      setItem: (name: string, value: string) => void session.set(name, value),
      removeItem: (name: string) => void session.delete(name),
    },
  };
  Object.assign(window, page);
  return { replaceState, session };
}

function leavePage() {
  const w = window as unknown as Record<string, unknown>;
  delete w.location;
  delete w.history;
  delete w.sessionStorage;
}

afterEach(() => {
  forgetJoinKey();
  setOS(originalOS);
  leavePage();
});

describe("takeJoinKeyFrom (the phone's link hook)", () => {
  it.each([
    [
      "https://app.bumelerze.com/home/join?code=BMH-7K3Q9P#key=ABCD2345",
      "https://app.bumelerze.com/home/join?code=BMH-7K3Q9P",
    ],
    [
      "https://app.bumelerze.com/home/join?code=BMH-7K3Q9P&key=ABCD2345",
      "https://app.bumelerze.com/home/join?code=BMH-7K3Q9P",
    ],
    [
      "https://bumelerze.com/join?key=abcd2345&code=BMH-7K3Q9P",
      "https://bumelerze.com/join?code=BMH-7K3Q9P",
    ],
    [
      "bumelerze://home/join?code=BMH-7K3Q9P#key=ABCD2345",
      "bumelerze://home/join?code=BMH-7K3Q9P",
    ],
  ])("%s: holds the key and leaves %s", (address, rest) => {
    expect(takeJoinKeyFrom(address)).toBe(rest);
    expect(heldJoinKey("bmh-7k3q9p")).toBe("ABCD2345");
  });

  it.each([
    "https://app.bumelerze.com/e/bml20170001#key=ABCD2345",
    "https://app.bumelerze.com/home/join?code=BMH-7K3Q9P",
    "https://app.bumelerze.com/home/join",
    "bumelerze://auth/callback?code=abc",
  ])("leaves %s alone and holds nothing", (address) => {
    expect(takeJoinKeyFrom(address)).toBe(address);
    expect(heldJoinKey("BMH-7K3Q9P")).toBeNull();
  });
});

describe("the held key", () => {
  it("belongs to one home code, and a newer link replaces it", () => {
    holdJoinKey("BMH-7K3Q9P", "ABCD2345");
    expect(heldJoinKey("BMH-AAAAAA")).toBeNull();
    holdJoinKey("BMH-AAAAAA", "ZZZZ9999");
    expect(heldJoinKey("BMH-7K3Q9P")).toBeNull();
    expect(heldJoinKey("BMH-AAAAAA")).toBe("ZZZZ9999");
  });

  it("is gone after forgetJoinKey (a sent request, a sign-out)", () => {
    holdJoinKey("BMH-7K3Q9P", "ABCD2345");
    forgetJoinKey();
    expect(heldJoinKey("BMH-7K3Q9P")).toBeNull();
  });

  it("is never stored on a phone, only kept in memory", () => {
    const { session } = fakePage("/");
    holdJoinKey("BMH-7K3Q9P", "ABCD2345");
    expect(session.size).toBe(0);
  });
});

describe("web: the address the page was loaded with", () => {
  beforeEach(() => setOS("web"));

  it("[regression] takes the key out after #, rewrites the address bar without it and keeps the router's history state", () => {
    const { replaceState } = fakePage("/home/join?code=BMH-7K3Q9P#key=ABCD2345");
    takeJoinKeyFromWebAddress();
    expect(replaceState).toHaveBeenCalledWith(
      { router: 1 },
      "",
      "/home/join?code=BMH-7K3Q9P",
    );
    expect(heldJoinKey("BMH-7K3Q9P")).toBe("ABCD2345");
  });

  it("[regression] does the same for an old printed QR code with the key in the query", () => {
    const { replaceState } = fakePage("/home/join?code=BMH-7K3Q9P&key=ABCD2345");
    takeJoinKeyFromWebAddress();
    expect(replaceState).toHaveBeenCalledWith(
      { router: 1 },
      "",
      "/home/join?code=BMH-7K3Q9P",
    );
  });

  it("keeps the key in this tab, so the reload after choosing Sorani does not lose it", () => {
    const { session } = fakePage("/home/join?code=BMH-7K3Q9P#key=ABCD2345");
    takeJoinKeyFromWebAddress();
    expect(JSON.parse(session.get("bumelerze.join-key") ?? "null")).toEqual({
      code: "BMH-7K3Q9P",
      key: "ABCD2345",
    });
    // The reload: memory is empty, this tab's storage still has it.
    jest.isolateModules(() => {
      freshWeb();
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- a fresh copy of the module, as after a reload
      const fresh = require("../join-key") as typeof import("../join-key");
      expect(fresh.heldJoinKey("BMH-7K3Q9P")).toBe("ABCD2345");
      fresh.forgetJoinKey();
    });
    expect(session.has("bumelerze.join-key")).toBe(false);
  });

  it("leaves every other address untouched", () => {
    const { replaceState } = fakePage("/event/bml20170001#map");
    takeJoinKeyFromWebAddress();
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("[regression] the link noted for after the welcome steps has no key (pending-link loads after it)", () => {
    const { replaceState } = fakePage("/home/join?code=BMH-7K3Q9P#key=ABCD2345");
    // replaceState in a real browser changes the address the next reader sees.
    replaceState.mockImplementation((_state: unknown, _title: string, url: string) => {
      const [pathname = "", query = ""] = url.split("?");
      Object.assign(window.location, {
        pathname,
        search: query ? `?${query}` : "",
        hash: "",
      });
    });
    jest.isolateModules(() => {
      freshWeb();
      const { useArrivedLinkStore } =
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- loading the module runs its entry-link note
        require("../pending-link") as typeof import("../pending-link");
      expect(useArrivedLinkStore.getState().arrived).toBe("/home/join?code=BMH-7K3Q9P");
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- the same module copy pending-link used
      const keys = require("../join-key") as typeof import("../join-key");
      expect(keys.heldJoinKey("BMH-7K3Q9P")).toBe("ABCD2345");
      keys.forgetJoinKey();
    });
  });
});

describe("web: the key leaves the address before Expo Router starts", () => {
  it("[regression] the app's entry loads join-key-entry before expo-router/entry (Expo Router copies the address when it loads)", () => {
    const entry = fs.readFileSync(path.join(__dirname, "../../../../index.js"), "utf8");
    const keyStep = entry.indexOf('import "./src/features/links/join-key-entry";');
    const router = entry.indexOf('import "expo-router/entry";');
    expect(keyStep).toBeGreaterThan(-1);
    expect(router).toBeGreaterThan(keyStep);
  });

  it("join-key-entry takes the key out of the address as it loads", () => {
    setOS("web");
    const { replaceState } = fakePage("/home/join?code=BMH-7K3Q9P#key=ABCD2345");
    jest.isolateModules(() => {
      freshWeb();
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- loading the module is the step under test
      require("../join-key-entry");
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- the same module copy it used
      const keys = require("../join-key") as typeof import("../join-key");
      expect(keys.heldJoinKey("BMH-7K3Q9P")).toBe("ABCD2345");
      keys.forgetJoinKey();
    });
    expect(replaceState).toHaveBeenCalledWith(
      { router: 1 },
      "",
      "/home/join?code=BMH-7K3Q9P",
    );
  });
});
