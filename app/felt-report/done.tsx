import { useLocalSearchParams } from "expo-router";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { takeFlowTap, useCloseFeltFlow, useQueueItemState } from "@/features/felt";
import { ReportPlaceRow } from "@/features/felt/components/ReportPlaceRow";
import { FeltSafeCard } from "@/features/safe/components/FeltSafeCard";
import { useHardwareBack } from "@/lib/use-hardware-back";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";

/**
 * Shared completion screen (2026-08-15 flow restructure, owner directive)
 * — reached from window 3's Submit (baseline: damage + comment/photo only)
 * AND from the "add more detail" questionnaire's last step (full
 * submission) alike, since both ultimately call the same
 * `enqueueTier2Report` (`queue.ts`). Subscribes to the same queue item's
 * live state the old tier-1 confirmation screen used to (`useQueueItemState`)
 * so the queued-vs-sent wording stays accurate if a real transport resolves
 * while this screen is on-screen — with `PendingTransport` (no Supabase
 * configured) it stays "queued", and the reactive read costs nothing.
 */
export default function FeltReportDoneScreen() {
  const { feltReportId } = useLocalSearchParams<{
    feltReportId?: string;
    eventId?: string;
  }>();
  const { t } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const closeFlow = useCloseFeltFlow();
  const queueState = useQueueItemState(feltReportId ?? null);

  function handleClose() {
    closeFlow();
  }

  // Android's Back leaves the flow, as Close does. "Thank you" replaced the
  // last window, so Back would otherwise step back into the sent report and
  // on to the level picker, where a tap queues a new report (A2-6).
  useHardwareBack(() => {
    handleClose();
    return true;
  });

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.surface.base }]}
      contentContainerStyle={{
        flexGrow: 1,
        paddingTop: insets.top + spacing[4],
        paddingBottom: insets.bottom + spacing[5],
        paddingStart: spacing[5],
        paddingEnd: spacing[5],
        justifyContent: "center",
      }}
    >
      <View style={{ gap: spacing[4] }}>
        <Text
          accessibilityRole="header"
          accessibilityLiveRegion="polite"
          style={{
            color: colors.text.primary,
            fontSize: typography.h1.fontSize,
            fontFamily: nativeFontFamily(typography.h1),
            ...READING_START,
            lineHeight: typography.h1.lineHeight,
            fontWeight: typography.h1.fontWeight,
          }}
        >
          {t("felt.done.title")}
        </Text>
        <Text
          style={{
            color: colors.text.secondary,
            fontSize: typography.bodyDefault.fontSize,
            fontFamily: nativeFontFamily(typography.bodyDefault),
            ...READING_START,
            lineHeight: typography.bodyDefault.lineHeight,
          }}
        >
          {/* PendingTransport (no Supabase configured) always ends in
           * "awaiting-backend" — the message stays honest about that rather
           * than implying a real server confirmation. */}
          {queueState === "submitted"
            ? t("felt.done.submittedMessage")
            : t("felt.done.queuedMessage")}
        </Text>
        {/* Sent without any location (migration 0093): the report is not on
         * the felt map until the town is named here. Nothing otherwise. */}
        <ReportPlaceRow reportId={feltReportId ?? null} />
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            // "Not felt" comes here in one tap: not a second one after it.
            if (takeFlowTap()) {
              handleClose();
            }
          }}
          style={[
            styles.primaryButton,
            { backgroundColor: colors.brand.primary, paddingVertical: spacing[3] },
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
            {t("felt.done.close")}
          </Text>
        </Pressable>
        {/* "Are you safe?" (I'm safe v1): a card under "Thank you", never a
         * new window in the felt flow and never an automatic check-in. */}
        <FeltSafeCard feltReportId={feltReportId ?? null} />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  primaryButton: {
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
  },
});
