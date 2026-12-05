import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * Web: the sign-in stays in the browser's storage, as supabase-js does by
 * default. The keychain store of the phone apps (`session-storage.ts`,
 * audit APP-03) has no web counterpart; there a session is exposed only
 * through injected script, which the strict security policy blocks (A2.3).
 * Its own file so the web bundle never includes `expo-secure-store`.
 */
export const authStorage = AsyncStorage;
