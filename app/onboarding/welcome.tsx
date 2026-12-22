import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";

import { OnboardingScreenShell, usePrefsStore } from "@/features/onboarding";

/**
 * Screen 2 — mission (the v1 spec §4.11): "always know, in your language".
 * Sets the expectation that this is a Kurdistan-first, science-backed app.
 * Second since app 26.5.14 (first-visitor walk F-2): it is read in the
 * language just chosen.
 */
export default function OnboardingMissionScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const setOnboardingStep = usePrefsStore((state) => state.setOnboardingStep);

  function handleContinue() {
    setOnboardingStep("location");
    router.push("/onboarding/location");
  }

  return (
    <OnboardingScreenShell
      step="mission"
      title={t("onboarding.mission.title")}
      description={t("onboarding.mission.description")}
      primaryLabel={t("onboarding.continue")}
      onPrimaryPress={handleContinue}
    />
  );
}
