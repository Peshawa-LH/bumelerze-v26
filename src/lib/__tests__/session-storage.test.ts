import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  SEALED_PREFIX,
  authStorage,
  keychainName,
  utf8Decode,
  utf8Encode,
} from "../session-storage";

/**
 * Phone apps' sign-in store (audit APP-03): the session is sealed with a key
 * from the keychain and never written in plain text. The keychain is an
 * in-memory map here, and AES a stand-in that only opens with the key that
 * sealed it (the real AES-GCM runs on the phone).
 */

jest.mock("expo-secure-store", () => {
  const store = new Map<string, string>();
  return {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 7,
    __store: store,
    __fail: { set: false },
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    setItemAsync: jest.fn(async function (this: unknown, key: string, value: string) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- the mock reads its own flag
      if (require("expo-secure-store").__fail.set) {
        throw new Error("keychain refused");
      }
      store.set(key, value);
    }),
    deleteItemAsync: jest.fn(async (key: string) => {
      store.delete(key);
    }),
  };
});

jest.mock("expo-crypto", () => {
  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  let counter = 0;
  class AESEncryptionKey {
    mockId: string;
    constructor(mockId: string) {
      this.mockId = mockId;
    }
    static async generate() {
      counter += 1;
      return new AESEncryptionKey(Buffer.from(`key-${counter}`).toString("base64"));
    }
    static async import(encoded: string) {
      return new AESEncryptionKey(encoded);
    }
    async encoded() {
      return this.mockId;
    }
  }
  class AESSealedData {
    mockKeyId: string;
    mockData: string;
    constructor(mockKeyId: string, mockData: string) {
      this.mockKeyId = mockKeyId;
      this.mockData = mockData;
    }
    static fromCombined(combined: string) {
      const parsed = JSON.parse(Buffer.from(combined, "base64").toString("utf8"));
      return new AESSealedData(parsed.k, parsed.d);
    }
    async combined() {
      return Buffer.from(
        JSON.stringify({ k: this.mockKeyId, d: this.mockData }),
      ).toString("base64");
    }
  }
  return {
    AESEncryptionKey,
    AESSealedData,
    aesEncryptAsync: jest.fn(async (bytes: Uint8Array, key: AESEncryptionKey) => {
      // Scrambled so a plain-text search of the stored value finds nothing.
      return new AESSealedData(key.mockId, b64(bytes.map((b) => b ^ 0x5a)));
    }),
    aesDecryptAsync: jest.fn(async (sealed: AESSealedData, key: AESEncryptionKey) => {
      if (sealed.mockKeyId !== key.mockId) {
        throw new Error("authentication tag mismatch");
      }
      return Uint8Array.from(Buffer.from(sealed.mockData, "base64")).map((b) => b ^ 0x5a);
    }),
  };
});

// eslint-disable-next-line @typescript-eslint/no-require-imports -- the mocked module's test handles
const secureStore = require("expo-secure-store") as {
  __store: Map<string, string>;
  __fail: { set: boolean };
};

const ITEM = "sb-bcgyxepgruwardhozvfq-auth-token";
const SESSION = JSON.stringify({
  access_token: "header.payload.signature-ACCESS",
  refresh_token: "refresh-REFRESH",
  user: { user_metadata: { display_name: "پێشەوا · Pêşewa · بيشوا 🌍" } },
});

beforeEach(async () => {
  await AsyncStorage.clear();
  secureStore.__store.clear();
  secureStore.__fail.set = false;
});

