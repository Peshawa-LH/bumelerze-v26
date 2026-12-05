import { takeJoinKeyFromWebAddress } from "./join-key";

/**
 * Web: takes a family invite's key out of the page address before Expo Router
 * starts (security audit APP-05). Imported by the app's entry (index.js)
 * BEFORE `expo-router/entry`: Expo Router copies the address when its own
 * code loads (`initialUrl` in ExpoRoot) and later writes that copy back to
 * the address bar, so a clean-up after it would be undone. iOS/Android:
 * nothing here (app/+native-intent.tsx takes the key out there).
 */
takeJoinKeyFromWebAddress();
