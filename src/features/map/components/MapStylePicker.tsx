import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

import { a11yState } from "@/lib/a11y-state";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";
import {
  DEFAULT_MAP_STYLE_CATALOG_ID,
  MAP_STYLE_CATALOG_IDS,
  MAP_STYLE_LABEL_KEYS,
  type MapStyleCatalogId,
} from "../style-catalog";
import {
  isOverlayOn,
  TOGGLEABLE_MAP_LAYERS,
  type MapLayerId,
  type MapOverlayState,
} from "../layer-registry";
import { MapControlIconButton } from "./MapControlIconButton";

interface MapStylePickerProps {
  value: MapStyleCatalogId;
  onChange: (styleId: MapStyleCatalogId) => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  /** See `MapFilterPanel`'s identically-named prop — same compact-icon/
   * floating-popover treatment for the phone-width default. */
  compact?: boolean;
  /** Layers panel (layer-registry.ts): the toggleable overlays' state and
   * the setter. Optional so hosts without overlays render the picker as
   * before. */
  overlays?: MapOverlayState;
  onToggleOverlay?: (id: MapLayerId, on: boolean) => void;
}

/**
 * Collapsible basemap style picker (the August 2026 update plan §4.3/Part 3) —
 * shipped VISIBLE to every user (not dev-gated). Same collapsible-header
 * shape as `safety/components/AccessibilityDisclosure.tsx` (chevron toggle,
 * collapsed by default so it never competes with the map for space), body
 * is a `radiogroup` of style chips rather than a dropdown/native `<select>`
 * — chips keep every option one tap away (panic-time/one-handed
 * discoverability) and stay fully themeable/RTL-correct, unlike a native
 * select element.
 */
