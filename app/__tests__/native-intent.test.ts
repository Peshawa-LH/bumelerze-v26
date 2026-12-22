/**
 * app/+native-intent.tsx: how the iOS/Android app resolves the addresses it
 * is opened with, and that each link is noted for after onboarding. The
 * root layout must mount the hook that opens a noted link (read from the
 * source: rendering the root layout needs the whole app).
 */
import fs from "node:fs";
import path from "node:path";

import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform, Settings } from "react-native";

import { forgetJoinKey, heldJoinKey } from "@/features/links/join-key";
import { useArrivedLinkStore } from "@/features/links/pending-link";
import { prepareForRestart, rememberRestartResume } from "@/i18n/restart-resume";
import { redirectSystemPath } from "../+native-intent";

// The app's user defaults, behind React Native's own `Settings` (iOS).
jest.mock("react-native/Libraries/Settings/NativeSettingsManager", () => ({
  __esModule: true,
  default: {
    getConstants: () => ({ settings: {} }),
    setValues: jest.fn(),
    deleteValues: jest.fn(),
  },
}));

const ORIGINAL_OS = Platform.OS;

beforeEach(async () => {
  useArrivedLinkStore.setState({ arrived: null });
  await AsyncStorage.clear();
});

afterEach(() => {
  Platform.OS = ORIGINAL_OS;
});

describe("redirectSystemPath", () => {
  it("[regression] opens the screen a language switch was made on after its restart, not the last link (parity re-check K1)", async () => {
    await rememberRestartResume("/settings");
    // iOS hands the app the last link it opened, long before the switch.
    expect(
      redirectSystemPath({ path: "bumelerze://event/bml20170001", initial: true }),
    ).toBe("/settings");
    expect(useArrivedLinkStore.getState().arrived).toBeNull();
    // Once only: the next start opens what it is given.
    expect(
      redirectSystemPath({ path: "bumelerze://event/bml20170001", initial: true }),
    ).toBe("/event/bml20170001");
  });

  it("leaves a link that arrives while the app runs alone, even with a note waiting", async () => {
    await rememberRestartResume("/settings");
    expect(
      redirectSystemPath({ path: "bumelerze://event/bml20170001", initial: false }),
    ).toBe("/event/bml20170001");
    Settings.set({ "bumelerze.resumeAfterRestart": null });
  });

  it.each([
    ["https://app.bumelerze.com/e/bml20170001", "/event/bml20170001"],
    ["https://app.bumelerze.com/u/peshawa", "/u/peshawa"],
    ["https://app.bumelerze.com/home/join?code=AB&key=xy", "/home/join?code=AB"],
    ["bumelerze://e/bml20170001", "/event/bml20170001"],
    ["bumelerze://event/bml20170001", "/event/bml20170001"],
    ["https://bumelerze.com/join?code=AB&key=xy", "/home/join?code=AB"],
  ])("opens %s at %s and notes it", (url, expected) => {
    expect(redirectSystemPath({ path: url, initial: true })).toBe(expected);
    expect(useArrivedLinkStore.getState().arrived).toBe(expected);
  });

  it.each([
    "https://app.bumelerze.com/home/join?code=BMH-7K3Q9P#key=ABCD2345",
    "https://app.bumelerze.com/home/join?code=BMH-7K3Q9P&key=ABCD2345",
    "bumelerze://home/join?code=BMH-7K3Q9P#key=ABCD2345",
  ])(
    "[regression] %s: the key is held for the join form, never in the route or the noted link (audit APP-05)",
    (url) => {
      forgetJoinKey();
      expect(redirectSystemPath({ path: url, initial: true })).toBe(
        "/home/join?code=BMH-7K3Q9P",
      );
      expect(useArrivedLinkStore.getState().arrived).toBe("/home/join?code=BMH-7K3Q9P");
      expect(heldJoinKey("BMH-7K3Q9P")).toBe("ABCD2345");
      forgetJoinKey();
    },
  );

  it("starts at Home for an address that is not a screen, and stays put later", () => {
    const callback = "bumelerze://auth/callback?code=abc";
    expect(redirectSystemPath({ path: callback, initial: true })).toBe("/");
    expect(redirectSystemPath({ path: callback, initial: false })).toBeNull();
    expect(
      redirectSystemPath({ path: "https://bumelerze.com/privacy.html", initial: false }),
    ).toBeNull();
    expect(useArrivedLinkStore.getState().arrived).toBeNull();
  });

  it("hands the development build's own links back unchanged", () => {
    const devClient =
      "bumelerze://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8086";
    expect(redirectSystemPath({ path: devClient, initial: true })).toBe(devClient);
    expect(useArrivedLinkStore.getState().arrived).toBeNull();
  });

  it("does not note a plain start of the app", () => {
    expect(redirectSystemPath({ path: "bumelerze://", initial: true })).toBe("/");
    expect(useArrivedLinkStore.getState().arrived).toBeNull();
  });
});

