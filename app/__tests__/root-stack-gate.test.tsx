import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";
import { Text } from "react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { Stack } from "expo-router";

import TabsLayout from "../(tabs)/_layout";
import TabStackLayout, {
  unstable_settings,
} from "../(tabs)/(home,map,sensor,profile,settings)/_layout";

/**
 * The root stack's onboarding gate (app/_layout.tsx). Until onboarding is
 * done only the onboarding screens may open; afterwards only the rest. A
 * screen declared in neither `Stack.Protected` gate is open to everyone, and
 * before onboarding the first open screen is where a new visitor lands: the
 * undeclared admin "Home screen" page (26.5.0) greeted every new visitor to
 * app.bumelerze.com with "Not allowed." (found 2026-12-01). The jest helpers
 * of the other navigation tests use a plain root stack, so they could not see it.
 */
const APP_DIR = join(__dirname, "..");
const LAYOUT_SOURCE = readFileSync(join(APP_DIR, "_layout.tsx"), "utf8");

function gateBlock(guard: string): string {
  const open = `<Stack.Protected guard={${guard}}>`;
  const start = LAYOUT_SOURCE.indexOf(open);
  if (start < 0) throw new Error(`no gate ${open} in app/_layout.tsx`);
  const end = LAYOUT_SOURCE.indexOf("</Stack.Protected>", start);
  return LAYOUT_SOURCE.slice(start + open.length, end);
}

function declaredNames(block: string): string[] {
  return [...block.matchAll(/<Stack\.Screen\s+name="([^"]+)"/g)].map((match) => match[1] ?? "");
}

const MAIN_GATE = declaredNames(gateBlock("onboardingCompleted"));
const ONBOARDING_GATE = declaredNames(gateBlock("!onboardingCompleted"));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === "__tests__") return [];
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const FILES = walk(APP_DIR).map((file) => relative(APP_DIR, file));

/** Folders with their own layout are one screen of the root stack. */
const NESTED = FILES.filter((file) => /^[^/]+\/_layout\.tsx$/.test(file)).map(
  (file) => file.split("/")[0] ?? "",
);

/** Every screen of the root stack, the way Expo Router names it. */
function rootScreens(): string[] {
  const names = new Set<string>();
  for (const file of FILES) {
    if (!/\.tsx$/.test(file) || file === "_layout.tsx") continue;
    const top = file.split("/")[0] ?? "";
    if (top.startsWith("+")) continue; // +html, +native-intent, +not-found
    if (NESTED.includes(top)) {
      names.add(top);
      continue;
    }
    names.add(file.replace(/\.(web\.)?tsx$/, ""));
  }
  return [...names].sort();
}

describe("root stack onboarding gate", () => {
  it("declares every screen of the root stack in one of the two gates", () => {
    const declared = new Set([...MAIN_GATE, ...ONBOARDING_GATE]);
    expect(rootScreens().filter((name) => !declared.has(name))).toEqual([]);
  });

  it("declares no screen twice and none that has no file", () => {
    const all = [...MAIN_GATE, ...ONBOARDING_GATE];
    expect(all.filter((name, index) => all.indexOf(name) !== index)).toEqual([]);
    const screens = new Set(rootScreens());
    expect(all.filter((name) => !screens.has(name))).toEqual([]);
  });

  it("lets only the onboarding open before onboarding is done", () => {
    expect(ONBOARDING_GATE).toEqual(["onboarding"]);
    expect(MAIN_GATE).toContain("(tabs)");
    expect(MAIN_GATE).toContain("admin/home");
  });
});

/** The real route tree, every screen stubbed with its own path; the root
 * stack declares the screens exactly as app/_layout.tsx does. */
function buildContext(onboardingCompleted: boolean) {
  const context: Record<string, unknown> = {};
  for (const file of FILES) {
    if (!/\.tsx$/.test(file) || file.endsWith(".web.tsx")) continue;
    const key = file.replace(/\.tsx$/, "");
    if (key.endsWith("_layout")) continue;
    context[key] = () => <Text testID="screen">{`/${key}`}</Text>;
  }
  context["_layout"] = () => (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={onboardingCompleted}>
        {MAIN_GATE.map((name) => (
          <Stack.Screen key={name} name={name} />
        ))}
      </Stack.Protected>
      <Stack.Protected guard={!onboardingCompleted}>
        {ONBOARDING_GATE.map((name) => (
          <Stack.Screen key={name} name={name} />
        ))}
      </Stack.Protected>
    </Stack>
  );
  context["(tabs)/_layout"] = TabsLayout;
  context["(tabs)/(home,map,sensor,profile,settings)/_layout"] = {
    default: TabStackLayout,
    unstable_settings,
  };
  for (const folder of NESTED) {
    context[`${folder}/_layout`] = () => <Stack screenOptions={{ headerShown: false }} />;
  }
  return context;
}

const shownScreen = () => screen.getByTestId("screen").props.children as string;

describe("where the app opens", () => {
  it.each(["/", "/e/bml20170001", "/admin/home", "/admin"])(
    "a new visitor opening %s sees the onboarding",
    async (url) => {
      const app = await renderRouter(buildContext(false) as never, { initialUrl: url });
      expect(app.getPathname()).toBe("/onboarding");
      expect(shownScreen()).toBe("/onboarding/index");
    },
  );

  it("someone who finished onboarding opens Home", async () => {
    const app = await renderRouter(buildContext(true) as never, { initialUrl: "/" });
    expect(app.getPathname()).toBe("/");
    expect(shownScreen()).toBe("/(tabs)/(home)/index");
  });
});
