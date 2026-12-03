/**
 * A2-7 (Android parity sweep 2026-12-03): a screen outside the tabs opened
 * straight from a link or a notification (Feedback, I'm safe, sign-in,
 * Join a home, the felt report, a 404, ...) has nothing beneath it. Its
 * on-screen back arrow goes Home; Android's Back button closed the app. Back
 * now does what the arrow does. Home itself and the onboarding keep
 * Android's usual Back (leave the app).
 *
 * The press is simulated the way Android delivers it: the latest listener
 * first; when no listener takes it, the navigator goes back one screen if it
 * can, else the app would close.
 */
import { act, renderRouter } from "expo-router/testing-library";
import { router, Stack } from "expo-router";
import { BackHandler, Text } from "react-native";

import { useHardwareBackGoesHome } from "../use-back-home";

type BackListener = Parameters<typeof BackHandler.addEventListener>[1];

function RootLayout() {
  useHardwareBackGoesHome();
  return <Stack screenOptions={{ headerShown: false }} />;
}

function screens() {
  return {
    _layout: RootLayout,
    index: () => <Text>home</Text>,
    feedback: () => <Text>feedback</Text>,
    "onboarding/index": () => <Text>welcome</Text>,
    "world/index": () => <Text>world</Text>,
  };
}

describe("useHardwareBackGoesHome", () => {
  let listeners: BackListener[];
  /** What Android's Back did: "handled" by a listener or the navigator, or "left the app". */
  async function pressBack(): Promise<"handled" | "left the app"> {
    let outcome: "handled" | "left the app" = "left the app";
    await act(async () => {
      const handled = [...listeners]
        .reverse()
        .some((listener) => listener({} as Parameters<BackListener>[0]) === true);
      if (handled) {
        outcome = "handled";
      } else if (router.canGoBack()) {
        router.back();
        outcome = "handled";
      }
    });
    return outcome;
  }

  beforeEach(() => {
    listeners = [];
    jest.spyOn(BackHandler, "addEventListener").mockImplementation((_event, listener) => {
      listeners.push(listener);
      return {
        remove: () => {
          listeners = listeners.filter((l) => l !== listener);
        },
      };
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it("[regression] a screen opened cold from a link goes Home instead of closing the app", async () => {
    const app = await renderRouter(screens() as never, { initialUrl: "/feedback" });
    expect(await pressBack()).toBe("handled");
    expect(app.getPathname()).toBe("/");
  });

  it("Home keeps Android's usual Back (the app closes)", async () => {
    await renderRouter(screens() as never, { initialUrl: "/" });
    expect(await pressBack()).toBe("left the app");
  });

  it("the onboarding keeps Android's usual Back", async () => {
    await renderRouter(screens() as never, { initialUrl: "/onboarding" });
    expect(await pressBack()).toBe("left the app");
  });

  it("a screen with something beneath it still steps back", async () => {
    const app = await renderRouter(screens() as never, { initialUrl: "/" });
    await act(async () => router.push("/world"));
    expect(await pressBack()).toBe("handled");
    expect(app.getPathname()).toBe("/");
  });
});
