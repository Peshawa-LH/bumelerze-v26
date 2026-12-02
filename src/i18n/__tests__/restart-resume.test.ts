/**
 * After a language switch restarts the app inside the same process, iOS came
 * back on Home or on an earthquake page opened from a link long before, not
 * on Settings where the switch was made (parity re-check K1); Android did the
 * same (check A1-1). The switcher notes where to come back to and forgets the
 * opened link; the first address after the restart is the noted screen, once.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Linking from "expo-linking";
import { Platform, Settings } from "react-native";

import {
  discardRestartResume,
  forgetOpenedLink,
  prepareForRestart,
  rememberRestartResume,
  RESTART_RESUME_MAX_AGE_MS,
  takeRestartResume,
  takeRestartResumeAsync,
} from "../restart-resume";

// The app's user defaults, behind React Native's own `Settings` (iOS).
jest.mock("react-native/Libraries/Settings/NativeSettingsManager", () => ({
  __esModule: true,
  default: {
    getConstants: () => ({ settings: {} }),
    setValues: jest.fn(),
    deleteValues: jest.fn(),
  },
}));

const KEY = "bumelerze.resumeAfterRestart";
const ORIGINAL_OS = Platform.OS;
const stored = () => Settings.get(KEY) as unknown;

beforeEach(async () => {
  Settings.set({ [KEY]: null });
  await AsyncStorage.clear();
});

afterEach(() => {
  jest.restoreAllMocks();
  Platform.OS = ORIGINAL_OS;
});

describe("the screen to come back to after a restart", () => {
  it("[regression] gives back the noted screen once, right after the restart", async () => {
    await rememberRestartResume("/settings", 1_000);
    expect(takeRestartResume(1_500)).toBe("/settings");
    // Used: a later start (or restart) opens what it would have opened.
    expect(stored()).toBeNull();
    expect(takeRestartResume(1_600)).toBeNull();
  });

  it("ignores a note from an earlier run", async () => {
    await rememberRestartResume("/settings", 1_000);
    expect(takeRestartResume(1_000 + RESTART_RESUME_MAX_AGE_MS + 1)).toBeNull();
    expect(stored()).toBeNull();
  });

  it("ignores anything that is not an app path", () => {
    Settings.set({ [KEY]: JSON.stringify({ path: "https://example.com", at: 1_000 }) });
    expect(takeRestartResume(1_100)).toBeNull();
    Settings.set({ [KEY]: "not json" });
    expect(takeRestartResume(1_100)).toBeNull();
    Settings.set({ [KEY]: JSON.stringify({ path: "/settings", at: 2_000 }) });
    expect(takeRestartResume(1_100)).toBeNull();
  });

  it("keeps nothing on the web", async () => {
    Platform.OS = "web";
    await rememberRestartResume("/settings", 1_000);
    expect(stored()).toBeNull();
    expect(await AsyncStorage.getItem(KEY)).toBeNull();
    expect(takeRestartResume(1_100)).toBeNull();
    expect(await takeRestartResumeAsync(1_100)).toBeNull();
  });

  it("a restart that did not happen leaves no note behind", async () => {
    await rememberRestartResume("/settings", 1_000);
    await discardRestartResume();
    expect(takeRestartResume(1_100)).toBeNull();
  });
});

describe("Android: the note lives in the app's storage (A1-1)", () => {
  beforeEach(() => {
    Platform.OS = "android";
  });

  it("[regression] gives back the noted screen once, right after the restart", async () => {
    await rememberRestartResume("/settings", 1_000);
    // Not in iOS's settings: Android has none.
    expect(stored()).toBeNull();
    expect(await takeRestartResumeAsync(1_500)).toBe("/settings");
    expect(await AsyncStorage.getItem(KEY)).toBeNull();
    expect(await takeRestartResumeAsync(1_600)).toBeNull();
  });

  it("ignores a note from an earlier run, and removes it", async () => {
    await rememberRestartResume("/settings", 1_000);
    expect(await takeRestartResumeAsync(1_000 + RESTART_RESUME_MAX_AGE_MS + 1)).toBeNull();
    expect(await AsyncStorage.getItem(KEY)).toBeNull();
  });

  it("ignores anything that is not an app path", async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify({ path: "bumelerze://event/x", at: 1_000 }));
    expect(await takeRestartResumeAsync(1_100)).toBeNull();
    await AsyncStorage.setItem(KEY, "not json");
    expect(await takeRestartResumeAsync(1_100)).toBeNull();
  });

  it("the iOS reader finds nothing on Android", async () => {
    await rememberRestartResume("/settings", 1_000);
    expect(takeRestartResume(1_100)).toBeNull();
  });

  it("a restart that did not happen leaves no note behind", async () => {
    await rememberRestartResume("/settings", 1_000);
    await discardRestartResume();
    expect(await takeRestartResumeAsync(1_100)).toBeNull();
  });

  it("an unreadable store means no note, never a crash", async () => {
    jest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("disk"));
    await expect(takeRestartResumeAsync(1_100)).resolves.toBeNull();
  });
});

describe("prepareForRestart", () => {
  it("forgets the opened link and notes the screen, Home by default", async () => {
    const clear = jest
      .spyOn(Linking, "clearInitialURL")
      .mockImplementation(() => undefined);
    await prepareForRestart(undefined, 1_000);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(takeRestartResume(1_100)).toBe("/");

    Platform.OS = "android";
    await prepareForRestart("/settings", 1_000);
    expect(await takeRestartResumeAsync(1_100)).toBe("/settings");
  });
});

describe("forgetOpenedLink", () => {
  it("[regression] clears the link iOS would open again after the restart", () => {
    const clear = jest
      .spyOn(Linking, "clearInitialURL")
      .mockImplementation(() => undefined);
    forgetOpenedLink();
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it("does nothing on the web", () => {
    Platform.OS = "web";
    const clear = jest
      .spyOn(Linking, "clearInitialURL")
      .mockImplementation(() => undefined);
    forgetOpenedLink();
    expect(clear).not.toHaveBeenCalled();
  });
});
