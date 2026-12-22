import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import type { ReactElement } from "react";
import { BackHandler } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { useTourLaunchStore } from "@/features/tour";

import { usePrefsStore } from "../store";

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();

// Only `expo-router`'s navigation surface is mocked — OnboardingScreenShell
// and every onboarding screen run for real, so this exercises the actual
// resume/redirect and forward-navigation logic (same "mock only the
// network/nav edge" spirit as home-screen.test.tsx).
let mockCanGoBack = true;
jest.mock("expo-router", () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: mockBack,
    canGoBack: () => mockCanGoBack,
  }),
  // Android's Back button (useHardwareBack) listens while the screen is shown.
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require inside a jest.mock factory
    const { useEffect } = require("react");
    useEffect(() => effect(), [effect]);
  },
  Redirect: ({ href }: { href: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require required inside a jest.mock factory
    const { Text } = require("react-native");
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- see above
    const React = require("react");
    return React.createElement(Text, null, `redirect:${href}`);
  },
}));

const mockRequestPermission = jest.fn();
jest.mock("expo-location", () => ({
  requestForegroundPermissionsAsync: () => mockRequestPermission(),
}));

const mockRefreshReferencePlace = jest.fn();
jest.mock("@/features/location", () => ({
  refreshReferencePlace: () => mockRefreshReferencePlace(),
}));

// Imported after the mock above so the mocked module graph is in place.
/* eslint-disable import/first -- see comment above */
import OnboardingLanguageScreen from "../../../../app/onboarding/index";
import OnboardingMissionScreen from "../../../../app/onboarding/welcome";
import OnboardingDoneScreen from "../../../../app/onboarding/done";
import OnboardingLocationScreen from "../../../../app/onboarding/location";
import OnboardingNotificationsScreen from "../../../../app/onboarding/notifications";
/* eslint-enable import/first */

const testSafeAreaMetrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

function renderWithProviders(ui: ReactElement) {
  return render(
    <SafeAreaProvider initialMetrics={testSafeAreaMetrics}>{ui}</SafeAreaProvider>,
  );
}

