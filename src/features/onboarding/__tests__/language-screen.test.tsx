import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { changeLocale, getPersistedLocale, type ChangeLocaleResult } from "@/i18n";

import { usePrefsStore } from "../store";

/**
 * The first onboarding screen, the language (app 26.5.14, first-visitor walk
 * F-2 and F-4): nothing marked until a choice, Continue waits for it, and
 * while the chosen language loads its row shows a spinner and the other rows
 * wait.
 */

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useFocusEffect: () => undefined,
  Redirect: () => null,
}));
jest.mock("@/i18n", () => ({
  ...jest.requireActual("@/i18n"),
  changeLocale: jest.fn(),
  getPersistedLocale: jest.fn(async () => null),
}));

const mockedChange = changeLocale as jest.MockedFunction<typeof changeLocale>;
const mockedStored = getPersistedLocale as jest.MockedFunction<typeof getPersistedLocale>;

// eslint-disable-next-line import/first -- after the mocks above
import OnboardingLanguageScreen from "../../../../app/onboarding/index";

function renderScreen(ui: ReactElement) {
  return render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 360, height: 640 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      {ui}
    </SafeAreaProvider>,
  );
}

beforeEach(() => {
  mockPush.mockClear();
  mockedChange.mockReset();
  mockedStored.mockResolvedValue(null);
  usePrefsStore.setState({ onboardingCompleted: false, onboardingStep: "language", hasHydrated: true });
});

afterEach(async () => {
  await cleanup();
});

it("marks nothing for a first visitor, and Continue waits for a choice", async () => {
  await act(async () => {
    renderScreen(<OnboardingLanguageScreen />);
  });
  for (const id of ["en", "ckb", "kmr", "ar"]) {
    expect(screen.getByTestId(`onboarding-language-${id}`).props.accessibilityState).toMatchObject({
      selected: false,
    });
  }
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
});

it("shows a spinner on the language that loads; the other rows and Continue wait", async () => {
  let finish: (result: ChangeLocaleResult) => void = () => undefined;
  mockedChange.mockImplementationOnce(
    () =>
      new Promise<ChangeLocaleResult>((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => {
    renderScreen(<OnboardingLanguageScreen />);
  });

  await act(async () => {
    fireEvent.press(screen.getByTestId("onboarding-language-kmr"));
  });
  expect(screen.getByTestId("onboarding-language-kmr-busy", { includeHiddenElements: true })).toBeTruthy();
  expect(screen.getByTestId("onboarding-language-kmr").props.accessibilityState).toMatchObject({
    busy: true,
  });
  expect(screen.getByTestId("onboarding-language-ar").props.accessibilityState).toMatchObject({
    disabled: true,
  });
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();

  await act(async () => {
    finish({ requiresRestart: false });
  });
  expect(screen.queryByTestId("onboarding-language-kmr-busy", { includeHiddenElements: true })).toBeNull();
});

it("shows a language chosen earlier on this device as chosen", async () => {
  mockedStored.mockResolvedValue("en");
  await act(async () => {
    renderScreen(<OnboardingLanguageScreen />);
  });
  expect(screen.getByTestId("onboarding-language-en").props.accessibilityState).toMatchObject({
    selected: true,
  });
  expect(screen.getByRole("button", { name: "Continue" })).not.toBeDisabled();
});

it("marks nothing when the language could not be loaded (the reader can tap again)", async () => {
  mockedChange.mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    renderScreen(<OnboardingLanguageScreen />);
  });
  await act(async () => {
    fireEvent.press(screen.getByTestId("onboarding-language-kmr"));
  });
  expect(screen.getByTestId("onboarding-language-kmr").props.accessibilityState).toMatchObject({
    selected: false,
    disabled: false,
  });
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
});
