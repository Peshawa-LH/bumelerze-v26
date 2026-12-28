import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

import { nativeFontFamily, READING_START, useTheme } from "@/theme";

import type { MapBackgroundStatus } from "../use-map-background";

interface MapBackgroundNoteProps {
  status: MapBackgroundStatus;
  onRetry: () => void;
  /** The earthquake list behind the pins: without any answer the map would be
   * empty without a word (review MP-9). */
  events?: { isHardError: boolean; refetch: () => unknown };
  /** Distance from the top of the map area, below its controls. */
  topPx: number;
}

/** One small line over the map while its background is loading or missing.
 * The pins stay visible and usable the whole time. */
export function MapBackgroundNote({
  status,
  onRetry,
  topPx,
  events,
}: MapBackgroundNoteProps) {
  const { t } = useTranslation();
  const { colors, spacing, typography } = useTheme();
  // The missing earthquakes count more than a missing background.
  const eventsFailed = events?.isHardError === true;
  if (status === "ready" && !eventsFailed) return null;
  const failed = eventsFailed || status === "failed";
  return (
    <View
      pointerEvents="box-none"
      style={[styles.row, { top: topPx, paddingHorizontal: spacing[3] }]}
    >
      <View
        accessibilityLiveRegion="polite"
        pointerEvents={failed ? "auto" : "none"}
        style={[
          styles.note,
          {
            backgroundColor: colors.surface.raised,
            borderColor: colors.border.default,
            paddingHorizontal: spacing[3],
            paddingVertical: failed ? 0 : spacing[2],
            gap: spacing[2],
          },
        ]}
      >
        {failed ? null : <ActivityIndicator size="small" color={colors.brand.primary} />}
        <Text
          style={{
            flexShrink: 1,
            color: failed ? colors.text.primary : colors.text.secondary,
            fontSize: typography.bodyMeta.fontSize,
            fontFamily: nativeFontFamily(typography.bodyMeta),
            lineHeight: typography.bodyMeta.lineHeight,
            ...READING_START,
          }}
        >
          {eventsFailed
            ? t("events.errorTitle")
            : t(failed ? "map.backgroundFailed" : "map.loading")}
        </Text>
        {failed ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => (eventsFailed ? events.refetch() : onRetry())}
            style={styles.retry}
          >
            <Text
              style={{
                color: colors.text.link,
                fontSize: typography.bodyMeta.fontSize,
                fontFamily: nativeFontFamily(typography.bodyMeta, "600"),
                fontWeight: "600",
                textAlign: "center",
              }}
            >
              {t(eventsFailed ? "events.retry" : "map.retry")}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    position: "absolute",
    start: 0,
    end: 0,
    alignItems: "center",
  },
  note: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 12,
    maxWidth: "100%",
  },
  retry: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
  },
});
