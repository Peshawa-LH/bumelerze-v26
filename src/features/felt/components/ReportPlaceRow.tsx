import { useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useTranslation } from "react-i18next";

import {
  DEFAULT_PLACE_ID,
  gazetteerPlaceById,
  placeDisplayName,
  type Place,
} from "@/features/geo";
import { PlaceSearch } from "@/features/geo/components/PlaceSearch";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";

import { ACCESSIBILITY_FONT_SCALE } from "../grid-layout";
import { setReportPlace, useFeltQueueStore } from "../queue";

type Status = "idle" | "saving" | "failed" | "closed";

/**
 * "Location: Hawler · Change" on the "Thank you" screen (migration 0093,
 * first-visitor walk F-1). Shown only for a report sent without any
 * location (quality "default"): such a report is counted but kept off the
 * felt map, and choosing the town here moves it onto the map. The same row
 * and words as window 1; nothing is shown for a report with a real place.
 */
export function ReportPlaceRow({ reportId }: { reportId: string | null }) {
  const { t, i18n } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= ACCESSIBILITY_FONT_SCALE;
  const location = useFeltQueueStore(
    (state) =>
      state.items.find((item) => item.tier1.reportId === reportId)?.tier1.location ??
      null,
  );
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  const [movedTo, setMovedTo] = useState<Place | null>(null);

  if (!reportId || !location || (location.quality !== "default" && !movedTo)) {
    return null;
  }

  const shown =
    movedTo ?? gazetteerPlaceById(location.placeId ?? DEFAULT_PLACE_ID) ?? FALLBACK_PLACE;
  const canChange = !movedTo && status !== "closed" && status !== "saving";

  async function choose(place: Place) {
    if (!reportId) {
      return;
    }
    setExpanded(false);
    setStatus("saving");
    const result = await setReportPlace(reportId, {
      id: place.id,
      lat: place.lat,
      lon: place.lon,
    });
    if (result === "moved") {
      setMovedTo(place);
      setStatus("idle");
    } else {
      setStatus(result === "not_open" ? "closed" : "failed");
    }
  }

  const metaText = {
    fontSize: typography.bodyMeta.fontSize,
    fontFamily: nativeFontFamily(typography.bodyMeta),
    ...READING_START,
  };

  return (
    <View style={{ gap: spacing[2] }} testID="report-place-row">
      <Pressable
        accessibilityRole={canChange ? "button" : "text"}
        onPress={canChange ? () => setExpanded((value) => !value) : undefined}
        style={[styles.row, largeText && styles.rowStacked]}
      >
        <Text style={{ flexShrink: 1, color: colors.text.secondary, ...metaText }}>
          {t("felt.tier1.locationManual", {
            place: placeDisplayName(shown, i18n.language),
          })}
        </Text>
        {canChange ? (
          <Text
            style={{
              ...metaText,
              color: colors.text.link,
              fontFamily: nativeFontFamily(typography.bodyMeta, "600"),
              fontWeight: "600",
            }}
          >
            {t("felt.tier1.changeLocation")}
          </Text>
        ) : null}
      </Pressable>
      {status === "failed" ? (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: colors.status.danger, ...metaText }}
        >
          {t("notificationSettings.safe.saveFailed")}
        </Text>
      ) : null}
      {canChange && expanded ? (
        <PlaceSearch
          selectedPlaceId={null}
          onSelect={(place) => void choose(place)}
          testID="report-place-search"
        />
      ) : null}
    </View>
  );
}

/** Unreachable in practice (Hawler is in the bundled gazetteer). */
const FALLBACK_PLACE: Place = {
  id: DEFAULT_PLACE_ID,
  kind: "city",
  lat: 36.19,
  lon: 44.01,
  names: { en: "Hawler" },
};

const styles = StyleSheet.create({
  // Same row as window 1: 44 pt, "Change" clear of a wrapping place name.
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    minHeight: 44,
    columnGap: 12,
  },
  rowStacked: {
    flexDirection: "column",
    alignItems: "flex-start",
  },
});
