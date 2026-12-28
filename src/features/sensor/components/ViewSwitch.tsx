import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useTranslation } from "react-i18next";

import { a11yState } from "@/lib/a11y-state";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";
import type { SensorView } from "../types";

interface ViewSwitchProps {
  value: SensorView;
  onChange: (view: SensorView) => void;
}

const OPTIONS: readonly {
  view: SensorView;
  icon: "pulse-outline" | "cube-outline" | "stats-chart-outline";
}[] = [
  { view: "traces", icon: "pulse-outline" },
  { view: "space", icon: "cube-outline" },
  { view: "spectrum", icon: "stats-chart-outline" },
];

/** On a narrower screen the names need the room of the pictures (SE-13). */
const ICONS_FROM_PX = 360;

/** Switch between the trace stack, the 3D view and the spectrum. */
export function ViewSwitch({ value, onChange }: ViewSwitchProps) {
  const { t } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const hasIcons = useWindowDimensions().width >= ICONS_FROM_PX;

  return (
    <View
      accessibilityRole="tablist"
      style={[
        styles.track,
        { backgroundColor: colors.surface.sunken, borderColor: colors.border.subtle },
      ]}
    >
      {OPTIONS.map(({ view, icon }) => {
        const selected = view === value;
        const fg = selected ? colors.brand.onPrimary : colors.text.secondary;
        return (
          <Pressable
            key={view}
            accessibilityRole="tab"
            {...a11yState({ selected })}
            accessibilityLabel={t(`sensor.view.${view}`)}
            onPress={() => onChange(view)}
            style={[
              styles.option,
              {
                backgroundColor: selected ? colors.brand.primary : "transparent",
                paddingVertical: spacing[2],
                gap: spacing[2],
              },
            ]}
          >
            {hasIcons ? (
              <Ionicons name={icon} size={18} color={fg} testID="view-switch-icon" />
            ) : null}
            <Text
              style={{
                color: fg,
                fontSize: typography.labelButton.fontSize,
                fontFamily: nativeFontFamily(typography.labelButton),
                ...READING_START,
                fontWeight: typography.labelButton.fontWeight,
              }}
            >
              {t(`sensor.view.${view}`)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: "row",
    borderRadius: 999,
    borderWidth: 1,
    padding: 3,
  },
  option: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "auto",
    paddingHorizontal: 4,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
    minHeight: 44,
  },
});
