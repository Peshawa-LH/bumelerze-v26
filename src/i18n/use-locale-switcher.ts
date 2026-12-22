import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { I18nManager, Platform } from "react-native";

import { changeLocale, isRTLLocale, type SupportedLocale } from "./index";
import { restartApp } from "./restart-app";
import { discardRestartResume, prepareForRestart } from "./restart-resume";

export interface SelectLocaleResult {
  requiresRestart: boolean;
  /** True only when a restart was required and the reload itself failed to
   * fire (e.g. no Updates runtime available) — the caller should tell the
   * user to relaunch manually (mirrors restart-app.ts's own doc comment). */
  restartFailed: boolean;
}

export interface UseLocaleSwitcherOptions {
  /** Runs synchronously right before a required reload — lets a caller
   * persist state that must survive the JS remount (e.g. onboarding's
   * resume step, see src/features/onboarding/store.ts) before the app
   * tears down. Never called when no restart is needed. */
  onBeforeRestart?: () => void;
  /** The app path to come back to after the restart (the screen the switch
   * was made on), instead of the last link the app opened; Home when not
   * given (`restart-resume.ts`). */
  resumePath?: string;
}

export interface UseLocaleSwitcherResult {
  isRestarting: boolean;
  /** The language being switched to, from the tap until it is shown (its
   * file can take seconds to arrive on a slow phone, first-visitor walk
   * F-4) or, when the reading direction flips, until the app restarts.
   * Null when nothing is in progress. The pickers show a spinner on that
   * row and take no other tap meanwhile. */
  pendingLocale: SupportedLocale | null;
  selectLocale: (locale: SupportedLocale) => Promise<SelectLocaleResult>;
  currentLocale: SupportedLocale;
}

/**
 * Shared language-switch logic (Settings and onboarding's language screen
 * both need it — brief: "extract shared logic, don't duplicate"). Owns
 * the `changeLocale` → `restartApp` → `isRestarting` sequence in one place
 * so the RTL-restart caveat (the design language §5) is implemented once,
 * not twice.
 */
export function useLocaleSwitcher(
  options: UseLocaleSwitcherOptions = {},
): UseLocaleSwitcherResult {
  const { i18n } = useTranslation();
  const [isRestarting, setIsRestarting] = useState(false);
  const [pendingLocale, setPendingLocale] = useState<SupportedLocale | null>(null);
  const { onBeforeRestart, resumePath } = options;

  const selectLocale = useCallback(
    async (locale: SupportedLocale): Promise<SelectLocaleResult> => {
      // iOS/Android: picking the language already shown still goes through
      // when the layout runs the wrong way for it (a Sorani phone whose app
      // started left to right), so the pick itself repairs the direction.
      const directionIsWrong =
        Platform.OS !== "web" && isRTLLocale(locale) !== I18nManager.isRTL;
      if (
        isRestarting ||
        pendingLocale !== null ||
        (locale === i18n.language && !directionIsWrong)
      ) {
        return { requiresRestart: false, restartFailed: false };
      }

      setPendingLocale(locale);
      let requiresRestart: boolean;
      try {
        ({ requiresRestart } = await changeLocale(locale));
      } catch (error) {
        setPendingLocale(null);
        throw error;
      }
      if (!requiresRestart) {
        setPendingLocale(null);
        return { requiresRestart: false, restartFailed: false };
      }

      // The restart must not open the last link again, and comes back here
      // (on Android the launch link would otherwise win; A1-1).
      await prepareForRestart(resumePath ?? "/");
      onBeforeRestart?.();
      setIsRestarting(true);
      try {
        await restartApp();
        return { requiresRestart: true, restartFailed: false };
      } catch {
        // No restart: a later start opens what it is given.
        await discardRestartResume();
        setIsRestarting(false);
        setPendingLocale(null);
        return { requiresRestart: true, restartFailed: true };
      }
    },
    [i18n, isRestarting, pendingLocale, onBeforeRestart, resumePath],
  );

  return {
    isRestarting,
    pendingLocale,
    selectLocale,
    currentLocale: i18n.language as SupportedLocale,
  };
}
