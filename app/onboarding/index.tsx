import { Redirect, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

import {
  OnboardingScreenShell,
  onboardingRouteForStep,
  usePrefsStore,
} from "@/features/onboarding";
import { getPersistedLocale, SUPPORTED_LOCALES, type SupportedLocale } from "@/i18n";
import { useLocaleSwitcher } from "@/i18n/use-locale-switcher";
import { a11yState } from "@/lib/a11y-state";
import { READING_START, useTheme, nativeFontFamily } from "@/theme";

/**
 * Screen 1 — the language (the v1 spec §4.11, D12). First since app 26.5.14
 * (first-visitor walk F-2, owner 2026-12-22): every later screen, the welcome
 * text included, is read in the language chosen here. Nothing is marked
 * until a language is chosen (a language chosen earlier on this device is
 * shown as chosen), and Continue waits for that choice. While the language
 * loads, or the app restarts for a change of reading direction, the tapped
 * row shows a spinner and the other rows wait (F-4). Uses the same switch as
 * Settings (`useLocaleSwitcher`); the welcome step is saved before a restart,
 * so the reload lands there.
 */
export default function OnboardingLanguageScreen() {
  const { t, i18n } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const router = useRouter();
  const setOnboardingStep = usePrefsStore((state) => state.setOnboardingStep);
  // Read once, when the screen first mounts (the preferences are loaded by
  // then: the root layout waits for them). This screen stays mounted under
  // the next ones; following the live step, it turned itself into a
  // redirect after Continue, and going back to it bounced forward again
  // (A2-8).
  const [resumeStep] = useState(() => usePrefsStore.getState().onboardingStep);
  const [chosen, setChosen] = useState<SupportedLocale | null>(null);

  const { isRestarting, pendingLocale, selectLocale } = useLocaleSwitcher({
    onBeforeRestart: () => setOnboardingStep("mission"),
    // The onboarding's start forwards to the saved step (the welcome).
    resumePath: "/onboarding",
  });

  // A language chosen earlier on this device (coming back here, or replaying
  // the onboarding from Settings) is shown as chosen.
  useEffect(() => {
    let live = true;
    void getPersistedLocale().then((stored) => {
      if (live && stored !== null && stored === i18n.language) {
        setChosen((current) => current ?? stored);
      }
    });
    return () => {
      live = false;
    };
  }, [i18n]);

  // A forced reload mid-onboarding (the RTL-flip restart below is the only
  // thing that triggers one) remounts the whole app back here, the flow's
  // first screen. If we already got further than this before the reload,
  // bounce straight to that step instead of making the user redo screens
  // they already completed (brief: "must ... RESUME onboarding, not
  // restart it").
  if (resumeStep !== "language") {
    return <Redirect href={onboardingRouteForStep(resumeStep)} />;
  }

  const busy = isRestarting || pendingLocale !== null;

  async function handleSelectLocale(locale: SupportedLocale) {
    try {
      await selectLocale(locale);
    } catch {
      // The language could not be loaded (no connection): nothing is
      // marked, so the reader can simply tap it again.
      return;
    }
    // If a restart was required, the app has already reloaded by the time
    // this resolves (or the reload failed; the language is in use anyway).
    if (i18n.language === locale) {
      setChosen(locale);
    }
  }

  function handleContinue() {
    setOnboardingStep("mission");
    router.push("/onboarding/welcome");
  }

  return (
    <OnboardingScreenShell
      step="language"
      showBack={false}
      title={t("onboarding.language.title")}
      description={
        isRestarting
          ? t("settings.languageRestartNotice")
          : t("onboarding.language.description")
      }
      primaryLabel={t("onboarding.continue")}
      onPrimaryPress={handleContinue}
      primaryDisabled={chosen === null || busy}
    >
      <View style={{ gap: spacing[2] }}>
        {SUPPORTED_LOCALES.map((locale) => {
          const isActive = chosen === locale;
          const isPending = pendingLocale === locale;
          return (
            <Pressable
              key={locale}
              testID={`onboarding-language-${locale}`}
              accessibilityRole="button"
              {...a11yState({ selected: isActive, disabled: busy, busy: isPending })}
              disabled={busy}
              onPress={() => void handleSelectLocale(locale)}
              style={[
                styles.row,
                {
                  borderColor: colors.border.default,
                  backgroundColor: isActive ? colors.surface.raised : "transparent",
                },
              ]}
            >
              <Text
                style={{
                  ...READING_START,
                  flexShrink: 1,
                  color: colors.text.primary,
                  fontSize: typography.bodyDefault.fontSize,
                  fontFamily: nativeFontFamily(
                    typography.bodyDefault,
                    isActive ? "700" : "400",
                  ),
                  fontWeight: isActive ? "700" : "400",
                }}
              >
                {t(`settings.languages.${locale}`)}
              </Text>
              {isPending ? (
                <ActivityIndicator
                  size="small"
                  color={colors.text.secondary}
                  testID={`onboarding-language-${locale}-busy`}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                />
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </OnboardingScreenShell>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 12,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 12,
    paddingStart: 16,
    paddingEnd: 16,
  },
});
