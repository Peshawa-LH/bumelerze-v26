import { readdirSync, statSync } from "fs";
import { join, relative } from "path";
import { Text } from "react-native";
import { act, renderRouter, screen } from "expo-router/testing-library";
import { Stack } from "expo-router";
import { create } from "zustand";

import TabsLayout from "../../../../app/(tabs)/_layout";
import TabStackLayout, {
  unstable_settings,
} from "../../../../app/(tabs)/(home,map,sensor,profile,settings)/_layout";
import {
  noteIncomingLink,
  useArrivedLinkStore,
  usePendingLink,
  usePendingLinkStore,
} from "../pending-link";

/**
 * A link that opened the app before onboarding was done, opened for real once
 * onboarding completes: the real route tree, the real tab layouts and the
 * root stack's two onboarding gates (app/_layout.tsx), with Expo Router's own
 * navigation. pending-link.test mocks the router, so it could not see that
 * the push landed on Home (`/?id=<id>` for an event, `/` for the Map tab):
 * the tabs did not exist yet when the link was pushed (found 2026-12-01).
 */
const APP_DIR = join(__dirname, "../../../../app");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === "__tests__") return [];
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const FILES = walk(APP_DIR).map((file) => relative(APP_DIR, file));
const NESTED = FILES.filter((file) => /^[^/]+\/_layout\.tsx$/.test(file)).map(
  (file) => file.split("/")[0] ?? "",
);

const useOnboarding = create<{ done: boolean }>(() => ({ done: false }));

function RootLayout() {
  const done = useOnboarding((state) => state.done);
  usePendingLink({ ready: true, onboardingCompleted: done });
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={done}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="tour" />
      </Stack.Protected>
      <Stack.Protected guard={!done}>
        <Stack.Screen name="onboarding" />
      </Stack.Protected>
    </Stack>
  );
}

function buildContext() {
  const context: Record<string, unknown> = {};
  for (const file of FILES) {
    if (!/\.tsx$/.test(file) || file.endsWith(".web.tsx")) continue;
    const key = file.replace(/\.tsx$/, "");
    if (key.endsWith("_layout")) continue;
    // Only the tabs, the tour and the onboarding: the other root screens are
    // declared in the real gate (root-stack-gate.test) and not needed here.
    if (!key.startsWith("(tabs)/") && !key.startsWith("onboarding/") && key !== "tour") continue;
    context[key] = () => <Text testID="screen">{`/${key}`}</Text>;
  }
  context["_layout"] = RootLayout;
  context["(tabs)/_layout"] = TabsLayout;
  context["(tabs)/(home,map,sensor,profile,settings)/_layout"] = {
    default: TabStackLayout,
    unstable_settings,
  };
  for (const folder of NESTED) {
    if (folder === "onboarding") {
      context[`${folder}/_layout`] = () => <Stack screenOptions={{ headerShown: false }} />;
    }
  }
  return context;
}

jest.setTimeout(60_000);

const shownScreen = () => screen.getByTestId("screen").props.children as string;

beforeEach(() => {
  useOnboarding.setState({ done: false });
  useArrivedLinkStore.setState({ arrived: null });
  usePendingLinkStore.setState({ pending: null, savedAt: null, hasHydrated: true });
});

describe("a shared link opened before onboarding, after onboarding completes", () => {
  it.each([
    ["/event/bml20170001", "/event/bml20170001", "/(tabs)/(home,map,sensor,profile,settings)/event/[id]"],
    ["/map", "/map", "/(tabs)/(map)/map"],
    ["/u/sara", "/u/sara", "/(tabs)/(home,map,sensor,profile,settings)/u/[username]/index"],
  ])("%s opens that screen, not Home", async (link, pathname, screenKey) => {
    const app = await renderRouter(buildContext() as never, { initialUrl: "/onboarding" });
    await act(async () => {
      noteIncomingLink(link);
    });
    expect(app.getPathname()).toBe("/onboarding");
    expect(usePendingLinkStore.getState().pending).toBe(link);

    await act(async () => {
      useOnboarding.setState({ done: true });
    });
    // renderRouter runs on Jest's fake timers: let any deferred step run.
    await act(async () => {
      jest.advanceTimersByTime(100);
    });

    expect(app.getPathname()).toBe(pathname);
    expect(shownScreen()).toBe(screenKey);
    expect(usePendingLinkStore.getState().pending).toBeNull();
  });

  it("without a link, finishing onboarding lands on Home", async () => {
    const app = await renderRouter(buildContext() as never, { initialUrl: "/onboarding" });
    await act(async () => {
      useOnboarding.setState({ done: true });
    });
    expect(app.getPathname()).toBe("/");
    expect(shownScreen()).toBe("/(tabs)/(home)/index");
  });
});
