import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

import { isolateNumeric } from "@/features/events";
import { isolateName } from "@/features/geo";
import { directionProps, directionStyle } from "@/i18n";
import { a11yState } from "@/lib/a11y-state";
import { useTheme, nativeFontFamily } from "@/theme";
import { freshnessFromCatalog } from "../freshness";
import type { LiveStation, StationFreshness } from "../types";
import { freshnessColor } from "./colors";

interface StationListProps {
  stations: LiveStation[];
  tiers: Record<string, StationFreshness>;
  /** Whether stations are being checked right now: only then does one without
   * an answer say so. */
  checking: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/** Nothing current to show: such a station comes after the others. Before its
 * check the last sighting decides, so that rows do not jump about. */
function isSilent(station: LiveStation, tier: StationFreshness | undefined): boolean {
  return (
    (tier === undefined || tier === "unknown"
      ? freshnessFromCatalog(station.lastSeenAt)
      : tier) === "silent"
  );
}

/** The catalogue as a list, stations with data first, each part nearest first — the whole view on native
 * (no map without the dev build) and the picker under the map on web.
 *
 * Station names are the operators' own FDSN site names ("Kirkuk, 1",
 * "Diyala-1"): not translatable, so they are shown as delivered but
 * isolated, and every line follows the app language's direction instead of
 * its first letter. Without that a Sorani row laid out as an LTR paragraph
 * — the Latin name hugging the left edge and "MP.KIR1 · 94" split from its
 * unit "کم" across the bidi boundary (B-6). The digits come from the
 * locale template (`{{km, digits}}`), so "٩٤ کم" stays one Sorani chunk. */
export function StationList({
  stations,
  tiers,
  checking,
  selectedId,
  onSelect,
}: StationListProps) {
  const { t, i18n } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const locale = i18n.language;
  const dirProps = directionProps(locale);
  const dirStyle = directionStyle(locale);

  const silent = (station: LiveStation) => isSilent(station, tiers[station.id]);
  const ordered = [
    ...stations.filter((station) => !silent(station)),
    ...stations.filter(silent),
  ];

  return (
    <View style={{ gap: spacing[1] }}>
      {ordered.map((station) => {
        const selected = station.id === selectedId;
        const tier = tiers[station.id] ?? "unknown";
        const meta = [
          isolateNumeric(station.id),
          t("stations.distanceFromReference", {
            km: Math.round(station.distanceKmFromErbil),
          }),
          ...(tier === "unknown" && !checking ? [] : [t(`stations.tier.${tier}`)]),
        ].join(" · ");
        return (
          <Pressable
            key={station.id}
            accessibilityRole="button"
            {...a11yState({ selected })}
            onPress={() => onSelect(station.id)}
            style={[
              styles.row,
              {
                gap: spacing[3],
                paddingVertical: spacing[2],
                paddingHorizontal: spacing[3],
                backgroundColor: selected ? colors.surface.raised : "transparent",
                borderColor: selected ? colors.brand.primary : colors.border.subtle,
              },
            ]}
          >
            <Ionicons name="triangle" size={14} color={freshnessColor(colors, tier)} />
            <View style={{ flex: 1 }}>
              <Text
                {...dirProps}
                style={{
                  color: colors.text.primary,
                  fontSize: typography.bodyDefault.fontSize,
                  fontFamily: nativeFontFamily(
                    typography.bodyDefault,
                    selected ? "700" : "500",
                  ),
                  lineHeight: typography.bodyDefault.lineHeight,
                  fontWeight: selected ? "700" : "500",
                  ...dirStyle,
                }}
              >
                {isolateName(station.name)}
              </Text>
              <Text
                testID={`station-meta-${station.id}`}
                {...dirProps}
                style={{
                  color: colors.text.secondary,
                  fontSize: typography.labelCaption.fontSize,
                  fontFamily: nativeFontFamily(typography.labelCaption, "400"),
                  lineHeight: typography.labelCaption.lineHeight,
                  ...dirStyle,
                }}
              >
                {meta}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 48,
  },
});