export function MapStylePicker({
  value,
  onChange,
  expanded,
  onToggleExpanded,
  compact = false,
  overlays,
  onToggleOverlay,
}: MapStylePickerProps) {
  const { t } = useTranslation();
  const { colors, spacing, typography } = useTheme();

  const anyOverlayOn =
    overlays !== undefined &&
    TOGGLEABLE_MAP_LAYERS.some((layer) => isOverlayOn(overlays, layer.id));
  const isNonDefaultStyle = value !== DEFAULT_MAP_STYLE_CATALOG_ID || anyOverlayOn;
  // Same base-hint-plus-current-value composition as `MapFilterPanel`'s
  // `collapsedIconA11yLabel` — see that component's doc comment.
  const collapsedIconA11yLabel = isNonDefaultStyle
    ? [t("map.style.expandA11yHint"), t(MAP_STYLE_LABEL_KEYS[value])].join(". ")
    : t("map.style.expandA11yHint");

  if (compact && !expanded) {
    return (
      <MapControlIconButton
        icon="layers-outline"
        isActive={isNonDefaultStyle}
        accessibilityLabel={collapsedIconA11yLabel}
        onPress={onToggleExpanded}
      />
    );
  }

  return (
    <View
      style={[
        styles.container,
        { borderColor: colors.border.default, backgroundColor: colors.surface.raised },
        compact && [styles.popover, { marginTop: spacing[2] }],
      ]}
    >
      <Pressable
        accessibilityRole="button"
        {...a11yState({ expanded })}
        accessibilityLabel={t(
          expanded ? "map.style.collapseA11yHint" : "map.style.expandA11yHint",
        )}
        onPress={onToggleExpanded}
        hitSlop={6}
        style={[styles.header, { padding: spacing[2], gap: spacing[2] }]}
      >
        <Ionicons name="layers-outline" size={16} color={colors.text.primary} />
        <Text
          allowFontScaling
          style={{
            flexShrink: 1,
            color: colors.text.primary,
            fontSize: typography.bodyMeta.fontSize,
            fontFamily: nativeFontFamily(typography.bodyMeta, "600"),
            ...READING_START,
            lineHeight: typography.bodyMeta.lineHeight,
            fontWeight: "600",
          }}
        >
          {t(MAP_STYLE_LABEL_KEYS[value])}
        </Text>
        <Ionicons
          name={expanded ? "chevron-up" : "chevron-down"}
          size={16}
          color={colors.text.secondary}
        />
      </Pressable>

      {expanded ? (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={t("map.style.title")}
          style={[styles.chipRow, { padding: spacing[2], gap: spacing[2] }]}
        >
          {MAP_STYLE_CATALOG_IDS.map((styleId) => {
            const isActive = styleId === value;
            return (
              <Pressable
                key={styleId}
                accessibilityRole="radio"
                {...a11yState({ selected: isActive, checked: isActive })}
                onPress={() => onChange(styleId)}
                hitSlop={6}
                style={[
                  styles.chip,
                  {
                    borderColor: isActive ? colors.brand.primary : colors.border.default,
                    backgroundColor: isActive ? colors.brand.primary : "transparent",
                    paddingVertical: spacing[2],
                    paddingHorizontal: spacing[3],
                  },
                ]}
              >
                <Text
                  allowFontScaling
                  style={{
                    color: isActive ? colors.brand.onPrimary : colors.text.primary,
                    fontSize: typography.labelCaption.fontSize,
                    fontFamily: nativeFontFamily(
                      typography.labelCaption,
                      isActive ? "700" : "500",
                    ),
                    ...READING_START,
                    lineHeight: typography.labelCaption.lineHeight,
                    fontWeight: isActive ? "700" : "500",
                  }}
                >
                  {t(MAP_STYLE_LABEL_KEYS[styleId])}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {expanded && overlays !== undefined && onToggleOverlay !== undefined ? (
        <View
          style={[
            styles.layersSection,
            {
              borderTopColor: colors.border.default,
              padding: spacing[2],
              gap: spacing[2],
            },
          ]}
        >
          <Text
            allowFontScaling
            style={{
              color: colors.text.secondary,
              fontSize: typography.labelCaption.fontSize,
              fontFamily: nativeFontFamily(typography.labelCaption, "600"),
              ...READING_START,
              lineHeight: typography.labelCaption.lineHeight,
              fontWeight: "600",
            }}
          >
            {t("map.layers.title")}
          </Text>
          {TOGGLEABLE_MAP_LAYERS.map((layer) => {
            const on = isOverlayOn(overlays, layer.id);
            return (
              <View key={layer.id}>
                <Pressable
                  accessibilityRole="checkbox"
                  {...a11yState({ checked: on })}
                  accessibilityLabel={t(layer.titleKey)}
                  onPress={() => onToggleOverlay(layer.id, !on)}
                  hitSlop={6}
                  style={[styles.layerRow, { gap: spacing[2] }]}
                >
                  <Ionicons
                    name={on ? "checkbox" : "square-outline"}
                    size={22}
                    color={on ? colors.brand.primary : colors.text.secondary}
                  />
                  <Text
                    allowFontScaling
                    style={{
                      flexShrink: 1,
                      color: colors.text.primary,
                      fontSize: typography.bodyMeta.fontSize,
                      fontFamily: nativeFontFamily(
                        typography.bodyMeta,
                        on ? "600" : "400",
                      ),
                      ...READING_START,
                      lineHeight: typography.bodyMeta.lineHeight,
                      fontWeight: on ? "600" : "400",
                    }}
                  >
                    {t(layer.titleKey)}
                  </Text>
                </Pressable>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: 1,
    borderRadius: 12,
    overflow: "hidden",
    maxWidth: 260,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  layersSection: {
    borderTopWidth: 1,
  },
  layerRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
  },
  chip: {
    borderWidth: 1.5,
    borderRadius: 999,
    minHeight: 44,
    justifyContent: "center",
  },
  // See `MapFilterPanel.tsx`'s identically-named/-reasoned style.
  // Hugs the control column at the inline end and opens towards the
  // centre. `end` resolves on the web too since the app root carries the
  // reading direction (AppRoot.web.tsx).
  popover: {
    position: "absolute",
    top: "100%",
    end: 0,
    minWidth: 240,
    zIndex: 30,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
});
