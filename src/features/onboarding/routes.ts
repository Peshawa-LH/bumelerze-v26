import type { Href } from "expo-router";

import type { OnboardingStepId } from "./store";

/** Route for each onboarding step — the single source of truth so the
 * resume-after-restart redirect (app/onboarding/index.tsx) and any future
 * caller never hand-write an onboarding path string. */
const ONBOARDING_ROUTES = {
  // The language comes first (app 26.5.14), so it is the flow's entry.
  language: "/onboarding",
  mission: "/onboarding/welcome",
  location: "/onboarding/location",
  notifications: "/onboarding/notifications",
  // Retired step; a saved step resumes at the end.
  homeBase: "/onboarding/done",
  done: "/onboarding/done",
} as const satisfies Record<OnboardingStepId, Href>;

export function onboardingRouteForStep(step: OnboardingStepId): Href {
  return ONBOARDING_ROUTES[step];
}
