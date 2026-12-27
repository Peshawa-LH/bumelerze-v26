import {
  type ComponentRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

import { loadNativeMapLibre } from "@/features/map/native-maplibre";
import { useScreenFocused } from "@/lib/use-screen-focused";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";
import { findLiveStation, listLiveStations } from "../catalog";
import { useStationFreshness, useStationTrace } from "../queries";
import type { StationFreshness } from "../types";
import { StationDetails } from "./StationDetails";
import { StationLegend } from "./StationLegend";
import { StationList } from "./StationList";
import { StationsMap } from "./StationsMap";

interface StationsPanelProps {
  /** A station was tapped in the list: bring its readings, which open above
   * the list, into view. A tap on the map needs nothing, they are close. */
  onShowDetails?: (details: ComponentRef<typeof View>) => void;
}

/**
 * The live-stations half of the Sensor tab (owner, 2026-09-27: inside the
 * tab, bottom tabs staying put — not a pushed screen). Map + legend,
 * the selected station's ten minutes, and the list. Data come from the
 * stations' own public FDSN services, minutes behind real time.
 *
 * One status source (B-26): the catalogue probe (`useStationFreshness`, every
 * two minutes) paints every station, but the selected station's own trace
 * fetch (`useStationTrace`, every 15-30 s) knows better the moment it
 * answers — so its freshness overrides the probe's tier for that one
 * station in the list and on the map, and the detail header reads the same
 * value. Before, the list could say "Delayed" while the header said "Live".
 *
 * The tab stays mounted when another one is opened, so everything that
 * downloads is told whether it is on screen (`useScreenFocused`).
 */
export function StationsPanel({ onShowDetails }: StationsPanelProps) {
  const { t } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const stations = listLiveStations();
  const active = useScreenFocused();
  const {
    tiers: probedTiers,
    checking,
    offline,
  } = useStationFreshness(stations, { active });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = selectedId ? (findLiveStation(selectedId) ?? null) : null;
  const trace = useStationTrace(selected, { active });
  // Counts the taps in the list, so tapping the same station again also shows
  // its readings; the effect runs once they are on the page.
  const [listTaps, setListTaps] = useState(0);
  const detailsRef = useRef<ComponentRef<typeof View>>(null);
  const onShowDetailsRef = useRef(onShowDetails);
  useEffect(() => {
    onShowDetailsRef.current = onShowDetails;
  }, [onShowDetails]);
  useEffect(() => {
    if (listTaps > 0 && detailsRef.current) {
      onShowDetailsRef.current?.(detailsRef.current);
    }
  }, [listTaps]);
  const selectFromList = useCallback((id: string) => {
    setSelectedId(id);
    setListTaps((n) => n + 1);
  }, []);
  // The map shows on the web and wherever MapLibre's native code is in the
  // build; Expo Go keeps the list-only note.
  const [hasMap] = useState(() => Platform.OS === "web" || loadNativeMapLibre() !== null);

  const tiers = useMemo<Record<string, StationFreshness>>(() => {
    // "unknown" means the trace has not answered yet (idle/loading/error);
    // the probe's tier stands until it does.
    if (!selected || trace.freshness === "unknown") {
      return probedTiers;
    }
    return { ...probedTiers, [selected.id]: trace.freshness };
  }, [probedTiers, selected, trace.freshness]);

  return (
    <View style={{ gap: spacing[4] }}>
      <Text
        style={{
          color: colors.text.secondary,
          fontSize: typography.bodyDefault.fontSize,
          fontFamily: nativeFontFamily(typography.bodyDefault),
          ...READING_START,
          lineHeight: typography.bodyDefault.lineHeight,
        }}
      >
        {t("stations.intro")}
      </Text>

      {hasMap ? (
        <StationsMap
          stations={stations}
          tiers={tiers}
          selectedId={selectedId}
          onSelect={setSelectedId}
          accessibilityLabel={t("stations.mapA11yLabel")}
        />
      ) : (
        <Text
          style={{
            color: colors.text.tertiary,
            fontSize: typography.bodyMeta.fontSize,
            fontFamily: nativeFontFamily(typography.bodyMeta),
            ...READING_START,
            lineHeight: typography.bodyMeta.lineHeight,
          }}
        >
          {t("stations.webOnlyMap")}
        </Text>
      )}

      <StationLegend />

      {selected ? (
        <View ref={detailsRef} collapsable={false}>
          <StationDetails station={selected} trace={trace} />
        </View>
      ) : null}

      <View style={{ gap: spacing[2] }}>
        <Text
          style={{
            color: colors.text.secondary,
            fontSize: typography.labelCaption.fontSize,
            fontFamily: nativeFontFamily(typography.labelCaption, "600"),
            ...READING_START,
            lineHeight: typography.labelCaption.lineHeight,
            fontWeight: "600",
          }}
        >
          {t("stations.listTitle", { count: stations.length })}
        </Text>
        {offline ? (
          <Text
            accessibilityLiveRegion="polite"
            style={{
              color: colors.text.primary,
              fontSize: typography.bodyMeta.fontSize,
              fontFamily: nativeFontFamily(typography.bodyMeta),
              ...READING_START,
              lineHeight: typography.bodyMeta.lineHeight,
            }}
          >
            {t("nav.loadFailed")}
          </Text>
        ) : null}
        <StationList
          stations={stations}
          tiers={tiers}
          checking={checking}
          selectedId={selectedId}
          onSelect={selectFromList}
        />
      </View>
    </View>
  );
}
