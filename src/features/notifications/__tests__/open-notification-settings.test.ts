import * as Linking from "expo-linking";
import { Platform } from "react-native";

import {
  ANDROID_APP_NOTIFICATION_SETTINGS,
  ANDROID_EXTRA_APP_PACKAGE,
  openNotificationSettings,
} from "../open-notification-settings";

jest.mock("expo-linking", () => ({
  openSettings: jest.fn(() => Promise.resolve()),
  sendIntent: jest.fn(() => Promise.resolve()),
}));
jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { android: { package: "org.bumelerze.app" } } },
}));

const originalOS = Platform.OS;
function setOS(os: typeof Platform.OS) {
  Object.defineProperty(Platform, "OS", { configurable: true, get: () => os });
}

describe("openNotificationSettings", () => {
  beforeEach(() => {
    (Linking.openSettings as jest.Mock).mockClear();
    (Linking.sendIntent as jest.Mock).mockReset().mockResolvedValue(undefined);
  });
  afterAll(() => setOS(originalOS));

  it("Android: opens the app's own Notifications page, not App info (A1-4)", async () => {
    setOS("android");
    await openNotificationSettings();
    expect(Linking.sendIntent).toHaveBeenCalledWith(ANDROID_APP_NOTIFICATION_SETTINGS, [
      { key: ANDROID_EXTRA_APP_PACKAGE, value: "org.bumelerze.app" },
    ]);
    expect(Linking.openSettings).not.toHaveBeenCalled();
  });

  it("Android: a phone that refuses that page gets App info, as before", async () => {
    setOS("android");
    (Linking.sendIntent as jest.Mock).mockRejectedValueOnce(new Error("no activity"));
    await openNotificationSettings();
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
  });

  it("iOS: the app's page in Settings (it has the Notifications row)", async () => {
    setOS("ios");
    await openNotificationSettings();
    expect(Linking.sendIntent).not.toHaveBeenCalled();
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
  });
});