describe("onboarding navigation flow", () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockReplace.mockClear();
    mockBack.mockClear();
    // Reset the (real, shared) prefs store to a known first-launch state
    // before each test, bypassing the async AsyncStorage hydration path —
    // that path has its own dedicated coverage in store.test.ts.
    usePrefsStore.setState({
      onboardingCompleted: false,
      onboardingStep: "language",
      referencePlace: null,
      referenceCheckedAt: null,
      hasHydrated: true,
    });
  });

  afterEach(async () => {
    await cleanup();
  });

  it("the language comes first: Continue waits for a choice, then opens the welcome", async () => {
    await renderWithProviders(<OnboardingLanguageScreen />);

    expect(screen.getByText("Choose your language")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    expect(mockPush).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.press(screen.getByText("English"));
    });
    fireEvent.press(screen.getByRole("button", { name: "Continue" }));

    expect(usePrefsStore.getState().onboardingStep).toBe("mission");
    expect(mockPush).toHaveBeenCalledWith("/onboarding/welcome");
  });

  it("welcome screen: pressing Continue advances the step and pushes the location screen", async () => {
    usePrefsStore.setState({ onboardingStep: "mission" });
    await renderWithProviders(<OnboardingMissionScreen />);

    expect(screen.getByText("Welcome to Bumelerze")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Continue" }));

    expect(usePrefsStore.getState().onboardingStep).toBe("location");
    expect(mockPush).toHaveBeenCalledWith("/onboarding/location");
  });

  it("language screen: resumes past itself when a prior session already advanced (RTL-restart survival)", async () => {
    usePrefsStore.setState({ onboardingStep: "location" });

    await renderWithProviders(<OnboardingLanguageScreen />);

    expect(screen.getByText("redirect:/onboarding/location")).toBeTruthy();
    expect(screen.queryByText("Choose your language")).toBeNull();
  });

  it("a restart after choosing a right-to-left language lands on the welcome", async () => {
    usePrefsStore.setState({ onboardingStep: "mission" });

    await renderWithProviders(<OnboardingLanguageScreen />);

    expect(screen.getByText("redirect:/onboarding/welcome")).toBeTruthy();
  });

  it("done screen: pressing the CTA completes onboarding in the shared store", async () => {
    usePrefsStore.setState({ onboardingStep: "done" });

    await renderWithProviders(<OnboardingDoneScreen />);

    expect(usePrefsStore.getState().onboardingCompleted).toBe(false);

    fireEvent.press(screen.getByRole("button", { name: "Get started" }));

    expect(usePrefsStore.getState().onboardingCompleted).toBe(true);
    expect(usePrefsStore.getState().onboardingStep).toBe("done");
  });

  it("done screen: Take a quick tour completes onboarding first, then leaves the tour to the layout", async () => {
    usePrefsStore.setState({ onboardingStep: "done" });
    useTourLaunchStore.setState({ pending: false });

    await renderWithProviders(<OnboardingDoneScreen />);
    // Offered above the primary button, which stays "Get started".
    expect(screen.getByRole("button", { name: "Get started" })).toBeTruthy();

    fireEvent.press(screen.getByRole("button", { name: "Take a quick tour" }));

    // Onboarding is complete (the layout now registers the main stack) ...
    expect(usePrefsStore.getState().onboardingCompleted).toBe(true);
    // ... and nothing was pushed from the done screen itself: the route is not
    // registered until the layout re-renders. The layout's launcher then opens
    // the tour from the note below (see launch.test.tsx).
    expect(mockPush).not.toHaveBeenCalled();
    expect(useTourLaunchStore.getState().pending).toBe(true);
  });

  it("done screen: Get started does not open the tour", async () => {
    usePrefsStore.setState({ onboardingStep: "done" });
    useTourLaunchStore.setState({ pending: false });

    await renderWithProviders(<OnboardingDoneScreen />);
    fireEvent.press(screen.getByRole("button", { name: "Get started" }));

    expect(usePrefsStore.getState().onboardingCompleted).toBe(true);
    expect(useTourLaunchStore.getState().pending).toBe(false);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("a step saved by an older version at the retired HomeBase screen resumes at the end", async () => {
    usePrefsStore.setState({ onboardingStep: "homeBase" });

    // The flow's entry (since 26.5.14 the language screen) does the resume.
    await renderWithProviders(<OnboardingLanguageScreen />);

    expect(screen.getByText("redirect:/onboarding/done")).toBeTruthy();
  });

  it("notifications screen goes straight to the end: no town picker", async () => {
    await renderWithProviders(<OnboardingNotificationsScreen />);

    fireEvent.press(screen.getByRole("button", { name: "Continue" }));

    expect(usePrefsStore.getState().onboardingStep).toBe("done");
    expect(mockPush).toHaveBeenCalledWith("/onboarding/done");
  });

  it("location screen: allowing location fills the background reference place", async () => {
    mockRefreshReferencePlace.mockClear();
    mockRequestPermission.mockResolvedValue({ granted: true });
    await renderWithProviders(<OnboardingLocationScreen />);

    fireEvent.press(screen.getByRole("button", { name: i18nAllow() }));

    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/onboarding/notifications"),
    );
    expect(mockRefreshReferencePlace).toHaveBeenCalledTimes(1);
  });

  it("location screen: declining location never tries to read a fix", async () => {
    mockRefreshReferencePlace.mockClear();
    mockRequestPermission.mockResolvedValue({ granted: false });
    await renderWithProviders(<OnboardingLocationScreen />);

    fireEvent.press(screen.getByRole("button", { name: i18nAllow() }));

    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/onboarding/notifications"),
    );
    expect(mockRefreshReferencePlace).not.toHaveBeenCalled();
  });

  it("location screen: 'Not now' silently sets the reference place to Hawler", async () => {
    await renderWithProviders(<OnboardingLocationScreen />);

    fireEvent.press(
      screen.getByRole("button", { name: i18nText("onboarding.location.notNow") }),
    );

    expect(usePrefsStore.getState().referencePlace?.placeId).toBe("erbil");
  });

  it("location screen: never replaces a reference place that is already set", async () => {
    usePrefsStore.setState({
      referencePlace: { placeId: "duhok", lat: 36.87, lon: 42.99 },
    });
    await renderWithProviders(<OnboardingLocationScreen />);
    fireEvent.press(
      screen.getByRole("button", { name: i18nText("onboarding.location.notNow") }),
    );
    expect(usePrefsStore.getState().referencePlace?.placeId).toBe("duhok");
  });

  it("done screen: says nothing about a place, whatever the reference is", async () => {
    usePrefsStore.setState({
      onboardingStep: "done",
      referencePlace: { placeId: "erbil", lat: 36.19, lon: 44.01 },
    });

    await renderWithProviders(<OnboardingDoneScreen />);

    expect(screen.queryByTestId("onboarding-done-home-base")).toBeNull();
    expect(screen.queryByText(/HomeBase/)).toBeNull();
    expect(screen.queryByText(/Hawler/)).toBeNull();
  });

  it("location screen: the explanation no longer mentions a HomeBase", async () => {
    await renderWithProviders(<OnboardingLocationScreen />);

    expect(screen.queryByText(/HomeBase/)).toBeNull();
    expect(screen.getByText(/Sharing your location/)).toBeTruthy();
  });
});

