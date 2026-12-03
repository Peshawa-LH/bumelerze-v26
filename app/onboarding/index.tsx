import { Redirect, useRouter } from "expo-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  OnboardingScreenShell,
  onboardingRouteForStep,
  usePrefsStore,
} from "@/features/onboarding";

/**
 * Screen 1 — mission (the v1 spec §4.11 step 1): "always know, in your
 * language". Sets the expectation that this is a Kurdistan-first,
 * science-backed app before anything else is asked of the user.
 */
export default function OnboardingMissionScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const setOnboardingStep = usePrefsStore((state) => state.setOnboardingStep);
  // Read once, when the screen first mounts (the preferences are loaded by
  // then: the root layout waits for them). This screen stays mounted under
  // the next ones; following the live step, it turned itself into a
  // redirect after Continue, and going back to it bounced forward again
  // (A2-8).
  const [resumeStep] = useState(() => usePrefsStore.getState().onboardingStep);

  // A forced reload mid-onboarding (the language screen's RTL-flip restart
  // is the only thing that triggers one) remounts the whole app back here,
  // the flow's first screen. If we already got further than this before the
  // reload, bounce straight to that step instead of making the user redo
  // screens they already completed (brief: "must ... RESUME
  // onboarding, not restart it").
  if (resumeStep !== "mission") {
    return <Redirect href={onboardingRouteForStep(resumeStep)} />;
  }

  function handleContinue() {
    setOnboardingStep("language");
    router.push("/onboarding/language");
  }

  return (
    <OnboardingScreenShell
      step="mission"
      showBack={false}
      title={t("onboarding.mission.title")}
      description={t("onboarding.mission.description")}
      primaryLabel={t("onboarding.continue")}
      onPrimaryPress={handleContinue}
    />
  );
}
