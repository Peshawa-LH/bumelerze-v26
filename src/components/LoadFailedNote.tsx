import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

import { a11yState } from "@/lib/a11y-state";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";

/**
 * "Couldn't load. Check your connection." with a Retry button, for a part of
 * a page (a whole screen part has its own in `LazyScreenContent`). While the
 * retry runs, the button is off and says "Loading…".
 */
export function LoadFailedNote({
  onRetry,
  testID,
}: {
  onRetry: () => Promise<unknown>;
  testID: string;
}) {
  const { t } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const [retrying, setRetrying] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function handleRetry() {
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      if (mounted.current) {
        setRetrying(false);
      }
    }
  }

  return (
    <View style={[styles.note, { gap: spacing[2] }]} testID={testID}>
      <Text
        accessibilityLiveRegion="polite"
        style={{
          color: colors.text.secondary,
          fontSize: typography.bodyDefault.fontSize,
          fontFamily: nativeFontFamily(typography.bodyDefault),
          ...READING_START,
          lineHeight: typography.bodyDefault.lineHeight,
        }}
      >
        {t("nav.loadFailed")}
      </Text>
      <Pressable
        testID={`${testID}-retry`}
        accessibilityRole="button"
        {...a11yState({ disabled: retrying })}
        disabled={retrying}
        onPress={() => void handleRetry()}
        style={[
          styles.button,
          { borderColor: colors.border.default, paddingHorizontal: spacing[5] },
        ]}
      >
        <Text
          style={{
            color: retrying ? colors.text.tertiary : colors.text.primary,
            fontSize: typography.labelButton.fontSize,
            fontFamily: nativeFontFamily(typography.labelButton),
            ...READING_START,
            fontWeight: typography.labelButton.fontWeight,
          }}
        >
          {retrying ? t("nav.loading") : t("nav.retry")}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  note: { alignItems: "flex-start" },
  button: { minHeight: 44, justifyContent: "center", borderRadius: 999, borderWidth: 1 },
});