describe("phone sign-in store (APP-03)", () => {
  it("keeps the session sealed with a keychain key and reads it back, Kurdish and Arabic names intact", async () => {
    await authStorage.setItem(ITEM, SESSION);

    const stored = await AsyncStorage.getItem(ITEM);
    expect(stored?.startsWith(SEALED_PREFIX)).toBe(true);
    expect(stored).not.toContain("ACCESS");
    expect(stored).not.toContain("REFRESH");
    expect(secureStore.__store.has(keychainName(ITEM))).toBe(true);

    expect(await authStorage.getItem(ITEM)).toBe(SESSION);
  });

  it("keeps the key in the keychain for this phone only, readable after the first unlock", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- inspect the mock's calls
    const { setItemAsync } = require("expo-secure-store") as { setItemAsync: jest.Mock };
    await authStorage.setItem(ITEM, SESSION);
    expect(setItemAsync).toHaveBeenCalledWith(keychainName(ITEM), expect.any(String), {
      keychainAccessible: 7,
    });
  });

  it("reuses one key for later writes and a new session replaces the old one", async () => {
    await authStorage.setItem(ITEM, SESSION);
    const key = secureStore.__store.get(keychainName(ITEM));
    await authStorage.setItem(ITEM, "second");
    expect(secureStore.__store.get(keychainName(ITEM))).toBe(key);
    expect(await authStorage.getItem(ITEM)).toBe("second");
  });

  it("[upgrade] seals a plain-text session from an earlier build on its first read, without signing out", async () => {
    await AsyncStorage.setItem(ITEM, SESSION);
    expect(await authStorage.getItem(ITEM)).toBe(SESSION);
    expect((await AsyncStorage.getItem(ITEM))?.startsWith(SEALED_PREFIX)).toBe(true);
    expect(await authStorage.getItem(ITEM)).toBe(SESSION);
  });

  it("nothing stored: null, and no key is made", async () => {
    expect(await authStorage.getItem(ITEM)).toBeNull();
    expect(secureStore.__store.size).toBe(0);
  });

  it("a missing key (a backup restored onto another phone) means signed out, and the sealed text goes", async () => {
    await authStorage.setItem(ITEM, SESSION);
    secureStore.__store.clear();
    expect(await authStorage.getItem(ITEM)).toBeNull();
    expect(await AsyncStorage.getItem(ITEM)).toBeNull();
  });

  it("a key that does not open the text, or broken text, means signed out and never throws", async () => {
    await authStorage.setItem(ITEM, SESSION);
    secureStore.__store.set(keychainName(ITEM), Buffer.from("other").toString("base64"));
    await expect(authStorage.getItem(ITEM)).resolves.toBeNull();
    expect(await AsyncStorage.getItem(ITEM)).toBeNull();
    expect(secureStore.__store.has(keychainName(ITEM))).toBe(false);

    await authStorage.setItem(ITEM, SESSION);
    await AsyncStorage.setItem(ITEM, `${SEALED_PREFIX}not-base64-json`);
    await expect(authStorage.getItem(ITEM)).resolves.toBeNull();
  });

  it("a keychain that refuses: nothing is written in plain text, not even the old session", async () => {
    await AsyncStorage.setItem(ITEM, SESSION);
    secureStore.__fail.set = true;
    expect(await authStorage.getItem(ITEM)).toBe(SESSION);
    expect(await AsyncStorage.getItem(ITEM)).toBeNull();

    await expect(authStorage.setItem(ITEM, SESSION)).resolves.toBeUndefined();
    expect(await AsyncStorage.getItem(ITEM)).toBeNull();
  });

  it("sign-out removes both the sealed text and the key", async () => {
    await authStorage.setItem(ITEM, SESSION);
    await authStorage.removeItem(ITEM);
    expect(await AsyncStorage.getItem(ITEM)).toBeNull();
    expect(secureStore.__store.has(keychainName(ITEM))).toBe(false);
  });

  it("two first writes at once share one key, and the last one wins", async () => {
    await Promise.all([
      authStorage.setItem(ITEM, "first"),
      authStorage.setItem(ITEM, "last"),
    ]);
    expect(await authStorage.getItem(ITEM)).toBe("last");
  });

  it("keychain names keep only the characters the keychain allows", () => {
    expect(keychainName("sb-x-auth-token")).toBe("bumelerze.session-key.sb-x-auth-token");
    expect(keychainName("a/b c")).toBe("bumelerze.session-key.a_b_c");
  });
});

describe("UTF-8 for the sealed session", () => {
  it.each([
    ["ASCII", '{"a":1}'],
    ["Sorani", "بوومەلەرزە"],
    ["Kurmanji", "Erdhej û Pêşewa"],
    ["Arabic", "زلزال"],
    ["emoji and mixed", "a😀ب€"],
  ])("%s round-trips and matches Node's encoder", (_label, text) => {
    const bytes = utf8Encode(text);
    expect(Buffer.from(bytes).toString("utf8")).toBe(text);
    expect(Array.from(bytes)).toEqual(Array.from(Buffer.from(text, "utf8")));
    expect(utf8Decode(bytes)).toBe(text);
  });
});
