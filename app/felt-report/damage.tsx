import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useHardwareBack } from "@/lib/use-hardware-back";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";
import {
  useCloseFeltFlow,
  BUILDING_DAMAGE_GRADES,
  DAMAGE_ARTWORK,
  DAMAGE_TYPOLOGIES,
  DamageTile,
  useTier2DraftStore,
  useTileGridLayout,
  type BuildingDamageGrade,
  type DamageTypology,
} from "@/features/felt";

/**
 * Window 2 of 3 — damage picker (2026-08-15 flow restructure, owner
 * directive). Two typology groups (high-rise / single-low-rise, each 5
 * grades DG1-DG5, two pictures per row since review A-3 — owner
 * 2026-10-14: the five-per-row tiles were 44 px pictures with captions
 * broken into one-word lines) plus a prominent "I didn't see damage"
 * default that lets the user pass through with one tap. Every tile — including the default —
 * both records the pick AND advances to window 3 immediately, the same
 * one-tap philosophy as tier 1's cartoon grid and the tier-2 questionnaire.
 * The pick is written into the shared post-tier-1 draft (`tier2-draft-
 * store.ts`), not submitted yet — window 3's Submit is what actually
 * upgrades the queued tier-1 report (`queue.ts`'s `enqueueTier2Report`).
 */
export default function DamageReportScreen() {
  const { feltReportId, eventId } = useLocalSearchParams<{
    feltReportId: string;
    eventId?: string;
  }>();
  const { t, i18n } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const closeFlow = useCloseFeltFlow();

  const initDraft = useTier2DraftStore((state) => state.initDraft);
  const setAnswer = useTier2DraftStore((state) => state.setAnswer);
  // Both typology grids are 2-column grids at the same gap (`styles.grid`
  // below) and the same horizontal padding, so one measurement covers both
  // — see `grid-layout.ts`'s doc comment on sharing a single instance.
  const { tileWidth, onLayout: onGridLayout } = useTileGridLayout(
    DAMAGE_TILE_COLUMNS,
    DAMAGE_TILE_GAP,
  );

  useEffect(() => {
    if (feltReportId) {
      initDraft(feltReportId, eventId || null);
    }
  }, [feltReportId, eventId, initDraft]);

  function goToDetails() {
    router.push({
      pathname: "/felt-report/details",
      params: { feltReportId, eventId: eventId ?? "" },
    });
  }

  function handleSelectGrade(typology: DamageTypology, grade: BuildingDamageGrade) {
    setAnswer("damageTypology", typology);
    setAnswer("buildingDamageLevel", grade);
    goToDetails();
  }

  function handleNoDamage() {
    // Generic shortcut: grade 1 (no visible damage), no typology implied
    // (see `Tier2Answers.damageTypology`'s own doc for why this is distinct
    // from explicitly picking a row's DG1 tile).
    setAnswer("damageTypology", null);
    setAnswer("buildingDamageLevel", 1);
    goToDetails();
  }

  function handleClose() {
    closeFlow();
  }

  // Android's Back leaves the flow, as Close does. The window before this one
  // is the level picker, where every tap queues a new report (A2-6).
  useHardwareBack(() => {
    handleClose();
    return true;
  });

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
      <View style={styles.topRow}>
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
          {t("felt.damage.title")}
        </Text>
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
      </View>

      <ScrollView contentContainerStyle={{ gap: spacing[4], paddingTop: spacing[3] }}>
        <Text
          style={{
            color: colors.text.secondary,
            fontSize: typography.bodyDefault.fontSize,
            fontFamily: nativeFontFamily(typography.bodyDefault),
            ...READING_START,
            lineHeight: typography.bodyDefault.lineHeight,
          }}
        >
          {t("felt.damage.subtitle")}
        </Text>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("felt.damage.noDamage.label")}
          accessibilityHint={t("felt.damage.noDamage.hint")}
          onPress={handleNoDamage}
          style={({ pressed }) => [
            styles.noDamageButton,
            {
              backgroundColor: colors.brand.primary,
              paddingVertical: spacing[3],
              opacity: pressed ? 0.9 : 1,
            },
          ]}
        >
          <Text
            allowFontScaling
            style={{
              color: colors.brand.onPrimary,
              fontSize: typography.labelButton.fontSize,
              fontFamily: nativeFontFamily(typography.labelButton),
              ...READING_START,
              fontWeight: typography.labelButton.fontWeight,
            }}
          >
            {t("felt.damage.noDamage.label")}
          </Text>
        </Pressable>

        {DAMAGE_TYPOLOGIES.map((typology) => (
          <View key={typology} style={{ gap: spacing[2] }}>
            <Text
              accessibilityRole="header"
              style={{
                color: colors.text.primary,
                fontSize: typography.labelCaption.fontSize,
                fontFamily: nativeFontFamily(typography.labelCaption),
                ...READING_START,
                fontWeight: typography.labelCaption.fontWeight,
                textTransform: "uppercase",
              }}
            >
              {t(`felt.damage.typologies.${typology}`)}
            </Text>
            <View
              testID={`damage-grid-${typology}`}
              style={styles.grid}
              onLayout={onGridLayout}
            >
              {BUILDING_DAMAGE_GRADES.map((grade) => {
                // The spoken name keeps the full damage description; the
                // visible caption under the picture is the short form
                // (`DamageTile`'s `label`/`accessibilityLabel` docs).
                const gradeLabel = t(`felt.damage.grades.${typology}.${grade}`);
                const shortLabel = t(`felt.damage.gradesShort.${typology}.${grade}`);
                return (
                  <DamageTile
                    key={`${typology}-${grade}`}
                    typology={typology}
                    grade={grade}
                    label={shortLabel}
                    locale={i18n.language}
                    accessibilityLabel={`${t(`felt.damage.typologies.${typology}`)}. ${gradeLabel}`}
                    onPress={handleSelectGrade}
                    imageSource={DAMAGE_ARTWORK[typology][grade]}
                    width={tileWidth}
                  />
                );
              })}
            </View>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

// One typology group (5 damage grades DG1-DG5) per grid, two tiles per row
// (review A-3, owner 2026-10-14: pictures big enough to compare, captions
// readable) — must match `styles.grid`'s `gap` below (kept as named
// constants, not a magic 10, so the two can never drift apart silently).
const DAMAGE_TILE_COLUMNS = 2;
const DAMAGE_TILE_GAP = 10;
// Wide web windows: two half-width tiles would be 600 px pictures on a
// desktop; cap the grid so each stays about the size of a phone screen's.
// Phones (under this width) are unaffected.
const DAMAGE_GRID_MAX_WIDTH = 560;

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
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
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: DAMAGE_TILE_GAP,
    maxWidth: DAMAGE_GRID_MAX_WIDTH,
  },
  noDamageButton: {
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
  },
});
