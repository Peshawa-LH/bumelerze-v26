import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  AESEncryptionKey,
  AESSealedData,
  aesDecryptAsync,
  aesEncryptAsync,
} from "expo-crypto";
import * as SecureStore from "expo-secure-store";

/**
 * iOS/Android: where supabase-js keeps the sign-in (security item A3, audit
 * APP-03). The session (access and refresh token, user) used to sit in plain
 * app storage, readable on a rooted or jailbroken phone. Now it is encrypted
 * (AES-256-GCM, `expo-crypto`) with a random key that lives in the phone's
 * keychain (`expo-secure-store`: iOS Keychain, Android Keystore); app storage
 * holds only the sealed text. This is Supabase's documented React Native
 * pattern; the keychain alone is too small for a whole session.
 *
 * - The key is readable after the first unlock (background work keeps the
 *   sign-in) and never leaves this phone: a backup restored onto another
 *   phone carries no key, so that phone asks to sign in again.
 * - A session written in plain text by an earlier build is sealed on its
 *   first read, so nobody is signed out by the update.
 * - Nothing here ever throws or falls back to plain text. Without a working
 *   keychain the session lives in memory for this run only; a key that is
 *   missing or does not open the text means "signed out".
 * - The web keeps the browser's storage (`session-storage.web.ts`).
 */

export interface AuthStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** Marks a sealed value in app storage (version 1 of the format). */
export const SEALED_PREFIX = "sealed1:";

const KEY_PREFIX = "bumelerze.session-key.";
const KEYCHAIN: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

/** The keychain entry for one storage item (the keychain allows letters,
 * digits, ".", "-" and "_" only). */
export function keychainName(item: string): string {
  return KEY_PREFIX + item.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** UTF-8 by hand: the AES calls take bytes, and the session holds names in
 * Kurdish and Arabic letters; the phones' JavaScript engine is not relied on
 * for `TextDecoder`. */
export function utf8Encode(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

export function utf8Decode(bytes: Uint8Array): string {
  // Reads past the end as 0: a cut-off sequence becomes a wrong character,
  // never an exception (AES-GCM already refuses tampered text).
  const at = (index: number): number => bytes[index] ?? 0;
  let text = "";
  let i = 0;
  while (i < bytes.length) {
    const first = at(i);
    let code: number;
    if (first < 0x80) {
      code = first;
      i += 1;
    } else if (first >= 0xf0) {
      code =
        ((first & 0x07) << 18) |
        ((at(i + 1) & 0x3f) << 12) |
        ((at(i + 2) & 0x3f) << 6) |
        (at(i + 3) & 0x3f);
      i += 4;
    } else if (first >= 0xe0) {
      code = ((first & 0x0f) << 12) | ((at(i + 1) & 0x3f) << 6) | (at(i + 2) & 0x3f);
      i += 3;
    } else {
      code = ((first & 0x1f) << 6) | (at(i + 1) & 0x3f);
      i += 2;
    }
    text += String.fromCodePoint(code);
  }
  return text;
}

// One operation at a time: two first writes at once must not each make
// their own key (the later key would no longer open the earlier text).
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

async function readKey(item: string): Promise<AESEncryptionKey | null> {
  const encoded = await SecureStore.getItemAsync(keychainName(item), KEYCHAIN);
  return encoded ? await AESEncryptionKey.import(encoded, "base64") : null;
}

async function keyFor(item: string): Promise<AESEncryptionKey> {
  const existing = await readKey(item);
  if (existing) {
    return existing;
  }
  const key = await AESEncryptionKey.generate();
  await SecureStore.setItemAsync(
    keychainName(item),
    await key.encoded("base64"),
    KEYCHAIN,
  );
  return key;
}

async function forget(item: string): Promise<void> {
  await Promise.allSettled([
    AsyncStorage.removeItem(item),
    SecureStore.deleteItemAsync(keychainName(item), KEYCHAIN),
  ]);
}

async function seal(item: string, value: string): Promise<void> {
  try {
    const key = await keyFor(item);
    const sealed = await aesEncryptAsync(utf8Encode(value), key);
    await AsyncStorage.setItem(item, SEALED_PREFIX + (await sealed.combined("base64")));
  } catch {
    // No keychain, or it refused: never plain text. The session stays in
    // memory for this run, and the next launch asks to sign in again.
    await forget(item);
  }
}

async function open(item: string): Promise<string | null> {
  let stored: string | null;
  try {
    stored = await AsyncStorage.getItem(item);
  } catch {
    return null;
  }
  if (stored === null) {
    return null;
  }
  if (!stored.startsWith(SEALED_PREFIX)) {
    // Written in plain text by a build before this one: seal it now.
    await seal(item, stored);
    return stored;
  }
  try {
    const key = await readKey(item);
    if (!key) {
      await forget(item);
      return null;
    }
    const sealed = AESSealedData.fromCombined(stored.slice(SEALED_PREFIX.length));
    return utf8Decode(await aesDecryptAsync(sealed, key));
  } catch {
    await forget(item);
    return null;
  }
}

export const authStorage: AuthStorage = {
  getItem: (item) => serial(() => open(item)),
  setItem: (item, value) => serial(() => seal(item, value)),
  removeItem: (item) => serial(() => forget(item)),
};
