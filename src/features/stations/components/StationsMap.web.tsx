import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useTranslation } from "react-i18next";

// Deep imports, not "@/features/map": the index also pulls in the map
// screen's sheet (gesture-handler + Reanimated), which this view never uses.
import { buildPlainMapStyle } from "@/features/map/background-style";
import { MapBackgroundNote } from "@/features/map/components/MapBackgroundNote";
import { loadMapLibre, type MapLibreModule } from "@/features/map/maplibre-loader";
import { useMapPreferencesStore } from "@/features/map/preferences-store";
import { useMapBackground } from "@/features/map/use-map-background";
import { useTheme } from "@/theme";
import { nearestStation } from "../nearest-station";
import type { LiveStation, StationFreshness } from "../types";
import { freshnessFillColor } from "./colors";
import type { StationsMapProps } from "./StationsMap";

const SOURCE_ID = "bumelerze-stations";
const LAYER_ID = "bumelerze-stations-dots";
const HALO_ID = "bumelerze-stations-halo";
const HEIGHT = 320;

const TIERS: readonly StationFreshness[] = ["live", "recent", "silent", "unknown"];
const ICON_PX = 36;

/**
 * A filled triangle with a white outline — the seismologist's station
 * symbol (owner, 2026-09-27) — as an image MapLibre can place; one per
 * tier colour, drawn on a canvas at load. No SDF: exact colours, no
 * distance-field softness at small sizes.
 */
function drawTriangle(color: string): ImageData | null {
  const canvas = document.createElement("canvas");
  canvas.width = ICON_PX;
  canvas.height = ICON_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const inset = 4;
  ctx.beginPath();
  ctx.moveTo(ICON_PX / 2, inset);
  ctx.lineTo(ICON_PX - inset, ICON_PX - inset);
  ctx.lineTo(inset, ICON_PX - inset);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#FFFFFF";
  ctx.stroke();
  return ctx.getImageData(0, 0, ICON_PX, ICON_PX);
}

function toFeatureCollection(
  stations: LiveStation[],
  tiers: Record<string, StationFreshness>,
  selectedId: string | null,
) {
  return {
    type: "FeatureCollection" as const,
    features: stations.map((station) => ({
      type: "Feature" as const,
      id: station.id,
      properties: {
        id: station.id,
        tier: tiers[station.id] ?? "unknown",
        selected: station.id === selectedId,
      },
      geometry: { type: "Point" as const, coordinates: [station.lon, station.lat] },
    })),
  };
}

/** Our own images, source and layers: put on every style that finishes
 * loading, since a new background takes them away with the old one. */
