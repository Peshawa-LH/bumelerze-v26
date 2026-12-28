import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import {
  AccessibilityInfo,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { placeDisplayName } from "@/features/geo";
import { PlaceSearch } from "@/features/geo/components/PlaceSearch";
import { KEYBOARD_AWARE_SCROLL } from "@/lib/keyboard-scroll";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";
import {
  ACCESSIBILITY_FONT_SCALE,
  columnsForWholeWords,
  useCloseFeltFlow,
  CARTOON_LEVELS,
  NOT_FELT_LEVEL,
  takeFlowTap,
  decodeEventRegistrationParam,
  enqueueTier1Report,
  LEVEL_ARTWORK,
  LevelTile,
  SEVERE_DESTRUCTION_THRESHOLD,
  useFeltLocation,
  useTileGridLayout,
  type CartoonLevel,
} from "@/features/felt";

// Window 1's `eventReg` route param is decoded by the shared
// base64url codec in features/felt/event-registration.ts — raw JSON did not
// survive expo-router's URL serialization (see the codec's doc comment).
// Defensive by design: malformed/missing => null => the report proceeds on
// the unassociated path (still correct per D26, just less precise).

/**
 * Window 1 of 3 — the panic-time tap (the v1 spec §4.6, D8; windows 2/3
 * added 2026-08-15 flow restructure, owner directive). Exactly the original
 * 12 IMS-25 cartoon grid, one tap selects — but where the old flow showed a
 * confirmation state in place, it now IMMEDIATELY, durably queues a
 * tier-1-only report (the one-tap promise: never lost even if the user
 * quits right here) and moves on to window 2 (damage). Windows 2/3 then
 * UPGRADE that same queued report in place — see `app/felt-report/damage.tsx`
 * and `details.tsx`, and `queue.ts`'s `enqueueTier2Report` doc for the
 * supersede mechanism both windows share with the "add more detail"
 * questionnaire.
 */
export default function Tier1FeltReportScreen() {
  const { eventId, eventReg } = useLocalSearchParams<{
    eventId?: string;
    eventReg?: string;
  }>();
  const { t, i18n } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const closeFlow = useCloseFeltFlow();

  const [isLocationExpanded, setIsLocationExpanded] = useState(false);
  const { location, isGps, manualPlace, setManualPlace } = useFeltLocation();
  // iOS accessibility text sizes (parity re-check N2): words must wrap
  // whole. The title then gets the full width below "Close" and scrolls with
  // the levels, and the cards drop to two columns or one when the longest
  // word of a level name would not fit a card. Ordinary sizes, XXXL and the
  // web (font scale 1) keep the title beside "Close" and three columns.
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const largeText = fontScale >= ACCESSIBILITY_FONT_SCALE;
  const levelColumns = columnsForWholeWords({
    containerWidth: windowWidth - 2 * spacing[5],
    maxColumns: LEVEL_TILE_COLUMNS,
    gap: LEVEL_TILE_GAP,
    tilePadding: spacing[2],
    labels: CARTOON_LEVELS.map((level) => t(`felt.tier1.levels.${level}.label`)),
    textSize: typography.labelCaption.fontSize,
    fontScale,
  });
  // Both the 1-9 and 10-12 (severe, `compact`) groups use the same columns
  // at the same gap (`styles.grid` below) and the same horizontal padding —
  // see `grid-layout.ts`'s doc comment on sharing one measurement.
  const { tileWidth, onLayout: onGridLayout } = useTileGridLayout(
    levelColumns,
    LEVEL_TILE_GAP,
  );
  const artworkMaxWidth = levelColumns === 1 ? SINGLE_COLUMN_ARTWORK_MAX : undefined;

  const associatedEventId = eventId ?? null;
  const eventRegistration = decodeEventRegistrationParam(eventReg);

  async function handleSelectLevel(level: CartoonLevel) {
    if (!takeFlowTap()) {
      return;
    }
    const report = await enqueueTier1Report({
      cartoonLevel: level,
      location,
      eventId: associatedEventId,
      eventRegistration,
    });

    // Screen-reader announcement for the panic-time submission itself
    // (Phase 5 accessibility audit): a blind user needs to know a
    // tap durably recorded their report even though the screen is about to
    // navigate away — `AccessibilityInfo.announceForAccessibility` works on
    // both TalkBack and VoiceOver (unlike `accessibilityLiveRegion`, which
    // VoiceOver ignores).
    AccessibilityInfo.announceForAccessibility(t("felt.tier1.queuedAnnouncement"));

    if (level === NOT_FELT_LEVEL) {
      // Nothing was felt: no question about damage (review FR-10, D-d).
      router.replace({
        pathname: "/felt-report/done",
        params: { feltReportId: report.reportId, eventId: associatedEventId ?? "" },
      });
      return;
    }
    router.push({
      pathname: "/felt-report/damage",
      params: { feltReportId: report.reportId, eventId: associatedEventId ?? "" },
    });
  }

  function handleClose() {
    closeFlow();
  }

  const manualPlaceName = placeDisplayName(manualPlace, i18n.language);

  const title = (
    <Text
      accessibilityRole="header"
      style={{
        // Wraps beside "Close" as in the browser (Yoga does not shrink
        // a text by default; a long Sorani title ran into the link).
        flexShrink: 1,
        color: colors.text.primary,
        fontSize: typography.h1.fontSize,
        fontFamily: nativeFontFamily(typography.h1),
        ...READING_START,
        lineHeight: typography.h1.lineHeight,
        fontWeight: typography.h1.fontWeight,
      }}
    >
      {t("felt.tier1.title")}
    </Text>
  );
  const closeButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("felt.tier1.close")}
      onPress={handleClose}
      style={styles.closeButton}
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
        {t("felt.tier1.close")}
      </Text>
    </Pressable>
  );

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.surface.base,
          paddingTop: insets.top + spacing[4],
          paddingBottom: insets.bottom + spacing[4],
          paddingStart: spacing[5],
          paddingEnd: spacing[5],
        },
      ]}
    >
      {largeText ? (
        // "Close" on its own line at the reading end; the title moves into
        // the scroll view below, at the full width.
        <View style={styles.closeRow}>{closeButton}</View>
      ) : (
        <View style={styles.topRow}>
          {title}
          {closeButton}
        </View>
      )}

      <ScrollView
        {...KEYBOARD_AWARE_SCROLL}
        contentContainerStyle={{ gap: spacing[4], paddingTop: spacing[3] }}
      >
        {largeText ? title : null}
        <Text
          style={{
            color: colors.text.secondary,
            fontSize: typography.bodyDefault.fontSize,
            fontFamily: nativeFontFamily(typography.bodyDefault),
            ...READING_START,
            lineHeight: typography.bodyDefault.lineHeight,
          }}
        >
          {t("felt.tier1.subtitle")}
        </Text>

        <View style={{ gap: spacing[2] }}>
          <Pressable
            // Only announced/behaves as an actionable button when there is
            // a real action (manual-location fallback) — under GPS
            // location this row is read-only status text, so a screen
            // reader shouldn't announce it as a button with no effect
            // (Phase 5 accessibility audit).
            accessibilityRole={isGps ? "text" : "button"}
            onPress={isGps ? undefined : () => setIsLocationExpanded((v) => !v)}
            // 44 pt row (review B-12: "Location: Hawler · Change" measured
            // 350 x 17).
            style={[styles.locationRow, largeText && styles.locationRowStacked]}
          >
            <Text
              style={{
                // Wraps beside "Change" as in the browser: React Native
                // does not shrink a text by default, so at large text sizes
                // the place pushed "Change" off the screen (parity S5, GAP 3).
                flexShrink: 1,
                color: colors.text.secondary,
                fontSize: typography.bodyMeta.fontSize,
                fontFamily: nativeFontFamily(typography.bodyMeta),
                ...READING_START,
              }}
            >
              {isGps
                ? t("felt.tier1.locationGps")
                : t("felt.tier1.locationManual", { place: manualPlaceName })}
            </Text>
            {!isGps ? (
              <Text
                style={{
                  color: colors.text.link,
                  fontSize: typography.bodyMeta.fontSize,
                  fontFamily: nativeFontFamily(typography.bodyMeta, "600"),
                  ...READING_START,
                  fontWeight: "600",
                }}
              >
                {t("felt.tier1.changeLocation")}
              </Text>
            ) : null}
          </Pressable>
          {!isGps && isLocationExpanded ? (
            <PlaceSearch
              selectedPlaceId={manualPlace.id}
              onSelect={(place) => {
                setManualPlace(place);
                setIsLocationExpanded(false);
              }}
              testID="felt-place-search"
            />
          ) : null}
        </View>

        <View style={styles.grid} onLayout={onGridLayout}>
          {CARTOON_LEVELS.filter((level) => level < SEVERE_DESTRUCTION_THRESHOLD).map(
            (level) => (
              <LevelTile
                key={level}
                level={level}
                locale={i18n.language}
                label={t(`felt.tier1.levels.${level}.label`)}
                onPress={(selected) => void handleSelectLevel(selected)}
                imageSource={LEVEL_ARTWORK[level]}
                width={tileWidth}
                artworkMaxWidth={artworkMaxWidth}
              />
            ),
          )}
        </View>

        <Text
          style={{
            color: colors.text.secondary,
            fontSize: typography.labelCaption.fontSize,
            fontFamily: nativeFontFamily(typography.labelCaption),
            ...READING_START,
            fontWeight: typography.labelCaption.fontWeight,
            textTransform: "uppercase",
          }}
        >
          {t("felt.tier1.severeDestructionHeader")}
        </Text>
        <View style={styles.grid} onLayout={onGridLayout}>
          {CARTOON_LEVELS.filter((level) => level >= SEVERE_DESTRUCTION_THRESHOLD).map(
            (level) => (
              <LevelTile
                key={level}
                level={level}
                locale={i18n.language}
                label={t(`felt.tier1.levels.${level}.label`)}
                onPress={(selected) => void handleSelectLevel(selected)}
                imageSource={LEVEL_ARTWORK[level]}
                compact
                width={tileWidth}
                artworkMaxWidth={artworkMaxWidth}
              />
            ),
          )}
        </View>
      </ScrollView>
    </View>
  );
}

// Both severity groups (1-9, 10-12) are 3-per-row grids — must match
// `styles.grid`'s `gap` below (named constants, not a magic 10, so the two
// can never drift apart silently).
const LEVEL_TILE_COLUMNS = 3;
const LEVEL_TILE_GAP = 10;
/** One card per row (the largest text sizes): the artwork's widest. */
const SINGLE_COLUMN_ARTWORK_MAX = 200;

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  closeRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  // 44 pt box for the text link (review A-9/B-12: "Close" measured 43 x 18
  // with a hitSlop that stopped at 42). The text keeps its place at the end
  // of the row; only the tap area grew.
  closeButton: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: "center",
    alignItems: "flex-end",
  },
  locationRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    minHeight: 44,
    // Keeps "Change" clear of a place name that wraps beside it.
    columnGap: 12,
  },
  // Accessibility text sizes: "Change" under the place, so neither word is
  // squeezed into breaking ("Locatio" / "n:" at the largest size).
  locationRowStacked: {
    flexDirection: "column",
    alignItems: "flex-start",
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: LEVEL_TILE_GAP,
  },
});
