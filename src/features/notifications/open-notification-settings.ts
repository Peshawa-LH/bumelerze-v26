import Constants from "expo-constants";
import * as Linking from "expo-linking";
import { Platform } from "react-native";

/** Android's page for one app's notifications (Android 8 and later). */
export const ANDROID_APP_NOTIFICATION_SETTINGS = "android.settings.APP_NOTIFICATION_SETTINGS";
/** The extra that tells that page which app to show. */
export const ANDROID_EXTRA_APP_PACKAGE = "android.provider.extra.APP_PACKAGE";

const FALLBACK_ANDROID_PACKAGE = "org.bumelerze.app";

/**
 * "Open Settings" next to a refused notification permission: the place on
 * the phone where alerts can be switched back on.
 *
 * - Android: straight to the app's Notifications page. `Linking.openSettings()`
 *   opens the App info page, one tap short of it (Android check A1-4,
 *   2 Dec 2026). If the phone refuses that page, App info opens as before.
 * - iOS: the app's page in Settings, which has the Notifications row.
 *
 * Never on the web (no settings app to open); callers hide the button there.
 */
export async function openNotificationSettings(): Promise<void> {
  if (Platform.OS === "android") {
    const packageName = Constants.expoConfig?.android?.package ?? FALLBACK_ANDROID_PACKAGE;
    try {
      await Linking.sendIntent(ANDROID_APP_NOTIFICATION_SETTINGS, [
        { key: ANDROID_EXTRA_APP_PACKAGE, value: packageName },
      ]);
      return;
    } catch {
      // Opens App info below.
    }
  }
  await Linking.openSettings();
}