function addStations(
  map: import("maplibre-gl").Map,
  colors: ReturnType<typeof useTheme>["colors"],
  data: ReturnType<typeof toFeatureCollection>,
) {
  for (const tier of TIERS) {
    const image = drawTriangle(freshnessFillColor(colors, tier));
    if (image && !map.hasImage(`station-${tier}`)) {
      map.addImage(`station-${tier}`, image, { pixelRatio: 2 });
    }
  }
  map.addSource(SOURCE_ID, { type: "geojson", data });
  map.addLayer({
    id: HALO_ID,
    type: "symbol",
    source: SOURCE_ID,
    filter: ["==", ["get", "selected"], true],
    layout: {
      "icon-image": ["concat", "station-", ["get", "tier"]],
      "icon-size": 2.2,
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
    paint: { "icon-opacity": 0.25 },
  });
  map.addLayer({
    id: LAYER_ID,
    type: "symbol",
    source: SOURCE_ID,
    layout: {
      "icon-image": ["concat", "station-", ["get", "tier"]],
      "icon-size": ["case", ["get", "selected"], 1.35, 1],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
  });
}

/** The newest props, for handlers that live as long as the map. */
interface Latest {
  stations: readonly LiveStation[];
  onSelect: (id: string) => void;
  colors: ReturnType<typeof useTheme>["colors"];
  scheme: ReturnType<typeof useTheme>["scheme"];
  data: ReturnType<typeof toFeatureCollection>;
}

/** Throws when the browser cannot draw a map (no WebGL). */
function createStationMap(
  library: MapLibreModule,
  container: HTMLDivElement,
  latest: { readonly current: Latest },
  words: Record<string, string>,
): import("maplibre-gl").Map {
  const { stations, scheme } = latest.current;
  const lons = stations.map((s) => s.lon);
  const lats = stations.map((s) => s.lat);
  const map = new library.Map({
    container,
    style: buildPlainMapStyle(scheme),
    bounds: [
      [Math.min(...lons) - 0.5, Math.min(...lats) - 0.5],
      [Math.max(...lons) + 0.5, Math.max(...lats) + 0.5],
    ],
    fitBoundsOptions: { padding: 24 },
    attributionControl: false,
    // One finger scrolls the page, two move the map: it fills most of a
    // phone's width, and a swipe that began on it held the page (SE-12).
    cooperativeGestures: true,
    locale: words,
  });
  map.addControl(new library.AttributionControl({ compact: true }));
  // MapLibre opens the credits by itself when the first one arrives, unless
  // they are already in their compact form: so they start in it.
  container
    .querySelector?.("details.maplibregl-ctrl-attrib")
    ?.classList.add("maplibregl-compact");
  map.on("style.load", () =>
    addStations(map, latest.current.colors, latest.current.data),
  );
  map.on("click", (event) => {
    const hit = nearestStation(event.point, latest.current.stations, (lngLat) =>
      map.project(lngLat),
    );
    if (hit) latest.current.onSelect(hit.id);
  });
  map.on("mouseenter", LAYER_ID, () => {
    map.getCanvas().style.cursor = "pointer";
  });
  map.on("mouseleave", LAYER_ID, () => {
    map.getCanvas().style.cursor = "";
  });
  return map;
}

/**
 * The station map (web): one GeoJSON source, a halo + triangle layer coloured
 * by freshness, tap to select. Like the Map tab it starts on a plain ground
 * that needs no network, so the triangles are there at once; the chosen
 * background follows on its own (`useMapBackground`), and its absence is said
 * in a line, with a retry. Built once; everything else is updated in place.
 */
export function StationsMap({
  stations,
  tiers,
  selectedId,
  onSelect,
  accessibilityLabel,
}: StationsMapProps) {
  const { t } = useTranslation();
  const { colors, scheme } = useTheme();
  const twoFingers = t("stations.mapTwoFingers");
  const ctrlScroll = t("stations.mapScrollZoom", { key: "Ctrl" });
  const commandScroll = t("stations.mapScrollZoom", { key: "⌘" });
  const styleId = useMapPreferencesStore((state) => state.styleId);
  const hasStyleHydrated = useMapPreferencesStore((state) => state.hasHydrated);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [map, setMap] = useState<import("maplibre-gl").Map | null>(null);
  // The library did not load, or this browser cannot draw a map.
  const [hasFailed, setHasFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const background = useMapBackground(hasStyleHydrated ? map : null, styleId, scheme);

  const data = useMemo(
    () => toFeatureCollection(stations, tiers, selectedId),
    [stations, tiers, selectedId],
  );
  // What the map's own event handlers need, always the latest.
  const latest = useRef<Latest>({ stations, onSelect, colors, scheme, data });
  useEffect(() => {
    latest.current = { stations, onSelect, colors, scheme, data };
  }, [stations, onSelect, colors, scheme, data]);
  useEffect(() => {
    const source = map?.getSource(SOURCE_ID) as
      { setData?: (next: unknown) => void } | undefined;
    source?.setData?.(data);
  }, [map, data]);

  useEffect(() => {
    let cancelled = false;
    let created: import("maplibre-gl").Map | null = null;
    loadMapLibre()
      .then((library) => {
        if (cancelled || !containerRef.current) return;
        created = createStationMap(library, containerRef.current, latest, {
          "CooperativeGesturesHandler.MobileHelpText": twoFingers,
          "CooperativeGesturesHandler.WindowsHelpText": ctrlScroll,
          "CooperativeGesturesHandler.MacHelpText": commandScroll,
        });
        setMap(created);
      })
      .catch(() => {
        if (!cancelled) setHasFailed(true);
      });
    return () => {
      cancelled = true;
      setMap(null);
      created?.remove();
    };
  }, [attempt, twoFingers, ctrlScroll, commandScroll]);

  const retryAll = useCallback(() => {
    setHasFailed(false);
    setAttempt((n) => n + 1);
  }, []);

  return (
    <View
      style={[styles.container, { borderColor: colors.border.subtle, direction: "ltr" }]}
    >
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={accessibilityLabel}
        style={StyleSheet.absoluteFill}
      >
        <div ref={containerRef} style={{ width: "100%", height: "100%" }} />
      </View>
      <MapBackgroundNote
        status={hasFailed ? "failed" : background.status}
        onRetry={hasFailed ? retryAll : background.retry}
        topPx={8}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: "100%",
    height: HEIGHT,
    borderRadius: 12,
    borderWidth: 1,
    overflow: "hidden",
  },
});
