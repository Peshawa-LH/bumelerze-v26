/**
 * `useLocaleSwitcher().pendingLocale` (first-visitor walk F-4): a language's
 * file can take 7-16 seconds to arrive on a slow phone, and nothing showed
 * that the tap was taken. The pickers show a spinner on this language's row
 * and take no other tap until it is shown (or the app restarts).
 */
import { act, renderHook } from "@testing-library/react-native";
import { Platform } from "react-native";

import { changeLocale, type ChangeLocaleResult } from "../index";
import { restartApp } from "../restart-app";
import { useLocaleSwitcher } from "../use-locale-switcher";

jest.mock("../index", () => ({
  ...jest.requireActual("../index"),
  changeLocale: jest.fn(),
}));
jest.mock("../restart-app", () => ({ restartApp: jest.fn(async () => undefined) }));
jest.mock("../restart-resume", () => ({
  prepareForRestart: async () => undefined,
  discardRestartResume: async () => undefined,
}));

const mockedChange = changeLocale as jest.MockedFunction<typeof changeLocale>;
const mockedRestart = restartApp as jest.MockedFunction<typeof restartApp>;
const ORIGINAL_OS = Platform.OS;

/** A changeLocale call that finishes when the test says so. */
function slowChange(): { finish: (result: ChangeLocaleResult) => void; fail: () => void } {
  let finish: (result: ChangeLocaleResult) => void = () => undefined;
  let fail: () => void = () => undefined;
  mockedChange.mockImplementationOnce(
    () =>
      new Promise<ChangeLocaleResult>((resolve, reject) => {
        finish = resolve;
        fail = () => reject(new Error("offline"));
      }),
  );
  return { finish: (result) => finish(result), fail: () => fail() };
}

beforeEach(() => {
  mockedChange.mockReset();
  mockedRestart.mockClear();
  Platform.OS = "web";
});

afterEach(() => {
  Platform.OS = ORIGINAL_OS;
});

it("names the language while it loads, and nothing once it is shown", async () => {
  const change = slowChange();
  const { result } = await renderHook(() => useLocaleSwitcher());
  expect(result.current.pendingLocale).toBeNull();

  let done: Promise<unknown> = Promise.resolve();
  await act(async () => {
    done = result.current.selectLocale("kmr");
  });
  expect(result.current.pendingLocale).toBe("kmr");

  await act(async () => {
    change.finish({ requiresRestart: false });
    await done;
  });
  expect(result.current.pendingLocale).toBeNull();
  expect(result.current.isRestarting).toBe(false);
});

it("takes no second tap while a language loads", async () => {
  slowChange();
  const { result } = await renderHook(() => useLocaleSwitcher());
  await act(async () => {
    void result.current.selectLocale("kmr");
  });
  let second: unknown;
  await act(async () => {
    second = await result.current.selectLocale("ar");
  });
  expect(second).toEqual({ requiresRestart: false, restartFailed: false });
  expect(mockedChange).toHaveBeenCalledTimes(1);
  expect(result.current.pendingLocale).toBe("kmr");
});

it("lets the reader try again when the language could not be loaded", async () => {
  const change = slowChange();
  const { result } = await renderHook(() => useLocaleSwitcher());
  let done: Promise<unknown> = Promise.resolve();
  await act(async () => {
    done = result.current.selectLocale("kmr");
  });
  await act(async () => {
    change.fail();
    await expect(done).rejects.toThrow("offline");
  });
  expect(result.current.pendingLocale).toBeNull();
});

it("keeps the language named until the app restarts for a change of direction", async () => {
  mockedChange.mockResolvedValueOnce({ requiresRestart: true });
  const { result } = await renderHook(() => useLocaleSwitcher());
  await act(async () => {
    await result.current.selectLocale("ckb");
  });
  expect(mockedRestart).toHaveBeenCalledTimes(1);
  expect(result.current.isRestarting).toBe(true);
  expect(result.current.pendingLocale).toBe("ckb");
});

it("clears it when the restart itself failed", async () => {
  mockedChange.mockResolvedValueOnce({ requiresRestart: true });
  mockedRestart.mockRejectedValueOnce(new Error("no reload"));
  const { result } = await renderHook(() => useLocaleSwitcher());
  await act(async () => {
    await result.current.selectLocale("ckb");
  });
  expect(result.current.isRestarting).toBe(false);
  expect(result.current.pendingLocale).toBeNull();
});