describe("redirectSystemPath on Android (check A1-1)", () => {
  beforeEach(() => {
    Platform.OS = "android";
  });

  it("[regression] after a language switch opens Settings, not the link that launched the app", async () => {
    await prepareForRestart("/settings");
    // Android hands over the launch intent's link again after the restart.
    await expect(
      redirectSystemPath({ path: "bumelerze://event/bml20170001", initial: true }),
    ).resolves.toBe("/settings");
    expect(useArrivedLinkStore.getState().arrived).toBeNull();
    // Once only: the next start opens what it is given.
    await expect(
      redirectSystemPath({ path: "bumelerze://event/bml20170001", initial: true }),
    ).resolves.toBe("/event/bml20170001");
    expect(useArrivedLinkStore.getState().arrived).toBe("/event/bml20170001");
  });

  it("an update applied on resume restarts on Home, not on the launch link", async () => {
    await prepareForRestart();
    await expect(
      redirectSystemPath({ path: "bumelerze://event/bml20170001", initial: true }),
    ).resolves.toBe("/");
  });

  it("without a note opens links as before", async () => {
    await expect(
      redirectSystemPath({
        path: "https://app.bumelerze.com/e/bml20170001",
        initial: true,
      }),
    ).resolves.toBe("/event/bml20170001");
    await expect(
      redirectSystemPath({ path: "bumelerze://auth/callback?code=abc", initial: true }),
    ).resolves.toBe("/");
  });

  it("an unreadable store opens the link, never a crash", async () => {
    jest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("disk"));
    await expect(
      redirectSystemPath({ path: "bumelerze://event/bml20170001", initial: true }),
    ).resolves.toBe("/event/bml20170001");
  });

  it("a link that arrives while the app runs is answered at once", async () => {
    await prepareForRestart("/settings");
    expect(
      redirectSystemPath({ path: "bumelerze://event/bml20170001", initial: false }),
    ).toBe("/event/bml20170001");
  });
});

describe("the root layout", () => {
  const source = fs.readFileSync(path.join(__dirname, "../_layout.tsx"), "utf8");

  it("opens a link kept during onboarding, before a requested tour", () => {
    const linkAt = source.search(/\busePendingLink\(\{/);
    const tourAt = source.search(/\buseLaunchPendingTour\(onboardingCompleted\)/);
    expect(linkAt).toBeGreaterThan(-1);
    expect(tourAt).toBeGreaterThan(linkAt);
  });
});

describe("language switches that restart the app (parity re-check K1)", () => {
  const read = (file: string) =>
    fs.readFileSync(path.join(__dirname, "..", file), "utf8");

  it("Settings comes back to Settings, as the web's reload does", () => {
    expect(read("(tabs)/(settings)/settings.tsx")).toMatch(
      /useLocaleSwitcher\(\{\s*resumePath:\s*"\/settings"/,
    );
  });

  it("onboarding comes back to its own start, which opens the saved step", () => {
    // The language screen is the flow's start since 26.5.14 (`onboarding/index.tsx`).
    expect(read("onboarding/index.tsx")).toMatch(/resumePath:\s*"\/onboarding"/);
  });
});