function i18nText(key: string): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- the app's i18n instance, loaded lazily like the mocks above
  return (require("@/i18n").default as { t: (key: string) => string }).t(key);
}

function i18nAllow(): string {
  return i18nText("onboarding.location.allow");
}

/**
 * A2-8 (Android parity sweep 2026-12-03): the flow's first screen stays
 * mounted under the next one. Continue saves the next step as the one to
 * resume at, and the first screen then turned itself into a redirect, so the
 * next screen's back arrow (and Android's Back) bounced straight forward
 * again. On the web as well. Since 26.5.14 the first screen is the language
 * and the second the welcome.
 */
describe("onboarding: going back", () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockReplace.mockClear();
    mockBack.mockClear();
    mockCanGoBack = true;
    usePrefsStore.setState({
      onboardingCompleted: false,
      onboardingStep: "language",
      referencePlace: null,
      referenceCheckedAt: null,
      hasHydrated: true,
    });
  });

  afterEach(async () => {
    await cleanup();
  });

  it("[regression] the language screen shows itself again when you come back to it", async () => {
    await renderWithProviders(<OnboardingLanguageScreen />);
    await act(async () => {
      fireEvent.press(screen.getByText("English"));
    });
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    expect(usePrefsStore.getState().onboardingStep).toBe("mission");

    expect(await screen.findByText("Choose your language")).toBeTruthy();
    expect(screen.queryByText(/^redirect:/)).toBeNull();
  });

  it("[regression] the back arrow on a resumed screen (no history) goes to the step before it", async () => {
    usePrefsStore.setState({ onboardingStep: "mission" });
    mockCanGoBack = false;
    await renderWithProviders(<OnboardingMissionScreen />);

    fireEvent.press(screen.getByRole("button", { name: "Back" }));

    expect(usePrefsStore.getState().onboardingStep).toBe("language");
    expect(mockReplace).toHaveBeenCalledWith("/onboarding");
  });

  describe("Android's Back button", () => {
    type BackListener = Parameters<typeof BackHandler.addEventListener>[1];
    let listeners: BackListener[];
    const press = () =>
      [...listeners]
        .reverse()
        .some((listener) => listener({} as Parameters<BackListener>[0]) === true);

    beforeEach(() => {
      listeners = [];
      jest
        .spyOn(BackHandler, "addEventListener")
        .mockImplementation((_event, listener) => {
          listeners.push(listener);
          return {
            remove: () => {
              listeners = listeners.filter((l) => l !== listener);
            },
          };
        });
    });
    afterEach(() => jest.restoreAllMocks());

    it("[regression] on a resumed screen (no history) does what the back arrow does", async () => {
      usePrefsStore.setState({ onboardingStep: "mission" });
      mockCanGoBack = false;
      await renderWithProviders(<OnboardingMissionScreen />);

      expect(press()).toBe(true);
      expect(usePrefsStore.getState().onboardingStep).toBe("language");
      expect(mockReplace).toHaveBeenCalledWith("/onboarding");
    });

    it("with a screen beneath, leaves the step back to the navigator", async () => {
      usePrefsStore.setState({ onboardingStep: "mission" });
      await renderWithProviders(<OnboardingMissionScreen />);
      expect(press()).toBe(false);
    });
  });
});
