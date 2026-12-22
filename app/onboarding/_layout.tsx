import { Stack } from "expo-router";

import { StackDirection } from "@/components/StackDirection";

/**
 * First-launch-only stack (the v1 spec §4.11), mounted outside the tab bar —
 * see app/_layout.tsx for the onboarding-vs-tabs switch. Every screen
 * renders its own chrome via OnboardingScreenShell, so the native header is
 * always hidden here.
 */
export default function OnboardingLayout() {
  return (
    <StackDirection>
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="welcome" />
        <Stack.Screen name="language" />
        <Stack.Screen name="location" />
        <Stack.Screen name="notifications" />
        <Stack.Screen name="done" />
      </Stack>
    </StackDirection>
  );
}
