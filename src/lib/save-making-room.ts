import AsyncStorage from "@react-native-async-storage/async-storage";

import { QUERY_CACHE_KEY } from "./query-cache-key";

/** The newest value of each key: a second try never writes an older one over
 * a save that came in between. */
const newest = new Map<string, string>();

/**
 * Saves something the person made. A browser gives a site about 5 MB: when it
 * does not fit, the saved earthquake list goes to make room, since that is
 * only a copy of what the agencies publish. False when it could not be saved
 * even so (the open app then still has it).
 */
export function saveMakingRoom(name: string, value: string): Promise<boolean> {
  newest.set(name, value);
  return AsyncStorage.setItem(name, value).then(
    () => true,
    async () => {
      try {
        await AsyncStorage.removeItem(QUERY_CACHE_KEY);
        await AsyncStorage.setItem(name, newest.get(name) ?? value);
        return true;
      } catch {
        return false;
      }
    },
  );
}
