import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { a11yState } from "@/lib/a11y-state";
import { useHardwareBack } from "@/lib/use-hardware-back";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";
import { onboardingRouteForStep } from "../routes";
import { ONBOARDING_STEPS, usePrefsStore, type OnboardingStepId } from "../store";
import { ProgressDots } from "./ProgressDots";

interface OnboardingScreenShellProps {
  step: OnboardingStepId;
  title: string;
  description?: string;
  /** Screen-specific content (permission button, town list, ...) rendered
   * below the title/description, inside the scrollable region. */
  children?: ReactNode;
  primaryLabel: string;
  onPrimaryPress: () => void;
  primaryDisabled?: boolean;
  secondaryLabel?: string;
  onSecondaryPress?: () => void;
  /** The first step (the language) has nothing to go back to. */
  showBack?: boolean;
}

/**
 * Shared layout for every onboarding screen (the v1 spec §4.11: "one idea
 * per screen", brief: "progress dots, back navigation"). One shell so
 * every screen gets the same header/footer chrome and RTL/safe-area
 * handling for free, matching how EventListScreen is shared across
 * Home/World/Significant.
 */
export function OnboardingScreenShell({
  step,
  title,
  description,
  children,
  primaryLabel,
  onPrimaryPress,
  primaryDisabled = false,
  secondaryLabel,
  onSecondaryPress,
  showBack = true,
}: OnboardingScreenShellProps) {
  const { t } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const stepIndex = ONBOARDING_STEPS.indexOf(step);

  const setOnboardingStep = usePrefsStore((state) => state.setOnboardingStep);

  function handleBack() {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    // A resumed-after-restart screen (see app/onboarding/index.tsx) arrives
    // via `router.replace`, so it has no back history. Go to the step before
    // it, saved first: the first screen forwards to the saved step, so
    // replacing to it alone bounced straight back here (A2-8).
    const previous = ONBOARDING_STEPS[Math.max(stepIndex - 1, 0)] ?? "language";
    setOnboardingStep(previous);
    router.replace(onboardingRouteForStep(previous));
  }

  // Android's Back does what the back arrow does on a screen with nothing
  // beneath it; with a screen beneath, the navigator steps back as usual.
  useHardwareBack(() => {
    if (!showBack || router.canGoBack()) {
      return false;
    }
    handleBack();
    return true;
  });

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.surface.base,
          paddingTop: insets.top + spacing[4],
          paddingBottom: insets.bottom + spacing[5],
          paddingStart: spacing[5],
          paddingEnd: spacing[5],
        },
      ]}
    >
      <View style={styles.topRow}>
        <View style={styles.backSlot}>
          {showBack ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("onboarding.back")}
              onPress={handleBack}
              // 44 pt box (review A-9: "Back" measured 40 x 18).
              style={styles.backButton}
            >
              <Text
                style={{
                  color: colors.text.link,
                  fontSize: typography.labelButton.fontSize,
                  fontFamily: nativeFontFamily(typography.labelButton),
                  ...READING_START,
                  fontWeight: typography.labelButton.fontWeight,
                }}
              >
                {t("onboarding.back")}
              </Text>
            </Pressable>
          ) : null}
        </View>
        <ProgressDots totalSteps={ONBOARDING_STEPS.length} currentIndex={stepIndex} />
        <View style={styles.backSlot} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{ gap: spacing[3], paddingVertical: spacing[4] }}
        showsVerticalScrollIndicator={false}
      >
        <Text
          accessibilityRole="header"
          style={{
            color: colors.text.primary,
            fontSize: typography.h1.fontSize,
            fontFamily: nativeFontFamily(typography.h1),
            ...READING_START,
            lineHeight: typography.h1.lineHeight,
            fontWeight: typography.h1.fontWeight,
          }}
        >
          {title}
        </Text>
        {description ? (
          <Text
            style={{
              color: colors.text.secondary,
              fontSize: typography.bodyDefault.fontSize,
              fontFamily: nativeFontFamily(typography.bodyDefault),
              ...READING_START,
              lineHeight: typography.bodyDefault.lineHeight,
            }}
          >
            {description}
          </Text>
        ) : null}
        {children}
      </ScrollView>

      <View style={{ gap: spacing[3] }}>
        {secondaryLabel && onSecondaryPress ? (
          <Pressable
            accessibilityRole="button"
            onPress={onSecondaryPress}
            style={styles.secondaryButton}
          >
            <Text
              style={{
                color: colors.text.link,
                fontSize: typography.labelButton.fontSize,
                fontFamily: nativeFontFamily(typography.labelButton),
                ...READING_START,
                fontWeight: typography.labelButton.fontWeight,
              }}
            >
              {secondaryLabel}
            </Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          {...a11yState({ disabled: primaryDisabled })}
          disabled={primaryDisabled}
          onPress={onPrimaryPress}
          style={[
            styles.primaryButton,
            {
              backgroundColor: colors.brand.primary,
              opacity: primaryDisabled ? 0.5 : 1,
              paddingVertical: spacing[3],
            },
          ]}
        >
          <Text
            style={{
              color: colors.brand.onPrimary,
              fontSize: typography.labelButton.fontSize,
              fontFamily: nativeFontFamily(typography.labelButton),
              ...READING_START,
              fontWeight: typography.labelButton.fontWeight,
            }}
          >
            {primaryLabel}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  backSlot: {
    minWidth: 44,
  },
  backButton: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: "center",
  },
  scroll: {
    flex: 1,
  },
  secondaryButton: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
  },
  // minHeight: 48 (Phase 5 accessibility audit) — paddingVertical
  // alone (spacing[3] = 12) measured right at the 44pt floor for this
  // button's labelButton text, not a comfortable 48dp; every onboarding
  // screen's primary CTA goes through this one style, so this single fix
  // covers the whole flow.
  primaryButton: {
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
  },
});
