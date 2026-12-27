import { focusManager, onlineManager } from "@tanstack/react-query";

import {
  __resetAccountStoreForTests,
  ensureAccountSync,
  useAccountStore,
} from "../store";

type Listener = (event: string, session: unknown) => void;
let mockListener: Listener | null = null;
let mockSession: unknown = null;

jest.mock("@/lib/supabase", () => ({
  getSupabaseClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: mockSession } }),
      onAuthStateChange: (cb: Listener) => {
        mockListener = cb;
        return { data: { subscription: { unsubscribe: jest.fn() } } };
      },
    },
  }),
}));
const mockRows = {
  profile: { userId: "u1", displayName: "Shilan", avatarPath: null },
  privateProfile: null,
};
const mockLoadProfile = jest.fn(async () => mockRows);
jest.mock("../service", () => ({
  loadProfile: () => mockLoadProfile(),
}));

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("account store", () => {
  beforeEach(() => {
    __resetAccountStoreForTests();
    mockListener = null;
    mockSession = null;
    mockLoadProfile.mockReset().mockResolvedValue(mockRows);
  });

  it("treats an anonymous session as anonymous", async () => {
    mockSession = { user: { id: "u1", is_anonymous: true } };
    ensureAccountSync();
    await flush();
    expect(useAccountStore.getState()).toMatchObject({
      status: "anonymous",
      userId: "u1",
    });
  });

  it("treats a non-anonymous user as an account and loads the profile", async () => {
    mockSession = { user: { id: "u1", is_anonymous: false, email: "a@b.co" } };
    ensureAccountSync();
    await flush();
    expect(useAccountStore.getState()).toMatchObject({
      status: "account",
      userId: "u1",
      email: "a@b.co",
      profileLoaded: true,
    });
    expect(useAccountStore.getState().profile?.displayName).toBe("Shilan");
  });

  it("drops back to anonymous on sign-out", async () => {
    mockSession = { user: { id: "u1", is_anonymous: false, email: "a@b.co" } };
    ensureAccountSync();
    await flush();
    mockListener?.("SIGNED_OUT", null);
    expect(useAccountStore.getState()).toMatchObject({
      status: "anonymous",
      userId: null,
      profile: null,
    });
  });

  describe("when the profile cannot be read (review PS-2)", () => {
    beforeEach(() => {
      jest.useFakeTimers();
      onlineManager.setOnline(true);
      focusManager.setFocused(true);
      mockSession = { user: { id: "u1", is_anonymous: false, email: "a@b.co" } };
      mockLoadProfile.mockRejectedValue(new Error("network"));
    });
    afterEach(() => {
      __resetAccountStoreForTests();
      onlineManager.setOnline(true);
      focusManager.setFocused(undefined);
      jest.useRealTimers();
    });
    const start = async () => {
      ensureAccountSync();
      await jest.advanceTimersByTimeAsync(10);
      expect(useAccountStore.getState()).toMatchObject({
        profileLoaded: false,
        profileFailed: true,
      });
    };
    const loaded = () => useAccountStore.getState();

    it("says so and tries again by itself", async () => {
      await start();
      mockLoadProfile.mockResolvedValue(mockRows);
      await jest.advanceTimersByTimeAsync(5_000);
      expect(loaded()).toMatchObject({ profileLoaded: true, profileFailed: false });
      const calls = mockLoadProfile.mock.calls.length;
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      expect(mockLoadProfile).toHaveBeenCalledTimes(calls);
    });

    it("waits longer each time, at most a minute", async () => {
      await start();
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      const calls = mockLoadProfile.mock.calls.length;
      expect(calls).toBeGreaterThan(8);
      expect(calls).toBeLessThan(16);
    });

    it("tries at once when the connection comes back", async () => {
      await start();
      onlineManager.setOnline(false);
      mockLoadProfile.mockResolvedValue(mockRows);
      onlineManager.setOnline(true);
      await jest.advanceTimersByTimeAsync(10);
      expect(loaded().profileLoaded).toBe(true);
    });

    it("tries at once when the app is opened again", async () => {
      await start();
      focusManager.setFocused(false);
      mockLoadProfile.mockResolvedValue(mockRows);
      focusManager.setFocused(true);
      await jest.advanceTimersByTimeAsync(10);
      expect(loaded().profileLoaded).toBe(true);
    });

    it("stops after a sign-out", async () => {
      await start();
      mockListener?.("SIGNED_OUT", null);
      const calls = mockLoadProfile.mock.calls.length;
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      expect(mockLoadProfile).toHaveBeenCalledTimes(calls);
      expect(loaded().profileFailed).toBe(false);
    });
  });
});
