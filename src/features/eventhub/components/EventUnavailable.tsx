import { Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

import { nativeFontFamily, READING_START, useTheme } from "@/theme";

/** A link to an earthquake that could not be loaded: says so, with Retry. */
export function EventUnavailable({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  return (
    <View
      testID="event-unavailable"
      accessibilityLiveRegion="polite"
      style={{ gap: spacing[4], alignItems: "flex-start" }}
    >
      <Text
        style={{
          color: colors.text.primary,
          fontSize: typography.bodyDefault.fontSize,
          fontFamily: nativeFontFamily(typography.bodyDefault),
          ...READING_START,
          lineHeight: typography.bodyDefault.lineHeight,
        }}
      >
        {t("eventHub.loadError")}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={onRetry}
        style={{
          minHeight: 44,
          justifyContent: "center",
          borderRadius: 8,
          backgroundColor: colors.brand.primary,
          paddingHorizontal: spacing[5],
        }}
      >
        <Text
          style={{
            color: colors.brand.onPrimary,
            fontSize: typography.labelButton.fontSize,
            fontFamily: nativeFontFamily(typography.labelButton),
            fontWeight: typography.labelButton.fontWeight,
            ...READING_START,
          }}
        >
          {t("events.retry")}
        </Text>
      </Pressable>
    </View>
  );
}
