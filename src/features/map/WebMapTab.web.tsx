import "maplibre-gl/dist/maplibre-gl.css";

import { useFocusEffect } from "expo-router";
import type {
  GeoJSONSource,
  Map as MapLibreMap,
  Marker as MapLibreMarker,
} from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Ionicons from "@expo/vector-icons/Ionicons";

import {
  formatMagnitudeValue,
  REGION_BBOX,
  REGION_FEED_WINDOW_DAYS,
  useRegionEvents,
  useWorldEvents,
  WORLD_FEED_WINDOW_DAYS,
  type Event,
} from "@/features/events";
import { useHiddenEarthquakes, withoutHidden } from "@/features/home-extras";
import { parseKurdishPlaces, placeLine, type KurdishPlace } from "@/features/geo";
import {
  buildMergedOwnLabelFeatureCollection,
  buildOwnLabelsLayer,
  buildOwnLabelsSource,
  buildPlainMapStyle,
  buildRegionMarkers,
  buildTerrainDemSource,
  buildTerrainHillshadeLayer,
  computeDateBoundsMs,
  computeMagnitudeBounds,
  DEFAULT_MAP_SCOPE,
  EventPreviewSheet,
  filterEventsByMagnitudeAndDate,
  findHillshadeBeforeLayerId,
  findNameLabelLayerIds,
  hexToRgba,
  homeBbox,
  isCompactMapControlsWidth,
  KURDISH_PLACES_CORE,
  MAP_FIT_BOUNDS_PADDING_PX,
  MAP_RTL_TEXT_PLUGIN_URL,
  MAP_WORKER_URL,
  MapFilterPanel,
  markerHitSizePx,
  MapStylePicker,
  activeOverlayIds,
  applyMapOverlay,
  applyMapOverlays,
  describeOverlayFeature,
  isPlainMapStyle,
  MapBackgroundNote,
  MapOverlayInfoCard,
  MapOverlayLegend,
  OVERLAY_TAP_LAYER_IDS,
  type MapLayerId,
  type MapOverlayState,
  type OverlayInfo,
  type OverlayLayerId,
  MapTilerAttributionLogo,
  nameTextField,
  OLDER_PIN_OPACITY,
  openDateSelection,
  openMagnitudeSelection,
  OWN_LABELS_DEFAULT_FONT,
  OWN_LABELS_SOURCE_ID,
  regionBboxToLngLatBounds,
  resolveDateSelection,
  resolveMagnitudeSelection,
  ScopeToggle,
  selectedPinOffsetPx,
  SHEET_PEEK_HEIGHT_FRACTION,
  shouldRequestRTLTextPlugin,
  styleHasRasterDemSource,
  TERRAIN_DEM_SOURCE_ID,
  useEventSheetController,
  useMapBackground,
  useMapPreferencesStore,
  useReducedMotionPreference,
  WORLD_VIEW_BBOX,
  type DateSelection,
  type EventPreviewSheetHandle,
  type MagnitudeSelection,
  type MapScope,
  type MapStyleCatalogId,
} from "@/features/map";
import { useUserDistanceAnchor } from "@/features/location/use-user-distance-anchor";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";

/** The map's own row of controls: 44 px buttons. */
const MAP_CONTROLS_ROW_PX = 44;

/** Max on-screen movement (px) between `pointerdown` and `pointerup` on a
 * marker's hit element that still counts as a TAP rather than the start of
 * a map pan/drag gesture that happened to begin on top of a marker —
 * mirrors MapLibre's own default camera `clickTolerance` (3px, its
 * `Map` constructor option) with a little more give for touch, since a
 * finger's contact point drifts more between down and up than a mouse
 * cursor does even during a stationary tap. See the marker-activation
 * block below (marker-build effect) for why this is the primary tap
 * detection at all, instead of the browser's native `click` event. */
const MARKER_TAP_TOLERANCE_PX = 8;

/**
 * Lazily loads the tier-3 (village/hamlet) Kurdish-places dataset — by far
 * the largest slice of `@/features/geo/data/kurdish-places-villages.json`
 * (own-labels.ts's module doc comment) — via a dynamic `import()`, the same
 * "not paid for until the Map tab is actually opened" pattern this file
 * already uses for `maplibre-gl` itself just below. A module-scope
 * singleton promise: the underlying `import()` only ever runs once per app
 * session (subsequent calls, e.g. a later locale/style switch, resolve
 * from the already-settled promise instantly) — Metro's own module cache
 * would make a second `import()` of the same specifier resolve instantly
 * anyway, but caching the promise itself also avoids a second
 * `parseKurdishPlaces` zod pass over ~5,600 records for no reason.
 *
 * Handles both possible resolved-module shapes defensively: Jest (via
 * `babel-plugin-dynamic-import-node`, see babel.config.js) resolves a
 * dynamic `import()` of a `.json` file to the bare parsed array (CJS
 * `require` semantics), while Metro's real ESM-interop dynamic import
 * resolves to a module namespace object whose `.default` is that same
 * array — `Array.isArray` distinguishes the two without needing separate
 * test-only vs. production code paths.
 */
let kurdishVillagesPromise: Promise<KurdishPlace[]> | null = null;
function loadKurdishVillagePlaces(): Promise<KurdishPlace[]> {
  kurdishVillagesPromise ??=
    import("@/features/geo/data/kurdish-places-villages.json").then((mod: unknown) => {
      const raw = Array.isArray(mod) ? mod : (mod as { default?: unknown }).default;
      return parseKurdishPlaces(raw);
    });
  return kurdishVillagesPromise;
}

/**
 * Requests MapLibre's RTL text-shaping plugin — MUST run before `new
 * maplibre.Map(...)` (same ordering requirement as `setWorkerUrl` just
 * above it; the map/its workers read plugin state at construction/tile-parse
 * time). Guarded by `shouldRequestRTLTextPlugin` so re-running the creation
 * effect (screen remount, or the MapTiler→OpenFreeMap runtime fallback
 * recreating the map instance) never calls `setRTLTextPlugin` a second
 * time — see `rtl-plugin.ts`'s doc comment for why that would otherwise
 * throw. `lazy: true`: the plugin script itself (`MAP_RTL_TEXT_PLUGIN_URL`)
 * is only fetched once the map actually encounters RTL text, so a session
 * that never switches to `ckb`/`ar` never pays that download
 * (panic-time/low-bandwidth priority). Fire-and-forget with a swallowed
 * `.catch` — a failed plugin fetch (offline, blocked request) should degrade
 * to unshaped Arabic-script labels, not crash the map.
 */
function ensureRTLTextPluginLoaded(maplibre: typeof import("maplibre-gl")): void {
  if (shouldRequestRTLTextPlugin(maplibre.getRTLTextPluginStatus())) {
    maplibre.setRTLTextPlugin(MAP_RTL_TEXT_PLUGIN_URL, true).catch(() => {
      // Swallowed: see doc comment above. `getRTLTextPluginStatus()` moves
      // to `"error"` on its own, nothing here needs to react further.
    });
  }
}

/** Reads the FIRST cached name-label layer's `text-font` off the live map
 * (falls back to `OWN_LABELS_DEFAULT_FONT` if the style had no name-label
 * layer at all) — see `own-labels.ts`'s `buildOwnLabelsLayer` doc comment
 * for why our own labels borrow the ACTIVE style's own font stack rather
 * than a hardcoded one (glyph-availability correctness across providers). */
function resolveOwnLabelsFont(
  map: MapLibreMap,
  nameLabelLayerIds: readonly string[],
): readonly string[] {
  const [firstLayerId] = nameLabelLayerIds;
  if (!firstLayerId) {
    return OWN_LABELS_DEFAULT_FONT;
  }
  const font = map.getLayoutProperty(firstLayerId, "text-font");
  return Array.isArray(font) ? (font as string[]) : OWN_LABELS_DEFAULT_FONT;
}

/**
 * Populates `hillshade`/label localization/own-labels for a freshly-loaded
 * map — called for every style that finishes loading, the plain ground the
 * map starts on included (which gets our labels and layers, no hillshade).
 *
 * Terrain: skipped when the active style already ships its own
 * `raster-dem` source (MapTiler's outdoor styles do —
 * `styleHasRasterDemSource`'s doc comment).
 *
 * Basemap label localization: caches each name-labeling symbol layer's
 * ORIGINAL `text-field` into `originalTextFields` (keyed by layer id) so
 * `applyLocaleLabels` below can restore it exactly when the active locale
 * later switches back to a non-Arabic-script one, rather than trying to
 * reconstruct it.
 *
 * Own Kurdistan-city labels (`own-labels.ts`): added as a GeoJSON source +
 * symbol layer, appended LAST (no `beforeId`) so the layer sits above every
 * basemap layer — see `own-labels.ts`'s module doc comment for why that
 * ordering is what suppresses the basemap's own duplicate labels for the
 * same cities, via MapLibre's cross-layer collision index, with no basemap
 * style edits needed. Built with `locale` already applied (not the
 * default), so there's no flash of the wrong language before the
 * locale-reactive effect further down would otherwise correct it.
 *
 * Plain module-scope wiring (not a hook) — every actual decision it makes
 * (which layer to insert before, whether a DEM source already exists, which
 * layers are name labels, which cities/labels to draw) is delegated to the
 * pure, independently-tested helpers from `@/features/map`; this function
 * is just the MapLibre-API glue, exercised by the `map-web-*.test.tsx`
 * integration tests via the mocked `maplibre-gl` module (same split as the
 * marker-building loop further down this file).
 */
function primeTerrainAndLabelCache(
  map: MapLibreMap,
  scheme: "light" | "dark",
  locale: string,
  originalTextFields: Map<string, unknown>,
  kurdishPlaces: readonly KurdishPlace[],
  overlays: MapOverlayState,
): void {
  const style = map.getStyle();
  if (!style) {
    return;
  }
  // Layers panel overlays (layer-registry.ts) are wiped by a style swap
  // like everything else we add, so they are re-applied here with the rest.
  applyMapOverlays(map, overlays, scheme);

  if (!isPlainMapStyle(style) && !styleHasRasterDemSource(style.sources)) {
    map.addSource(TERRAIN_DEM_SOURCE_ID, buildTerrainDemSource());
    const beforeId = findHillshadeBeforeLayerId(style.layers ?? []);
    map.addLayer(buildTerrainHillshadeLayer(scheme), beforeId);
  }

  originalTextFields.clear();
  const nameLabelLayerIds = findNameLabelLayerIds(style.layers ?? []);
  for (const layerId of nameLabelLayerIds) {
    originalTextFields.set(layerId, map.getLayoutProperty(layerId, "text-field"));
  }

  const ownLabelsFont = resolveOwnLabelsFont(map, nameLabelLayerIds);
  map.addSource(
    OWN_LABELS_SOURCE_ID,
    buildOwnLabelsSource(
      buildMergedOwnLabelFeatureCollection(locale, REGION_BBOX, undefined, kurdishPlaces),
    ),
  );
  map.addLayer(buildOwnLabelsLayer(scheme, ownLabelsFont));
}

/**
 * `Map.setLayoutProperty`'s TS overload constrains `"text-field"`'s value to
 * MapLibre's own `DataDrivenPropertyValueSpecification<Formatted>` type; the
 * values handled here are always either a hand-built expression
 * (`nameTextField`) or a style's own pre-existing text-field
 * expression read back via `getLayoutProperty` moments earlier — both are
 * valid MapLibre expression JSON at runtime, just not something TS can prove
 * from an `unknown`-typed cache value without an explicit assertion. One
 * narrow, documented cast here beats sprinkling `as` at every call site.
 */
function setTextField(map: MapLibreMap, layerId: string, value: unknown): void {
  (map.setLayoutProperty as (id: string, name: "text-field", value: unknown) => void)(
    layerId,
    "text-field",
    value,
  );
}

/** Applies the place names of the reader's script on every cached
 * name-labeling layer for the given locale — the single place both the
 * initial load and later locale switches funnel through, so the two never
 * drift out of sync. */
function applyLocaleLabels(
  map: MapLibreMap,
  locale: string,
  originalTextFields: Map<string, unknown>,
): void {
  originalTextFields.forEach((originalTextField, layerId) => {
    setTextField(map, layerId, nameTextField(locale, originalTextField));
  });
}

/** Rebuilds the own-labels source's GeoJSON data from whatever's currently
 * in `kurdishPlacesRef` (core-only, or core+villages once the lazy load
 * has resolved) for `locale`, and pushes it into the live map via
 * `GeoJSONSource.setData` — the single place both the villages-resolved
 * callback and the locale-switch effect below push a refresh through, so
 * the two can never build the merged collection differently. No-ops
 * quietly if `map` is `null` or the source isn't there yet (map torn
 * down/not yet loaded) rather than throwing from an async callback. */
function refreshOwnLabelsSource(
  map: MapLibreMap | null,
  locale: string,
  kurdishPlaces: readonly KurdishPlace[],
): void {
  const ownLabelsSource = map?.getSource(OWN_LABELS_SOURCE_ID) as
    GeoJSONSource | undefined;
  ownLabelsSource?.setData(
    buildMergedOwnLabelFeatureCollection(locale, REGION_BBOX, undefined, kurdishPlaces),
  );
}

/**
 * Tracks whether the map's floating filter/style controls should render
 * compact (Problem 1) — a plain `window.innerWidth` + `resize`-listener
 * hook rather than React Native's own `useWindowDimensions`: this whole
 * file is already web-only (Metro never bundles it for native, per this
 * file's own top-of-file doc comment), so reading `window` directly here
 * costs nothing platform-wise and keeps the test-facing surface a plain DOM
 * global a `jsdom` test can set/dispatch against directly, with no extra
 * RN-Web dimensions-event mock to maintain. The actual threshold decision
 * (`isCompactMapControlsWidth`) is the pure, independently-tested half —
 * see `responsive.ts`.
 */
function useIsCompactMapControls(): boolean {
  const [isCompact, setIsCompact] = useState(() =>
    isCompactMapControlsWidth(window.innerWidth),
  );
  useEffect(() => {
    function handleResize(): void {
      setIsCompact(isCompactMapControlsWidth(window.innerWidth));
    }
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);
  return isCompact;
}

/**
 * Web Map tab — the real interactive map (brief: "web-first... the
 * deployed web build (now at app.bumelerze.com) is the primary live
 * channel; the native MapLibre module waits for the dev-build workflow").
 *
 * Metro-only file: this `.web.tsx` platform-extension sibling of `map.tsx`
 * is the *only* module in the app that imports `maplibre-gl` — Metro's
 * platform resolver never even considers this file (or anything it
 * imports) when bundling for iOS/Android, so the dependency and its CSS
 * never reach a native bundle by construction, not just by a runtime
 * `Platform.OS` check. `maplibre-gl` itself is still loaded lazily via a
 * dynamic `import()` below (not a static top-of-file import) so its ~large
 * JS chunk only downloads once this tab is actually focused
 * (panic-time/low-bandwidth: never paid for by someone who never opens the
 * Map tab).
 *
 * Content: halo+core markers for the already-loaded region feed
 * (`useRegionEvents` — no new fetching), sized/colored by magnitude, tap →
 * a preview sheet over the map. Every event in the filtered set renders as
 * its own marker at every zoom — overlap at low zoom is an accepted trade
 * (clustering was tried and removed: two rounds of tap-through bugs traced
 * to it, and the owner's explicit call afterward was that a badge that
 * hides which events it stands for isn't worth the tidiness). No shakemap
 * overlay, felt cells, or fault lines yet (follow-up waves).
 */
export default function MapScreenWeb() {
  const { t, i18n } = useTranslation();
  const { colors, scheme, spacing, typography } = useTheme();
  const insets = useSafeAreaInsets();

  const regionFeed = useRegionEvents();
  const { events: regionEvents, dataUpdatedAt: regionDataUpdatedAt } = regionFeed;
  const worldFeed = useWorldEvents();
  const { events: worldEvents, dataUpdatedAt: worldDataUpdatedAt } = worldFeed;
  const hiddenEarthquakes = useHiddenEarthquakes();

  // Event-preview sheet (map-UX wave: "the map doesn't close fully, but a
  // slider type thing opens") — `eventSheet` is the sheet's own state
  // machine (`event-sheet.ts`, independently tested), `sheetRef` is how the
  // MAP's own "click the background to dismiss" handler (registered once,
  // inside the map-creation effect below, which never re-runs on a
  // selection change) reaches the sheet's ANIMATED close path — see that
  // handler's own doc comment.
  const eventSheet = useEventSheetController();
  // Destructured out for the marker-build effect's own dependency array
  // below — `eventSheet` itself is a fresh object every render (its own
  // doc comment explains why: `content`/`detent` need to be read live), but
  // `select` is individually stable (`useEventSheetController`'s own
  // `useCallback`), so depending on THIS instead of `eventSheet.select`
  // lets `react-hooks/exhaustive-deps` see that stability directly, rather
  // than defeating the effect's whole "only rebuild markers when the data
  // actually changes" purpose by depending on the ever-changing whole
  // object.
  const selectEvent = eventSheet.select;
  const sheetRef = useRef<EventPreviewSheetHandle>(null);
  const prefersReducedMotion = useReducedMotionPreference();

  // Persisted basemap style pick (the August 2026 update plan §4.3/Part 3:
  // "Persist his choice locally so it survives reloads") — selectors, not
  // the whole store, matching this app's established zustand-consumption
  // convention (`usePrefsStore` call sites elsewhere).
  const styleId = useMapPreferencesStore((state) => state.styleId);
  const setStyleId = useMapPreferencesStore((state) => state.setStyleId);
  const overlays = useMapPreferencesStore((state) => state.overlays);
  const setOverlay = useMapPreferencesStore((state) => state.setOverlay);
  const hasStyleHydrated = useMapPreferencesStore((state) => state.hasHydrated);

  // Kurdistan/World scope (§4.1) — Kurdistan default (region-first
  // principle, D11/D26). Switching scope also resets any active
  // magnitude/date filter selection back to "full range" (below) so a
  // filter narrowed against one scope's data never silently misapplies to
  // the other scope's very different natural distribution (World is
  // M4.5+/7 days; Kurdistan is the full region pool).
  const [scope, setScope] = useState<MapScope>(DEFAULT_MAP_SCOPE);
  // "Home" (owner, 2026-09-27): frame the reader's own area when a location
  // fix is ALREADY available, otherwise the Kurdistan region exactly as
  // before. `useUserDistanceAnchor` is read-only — it never prompts — so
  // this can never surprise anyone with a permission dialog.
  const userAnchor = useUserDistanceAnchor();
  const { hasFix: hasUserFix, lat: userLat, lon: userLon } = userAnchor;
  const homeBounds = useMemo(
    () =>
      regionBboxToLngLatBounds(
        homeBbox(
          hasUserFix && userLat !== null && userLon !== null
            ? { lat: userLat, lon: userLon }
            : null,
        ),
      ),
    [hasUserFix, userLat, userLon],
  );
  // Earthquakes Bumelerze hid for everyone (migration 0085) get no marker.
  const scopedEvents = useMemo(
    () =>
      withoutHidden(scope === "world" ? worldEvents : regionEvents, hiddenEarthquakes),
    [scope, worldEvents, regionEvents, hiddenEarthquakes],
  );
  // React Query's own fetch-success timestamp for whichever feed is active
  // — used below as the date filter's "now" edge INSTEAD OF a plain
  // `Date.now()` read (see `dateBounds`'s comment for why that would be a
  // real bug here, not just a style nit).
  const scopedDataUpdatedAt =
    scope === "world" ? worldDataUpdatedAt : regionDataUpdatedAt;

  // Magnitude/date filters (§4.4) — `null` means "no custom selection yet,
  // use the scope's current full bounds" (computed below), so the filter
  // never hides anything until the user actually drags a handle. An end that
  // was not moved stays open and keeps following the feed (`filters.ts`).
  const [magnitudeRange, setMagnitudeRange] = useState<MagnitudeSelection | null>(null);
  const [dateRange, setDateRange] = useState<DateSelection | null>(null);

  // Which of the filter/style floating controls is currently open — a
  // single piece of state (not two independent booleans) is what makes
  // "one open at a time" true by construction: opening one can only ever
  // mean setting this to that control's id, which necessarily stops being
  // the OTHER control's id (Problem 1: "tapping ... another control closes
  // the open one"). `isCompactControls` (below) decides whether each
  // control RENDERS this state as a floating popover-from-icon or today's
  // always-expanded inline bar; the exclusivity itself applies at every
  // width, not just the compact one.
  type MapControlId = "filters" | "style";
  const [openControl, setOpenControl] = useState<MapControlId | null>(null);
  // A tapped fault or past earthquake (Layers panel context layers).
  const [overlayInfo, setOverlayInfo] = useState<OverlayInfo | null>(null);
  const closeOpenControl = useCallback(() => setOpenControl(null), []);
  const toggleControl = useCallback((id: MapControlId) => {
    setOpenControl((current) => (current === id ? null : id));
  }, []);
  const isCompactControls = useIsCompactMapControls();

  const handleScopeChange = useCallback((nextScope: MapScope) => {
    setScope(nextScope);
    setMagnitudeRange(null);
    setDateRange(null);
  }, []);

  const handleResetFilters = useCallback(() => {
    setMagnitudeRange(null);
    setDateRange(null);
  }, []);

  // Keyboard dismissal: Escape closes whichever control popover is open —
  // the backdrop below covers pointer/touch "tap elsewhere"; this covers
  // keyboard users who never touch the map surface at all.
  useEffect(() => {
    if (!openControl) {
      return;
    }
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        setOpenControl(null);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [openControl]);

  // Recomputed whenever the scoped event pool changes (a new 60s poll, or a
  // scope switch) — deliberately NOT frozen at scope-switch time, so the
  // date bound's "now" edge and the magnitude bound both keep tracking
  // fresh data for an untouched (`null`) selection. An explicit user
  // selection (non-null) is unaffected by this recompute; only
  // `handleScopeChange`/`handleResetFilters` above clear it.
  const magnitudeBounds = useMemo(
    () => computeMagnitudeBounds(scopedEvents),
    [scopedEvents],
  );
  // "Now" for the date filter's upper bound — deliberately `scopedDataUpdatedAt`
  // (React Query's own last-successful-fetch timestamp for the active feed),
  // NOT a plain `Date.now()` read in the render body. Unlike
  // `EventListScreen.tsx`'s own `now` (fine there — it only feeds JSX text
  // directly), this value feeds `dateBounds`'s `useMemo` dependency array
  // below, which itself feeds `filteredEvents` and the marker-rebuild
  // effect: a render-time value that differs on literally every render
  // (even ones caused by something unrelated, like toggling the style
  // panel) would defeat that memoization entirely and rebuild every marker
  // on every unrelated re-render — confirmed the hard way while building
  // this (`map-web-filters.test.tsx`'s early failures traced to exactly
  // this). `dataUpdatedAt` only actually changes when the feed genuinely
  // refetches (each ~60s poll, or a scope switch reading the other feed's
  // value), which is also the semantically correct "now" for a
  // just-fetched dataset — and it's a plain number already sitting in
  // React Query's state, not an impure call at all.
  const dateBounds = useMemo(
    () => computeDateBoundsMs(scopedEvents, scopedDataUpdatedAt),
    [scopedEvents, scopedDataUpdatedAt],
  );
  const effectiveMagnitudeRange = useMemo(
    () => resolveMagnitudeSelection(magnitudeRange, magnitudeBounds),
    [magnitudeRange, magnitudeBounds],
  );
  const effectiveDateRange = useMemo(
    () => resolveDateSelection(dateRange, dateBounds),
    [dateRange, dateBounds],
  );

  const filteredEvents = useMemo(
    () =>
      filterEventsByMagnitudeAndDate(
        scopedEvents,
        effectiveMagnitudeRange,
        effectiveDateRange,
      ),
    [scopedEvents, effectiveMagnitudeRange, effectiveDateRange],
  );

  // Same "closure captured a value at effect-setup time, but needs the
  // LATEST one when an async callback actually resolves" concern as
  // everywhere in this file: the map's own handlers are registered once and run
  // whenever a style or the village names arrive.
  const i18nRef = useRef(i18n);
  const schemeRef = useRef(scheme);
  useEffect(() => {
    i18nRef.current = i18n;
    schemeRef.current = scheme;
  }, [i18n, scheme]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef<MapLibreMarker[]>([]);
  // The map library, once its chunk has arrived, and the live map as state
  // (`mapRef` is its twin for handlers).
  const [library, setLibrary] = useState<typeof import("maplibre-gl") | null>(null);
  const [liveMap, setLiveMap] = useState<MapLibreMap | null>(null);
  const background = useMapBackground(liveMap, styleId, scheme);
  // Set once the reader has moved the map or opened an earthquake: from then
  // on a location that arrives late no longer moves the view.
  const readerMovedMapRef = useRef(false);
  // The tapped pin, while the map should keep it clear of the sheet, and how
  // tall that sheet was last measured to be.
  const selectedPinRef = useRef<[number, number] | null>(null);
  const sheetRestHeightRef = useRef<number | null>(null);
  // Layer id → ORIGINAL `text-field` expression, cached once per map
  // style right after it loads (`primeTerrainAndLabelCache`) so later
  // locale switches (`applyLocaleLabels`) can restore the non-Arabic-script
  // default exactly instead of reconstructing it.
  const originalTextFieldsRef = useRef<Map<string, unknown>>(new Map());
  // Kurdish-places dataset currently available to the own-labels layer —
  // starts at `KURDISH_PLACES_CORE` (small, always bundled, tier 1-2 only)
  // and grows to include the lazily-`import()`ed tier-3 village dataset
  // once `loadKurdishVillagePlaces` resolves (the style handler below).
  // Read by every own-labels (re)build (initial load, locale switch, style
  // swap) so villages show up in whichever of those happens to run first
  // AFTER the lazy load resolves, without a separate dedicated effect.
  const kurdishPlacesRef = useRef<readonly KurdishPlace[]>(KURDISH_PLACES_CORE);

  const [isFocused, setIsFocused] = useState(false);
  const [hasBeenFocused, setHasBeenFocused] = useState(false);
  // "ready" = the map exists and takes pins; its background is a separate
  // matter (`background.status`).
  const [hasFailed, setHasFailed] = useState(false);
  const loadState = liveMap ? "ready" : hasFailed ? "error" : "loading";
  const [retryTick, setRetryTick] = useState(0);

  // "Map loads lazily when the tab is focused" (brief).
  useFocusEffect(
    useCallback(() => {
      setIsFocused(true);
      setHasBeenFocused(true);
      return () => setIsFocused(false);
    }, []),
  );

  // Fetches the map library the first time the tab is opened. Leaving the
  // tab does not cancel it: that used to leave "Loading map…" there for good
  // (map review, 2026-12-26).
  useEffect(() => {
    if (!hasBeenFocused || !hasStyleHydrated) {
      return;
    }
    let cancelled = false;
    import("maplibre-gl")
      .then((module) => {
        if (!cancelled) setLibrary(module);
      })
      .catch(() => {
        if (!cancelled) setHasFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [hasBeenFocused, hasStyleHydrated, retryTick]);

  // Creates the map once, on its plain ground, as soon as the library is
  // there and the tab is on screen (a hidden container has no size to frame
  // the region in). The background follows on its own (`useMapBackground`).
  useEffect(() => {
    if (!library || !isFocused || mapRef.current || !containerRef.current) {
      return;
    }
    const maplibre = library;
    try {
      // Must run before `new maplibre.Map(...)` below — the map reads the
      // worker URL once, at construction, when it spins up its worker pool.
      // See MAP_WORKER_URL's doc comment (config.ts) for why this is required
      // at all (maplibre-gl 6.x + Metro's web bundler).
      maplibre.setWorkerUrl(MAP_WORKER_URL);
      // Also before map construction — see `ensureRTLTextPluginLoaded`'s doc
      // comment.
      ensureRTLTextPluginLoaded(maplibre);

      // 44 pt MapLibre controls on this map (review A-9/B-12) — the rules are
      // scoped to the container's class, see MAP_TOUCH_CONTROLS_CSS.
      ensureMapTouchControlStyles();

      const map = new maplibre.Map({
        container: containerRef.current,
        style: buildPlainMapStyle(schemeRef.current),
        bounds: regionBboxToLngLatBounds(REGION_BBOX),
        fitBoundsOptions: { padding: MAP_FIT_BOUNDS_PADDING_PX },
        attributionControl: false,
      });
      mapRef.current = map;
      // No `customAttribution` — every active source's own attribution is
      // collected by MapLibre automatically; adding a hand-typed copy on top
      // duplicated it on screen (config.ts's doc comment above
      // `MAP_WORKER_URL`). `compact: true` (owner, 2026-09-27: "too many text
      // references") makes it MapLibre's own (i) button that expands on tap,
      // the form OpenStreetMap's guidelines accept on small screens; the
      // credit text is never removed. MapTiler's logo requirement is separate
      // (`MapTilerAttributionLogo`).
      map.addControl(new maplibre.AttributionControl({ compact: true }));
      // MapLibre opens that control by itself when the first credit arrives,
      // unless it is already in its compact form: so it starts in it.
      map
        .getContainer?.()
        ?.querySelector?.("details.maplibregl-ctrl-attrib")
        ?.classList.add("maplibregl-compact");
      // "clicking the map background should dismiss it" (event-preview sheet
      // wave) — a map-WIDE "click" listener, a property of the Map object's
      // own event system, so it keeps working across background changes.
      //
      // maplibre-gl appends every DOM `Marker` element INSIDE
      // `map.getCanvasContainer()` — the SAME element its own
      // `MapEventHandler` listens on for the native "click" THIS handler is
      // built from, with no target filtering. Left alone, a marker's own
      // click would bubble straight into this handler and immediately
      // re-close the sheet it just opened — the marker-build effect's
      // activation handler below calls `event.stopPropagation()` so a marker
      // tap never reaches here. `sheetRef.current` is only non-null while the
      // sheet is mounted (open), so this is a safe no-op the rest of the
      // time; it goes through the animated `requestClose()` path rather than
      // clearing the selection directly (`EventPreviewSheetHandle`).
      map.on("click", (event?: { point?: { x: number; y: number } }) => {
        sheetRef.current?.requestClose();
        // A tap on a context layer (fault, past earthquake) opens its card;
        // a tap anywhere else closes it. Marker taps never get here.
        const point = event?.point;
        if (!point || typeof map.queryRenderedFeatures !== "function") {
          setOverlayInfo(null);
          return;
        }
        const layers = OVERLAY_TAP_LAYER_IDS.filter(
          (id) => map.getLayer(id) !== undefined,
        );
        const hit =
          layers.length > 0
            ? map.queryRenderedFeatures([point.x, point.y], { layers })
            : [];
        const first = hit[0];
        setOverlayInfo(
          first ? describeOverlayFeature(first.layer.id, first.properties) : null,
        );
      });
      // Only the reader's own movements carry an original event.
      map.on("movestart", (event?: { originalEvent?: unknown }) => {
        if (!event?.originalEvent) return;
        readerMovedMapRef.current = true;
        selectedPinRef.current = null;
      });
      // Every style that finishes loading (the plain ground, then each
      // background) starts without our own labels and layers: put them back.
      map.on("style.load", () => {
        const locale = i18nRef.current.language;
        primeTerrainAndLabelCache(
          map,
          schemeRef.current,
          locale,
          originalTextFieldsRef.current,
          kurdishPlacesRef.current,
          useMapPreferencesStore.getState().overlays,
        );
        applyLocaleLabels(map, locale, originalTextFieldsRef.current);

        // The village names (tier 3) come last: only under a real background,
        // so they never compete with it for a weak connection. A failed load
        // leaves the map exactly as usable as without villages.
        const style = map.getStyle();
        if (
          !style ||
          isPlainMapStyle(style) ||
          kurdishPlacesRef.current !== KURDISH_PLACES_CORE
        ) {
          return;
        }
        loadKurdishVillagePlaces()
          .then((villages) => {
            if (mapRef.current !== map) return;
            kurdishPlacesRef.current = [...KURDISH_PLACES_CORE, ...villages];
            refreshOwnLabelsSource(
              map,
              i18nRef.current.language,
              kurdishPlacesRef.current,
            );
          })
          .catch(() => {});
      });
      setLiveMap(map);
    } catch {
      // No WebGL on this device, for example: nothing can be drawn at all.
      setHasFailed(true);
    }
  }, [library, isFocused]);

  const tearDownMap = useCallback(() => {
    markersRef.current.forEach((marker) => marker.remove());
    markersRef.current = [];
    mapRef.current?.remove();
    mapRef.current = null;
  }, []);
  useEffect(() => tearDownMap, [tearDownMap]);

  // Only for a map that could not start at all; a missing background has its
  // own, smaller retry (`background.retry`).
  const handleRetry = useCallback(() => {
    tearDownMap();
    setLiveMap(null);
    setLibrary(null);
    setHasFailed(false);
    setRetryTick((tick) => tick + 1);
  }, [tearDownMap]);

  // Re-applies label localization whenever the active locale changes, using
  // the ORIGINAL text-field cache `primeTerrainAndLabelCache` populated at
  // load time — the one place a locale switch (ckb/ar ⇄ kmr/en) actually
  // takes effect on an already-showing map, mirroring how a style-provider
  // change would be handled (re-set the affected layout property) rather
  // than reloading the whole style. Also refreshes the own-labels source's
  // GeoJSON data via `refreshOwnLabelsSource` (`GeoJSONSource.setData`, NOT
  // `setLayoutProperty` — our layer's `text-field` is the static
  // `["get","label"]` expression; what changes per locale is each
  // feature's `label` PROPERTY VALUE) so gazetteer AND Kurdish-places
  // labels switch language too, not just the basemap's own name fields —
  // `kurdishPlacesRef.current` carries whichever of core-only/core+villages
  // is currently loaded, same as every other own-labels rebuild.
  useEffect(() => {
    const map = mapRef.current;
    // Between two styles there is nothing to relabel: the one arriving is
    // labelled in the current language by its own "style.load".
    if (loadState !== "ready" || !map?.getStyle()) {
      return;
    }
    applyLocaleLabels(map, i18n.language, originalTextFieldsRef.current);
    refreshOwnLabelsSource(map, i18n.language, kurdishPlacesRef.current);
  }, [loadState, i18n.language]);

  // Re-fits the viewport whenever the SCOPE actually changes (Kurdistan ⇄
  // World, §4.1) — guarded by `previousScopeRef` so this never re-fits on
  // every render, only on a genuine scope switch; the map's own initial
  // `bounds` constructor option already frames Kurdistan on first load, so
  // the very first "ready" transition (scope still at its initial value)
  // correctly does nothing here.
  const previousScopeRef = useRef<MapScope>(scope);
  const previousHomeBoundsRef = useRef(homeBounds);
  useEffect(() => {
    const map = mapRef.current;
    if (loadState !== "ready" || !map) {
      return;
    }
    const scopeChanged = previousScopeRef.current !== scope;
    // A location fix that arrives after first paint moves Home once, so a
    // reader who opened the map before the fix still lands on their area.
    // `homeBounds` is memoized on the fix itself, so identity is the signal.
    const homeMoved =
      scope === "kurdistan" && previousHomeBoundsRef.current !== homeBounds;
    previousScopeRef.current = scope;
    previousHomeBoundsRef.current = homeBounds;
    if (scopeChanged) {
      readerMovedMapRef.current = false;
    }
    // Never under the reader's hands: once they moved the map or opened an
    // earthquake, a late location changes nothing.
    if (!scopeChanged && (!homeMoved || readerMovedMapRef.current)) {
      return;
    }
    const bounds =
      scope === "world" ? regionBboxToLngLatBounds(WORLD_VIEW_BBOX) : homeBounds;
    map.fitBounds(bounds, { padding: MAP_FIT_BOUNDS_PADDING_PX });
  }, [scope, loadState, homeBounds]);

  // A style pick (§4.3/Part 3): `useMapBackground` puts it under the pins of
  // the same map. `retry` also gives MapTiler a new chance after a fallback,
  // and makes picking the current style again a retry.
  const retryBackground = background.retry;
  const handleStyleChange = useCallback(
    (nextStyleId: MapStyleCatalogId) => {
      setStyleId(nextStyleId);
      retryBackground();
    },
    [setStyleId, retryBackground],
  );

  // Persist the choice, then act on the live map directly. While a style is
  // still arriving there is nothing to add to: `applyMapOverlay` does nothing
  // then, and the "style.load" handler applies the latest choices.
  const handleToggleOverlay = useCallback(
    (id: MapLayerId, on: boolean) => {
      setOverlay(id, on);
      if (!on) setOverlayInfo(null);
      const map = mapRef.current;
      if (!map || id === "events") return;
      applyMapOverlay(map, id as OverlayLayerId, on, scheme);
    },
    [scheme, setOverlay],
  );

  // Moves the tapped pin into the strip that stays visible between the
  // controls and the sheet. Runs on the tap (with the last known sheet
  // height) and again if the sheet turns out to be a different height.
  const controlsHeightPx = spacing[3] * 2 + MAP_CONTROLS_ROW_PX;
  const keepSelectedPinVisible = useCallback(() => {
    const pin = selectedPinRef.current;
    if (!pin) return;
    const mapHeightPx = containerRef.current?.clientHeight ?? 0;
    mapRef.current?.easeTo({
      center: pin,
      offset: [
        0,
        selectedPinOffsetPx({
          mapHeightPx,
          controlsHeightPx,
          sheetHeightPx:
            sheetRestHeightRef.current ?? mapHeightPx * SHEET_PEEK_HEIGHT_FRACTION,
        }),
      ],
      duration: prefersReducedMotion ? 0 : 300,
    });
  }, [controlsHeightPx, prefersReducedMotion]);
  const handleSheetRestHeight = useCallback(
    (heightPx: number) => {
      if (sheetRestHeightRef.current === heightPx) return;
      sheetRestHeightRef.current = heightPx;
      keepSelectedPinVisible();
    },
    [keepSelectedPinVisible],
  );
  const dismissSheet = eventSheet.dismiss;
  const handleSheetDismiss = useCallback(() => {
    selectedPinRef.current = null;
    dismissSheet();
  }, [dismissSheet]);

  // Rebuilds the marker layer whenever the map becomes ready, the active
  // scope/filters change, or the underlying feed refetches (every 60s while
  // foregrounded, queries.ts) — cheap at this event volume (region/world
  // pools are low hundreds at most). Unaffected by a basemap style swap
  // (`useMapBackground`): DOM markers are independent overlays untouched by
  // `setStyle`, so none of THIS effect's own deps change on a pure style pick.
  useEffect(() => {
    const map = mapRef.current;
    const maplibre = library;
    if (loadState !== "ready" || !map || !maplibre) {
      return;
    }

    markersRef.current.forEach((marker) => marker.remove());
    markersRef.current = [];

    const eventById = new Map<string, Event>(
      filteredEvents.map((event) => [event.id, event]),
    );

    // Every event in the filtered set is its own tappable DOM
    // `maplibregl.Marker` — clustering was removed (the owner's explicit
    // call: overlap at low zoom is an accepted trade, not a problem to
    // solve with grouping). Real DOM elements, not a GL layer, is what
    // preserves accessibility (role=button, keyboard activation, an
    // aria-label built from magnitude + place — `map-web-interaction.test.tsx`
    // covers this).
    const markers = buildRegionMarkers(filteredEvents, Date.now());
    for (const marker of markers) {
      const sourceEvent = eventById.get(marker.id);
      const magnitudeLabel = t("events.magnitudeA11yLabel", {
        value: formatMagnitudeValue(marker.magnitudeValue, i18n.language),
      });
      const placeText = sourceEvent ? placeLine(sourceEvent, i18n.language, t) : "";
      const label = [magnitudeLabel, placeText].filter(Boolean).join(". ");

      // Outer element: the tappable hit area (dot diameter + padding on
      // every side, "big touch targets... extra hit radius" per the
      // brief) — unchanged shape/attributes from before this change, so
      // every existing accessibility assertion against it still holds.
      const hitEl = document.createElement("div");
      const hitPx = markerHitSizePx(marker.diameterPx);
      hitEl.style.width = `${hitPx}px`;
      hitEl.style.height = `${hitPx}px`;
      hitEl.style.display = "flex";
      hitEl.style.alignItems = "center";
      hitEl.style.justifyContent = "center";
      hitEl.style.cursor = "pointer";
      if (marker.isOlder) hitEl.style.opacity = String(OLDER_PIN_OPACITY);
      // Newest on top; the page order stays the feed's (newest first) for
      // keyboards and screen readers.
      hitEl.style.zIndex = String(marker.stackOrder);
      hitEl.setAttribute("role", "button");
      hitEl.setAttribute("aria-label", label);
      hitEl.tabIndex = 0;

      // Visual quality pass (owner: "make it more stylish") — a
      // translucent-fill HALO at the full magnitude-scaled diameter, sized/
      // colored exactly as before, plus an opaque CORE at its center. When
      // several markers overlap, the halos blend softly instead of
      // stacking into a solid blob, while each core stays a crisp, fully-
      // opaque dot — still colored purely by `colors.magnitudeBand[tone]`
      // (`magnitudeTone`, never the EMS intensity ramp — the design language
      // §3.2), the same five-band ramp the event cards use so a marker and
      // its card never disagree about how big an earthquake was. The single most-recent event in the current set gets a
      // distinct outline in `colors.action.felt` (this app's existing
      // "urgent" accent, already reserved for the felt-report CTA/true
      // danger states — reused here, not a new color) plus a soft matching
      // glow, so "what just happened" reads at a glance.
      const toneColor = colors.magnitudeBand[marker.tone];
      const haloEl = document.createElement("div");
      haloEl.style.width = `${marker.diameterPx}px`;
      haloEl.style.height = `${marker.diameterPx}px`;
      haloEl.style.borderRadius = "50%";
      haloEl.style.display = "flex";
      haloEl.style.alignItems = "center";
      haloEl.style.justifyContent = "center";
      haloEl.style.backgroundColor = hexToRgba(toneColor, 0.32);
      haloEl.style.border = marker.isMostRecent
        ? `2.5px solid ${colors.action.felt}`
        : `1.5px solid ${colors.surface.raised}`;
      haloEl.style.boxShadow = marker.isMostRecent
        ? `0 0 0 4px ${hexToRgba(colors.action.felt, 0.22)}`
        : "0 1px 3px rgba(0, 0, 0, 0.35)";

      const coreDiameterPx = Math.max(6, Math.round(marker.diameterPx * 0.55));
      const coreEl = document.createElement("div");
      coreEl.style.width = `${coreDiameterPx}px`;
      coreEl.style.height = `${coreDiameterPx}px`;
      coreEl.style.borderRadius = "50%";
      coreEl.style.backgroundColor = toneColor;
      haloEl.appendChild(coreEl);
      hitEl.appendChild(haloEl);

      // Tapping a marker RAISES THE PREVIEW SHEET (map-UX wave: "the map
      // doesn't close fully, but a slider type thing opens") instead of
      // navigating straight to `/event/[id]` — reaching the full event is
      // the SHEET's own job (its "open full event" action / dragging past
      // its largest detent), not the marker's. `sourceEvent` is always
      // resolved above from this same render pass's `eventById` map, so
      // there's nothing left to push a route for here.
      const activate = () => {
        if (!sourceEvent) {
          return;
        }
        selectEvent(sourceEvent);
        // The camera now follows the picked earthquake, not the framing.
        readerMovedMapRef.current = true;
        selectedPinRef.current = [marker.lon, marker.lat];
        keepSelectedPinVisible();
      };

      // Selection is driven from POINTER events (`pointerdown`/`pointerup`),
      // NOT the browser's native `click` — the actual, source-verified
      // mechanism behind repeated "tap does nothing" reports on real
      // phones: maplibre-gl appends every DOM `Marker` element INSIDE
      // `map.getCanvasContainer()`, the very element its own single-finger
      // pan handler (`TouchPanHandler.touchmove`, read directly out of the
      // installed maplibre-gl 6.4.0 source) listens on for `touchmove` —
      // that handler calls `e.preventDefault()` on the FIRST `touchmove` of
      // any active touch sequence, with no minimum-distance gate before
      // doing so. Canceling a `touchmove` mid-sequence is standard browser
      // behavior that suppresses every synthesized mouse-compatibility
      // event for the rest of that same touch, including the `click` a
      // marker's own listener used to depend on — and a real finger
      // practically always produces at least one `touchmove` between
      // `touchstart`/`touchend` (sub-pixel jitter is enough), so a genuine
      // phone tap on a marker reliably never reached a `click` listener at
      // all, even though a JS-dispatched synthetic pointerdown/pointerup/
      // click sequence (which never enters MapLibre's touch pipeline) did —
      // exactly the gap between "works when I fire it from devtools" and
      // "does nothing on my phone" the bug reports described.
      // `pointerdown`/`pointerup` are raw-input events, independent of that
      // touch-to-mouse compatibility pipeline, so they're immune to it.
      //
      // A small movement tolerance (`MARKER_TAP_TOLERANCE_PX`) still tells
      // a genuine tap apart from the start of a map-pan gesture that
      // happened to begin on top of a marker. `stopPropagation()` on the
      // matched `pointerup` (and on any residual native `click` — see
      // below) keeps this from ALSO being seen by the map's own
      // container-level "click" listener (the map-creation effect above):
      // `MapEventHandler.click` does no target filtering at all, so an
      // un-stopped click bubbling up from a marker would immediately
      // re-close the sheet it just opened whenever the sheet was already
      // mounted — e.g. tapping a second marker while one is showing.
      let pointerDownAt: { x: number; y: number } | null = null;
      hitEl.addEventListener("pointerdown", (domEvent) => {
        pointerDownAt = { x: domEvent.clientX, y: domEvent.clientY };
      });
      hitEl.addEventListener("pointerup", (domEvent) => {
        const start = pointerDownAt;
        pointerDownAt = null;
        if (!start) {
          return;
        }
        const dx = domEvent.clientX - start.x;
        const dy = domEvent.clientY - start.y;
        if (Math.sqrt(dx * dx + dy * dy) > MARKER_TAP_TOLERANCE_PX) {
          return;
        }
        domEvent.stopPropagation();
        activate();
      });
      // A residual native "click" can still follow `pointerup` on
      // non-touch (mouse) input, or a touch tap that happened to produce
      // zero `touchmove` events — `activate()` already ran from the
      // matched `pointerup` above; this listener exists ONLY to stop that
      // click from bubbling into the map's background-dismiss listener,
      // never to select again.
      hitEl.addEventListener("click", (domEvent) => {
        domEvent.stopPropagation();
      });
      hitEl.addEventListener("keydown", (domEvent) => {
        if (domEvent.key === "Enter" || domEvent.key === " ") {
          domEvent.preventDefault();
          activate();
        }
      });

      const markerInstance = new maplibre.Marker({ element: hitEl })
        .setLngLat([marker.lon, marker.lat])
        .addTo(map);
      markersRef.current.push(markerInstance);
    }
  }, [
    loadState,
    library,
    filteredEvents,
    colors,
    t,
    i18n.language,
    selectEvent,
    keepSelectedPinVisible,
  ]);

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.surface.base,
          paddingTop: insets.top,
        },
      ]}
    >
      <Text
        accessibilityRole="header"
        style={[
          styles.title,
          {
            color: colors.text.primary,
            fontSize: typography.h2.fontSize,
            fontFamily: nativeFontFamily(typography.h2),
            lineHeight: typography.h2.lineHeight,
            fontWeight: typography.h2.fontWeight,
            paddingHorizontal: spacing[4],
            paddingBottom: spacing[2],
          },
        ]}
      >
        {t("map.title")}
      </Text>

      <View style={styles.mapArea}>
        {/* Web-only file (Metro platform resolution keeps this out of native
            bundles entirely) — MapLibre needs a real DOM node to attach its
            canvas to, so this is a plain DOM element rather than an RN View. */}
        <div
          ref={containerRef}
          className={MAP_TOUCH_CONTROLS_CLASS}
          style={mapContainerStyle}
        />

        {/* Before the controls, so an open popover lies over the note. */}
        {loadState === "ready" ? (
          <MapBackgroundNote
            status={background.status}
            onRetry={background.retry}
            topPx={controlsHeightPx}
            events={scope === "world" ? worldFeed : regionFeed}
          />
        ) : null}

        {loadState === "ready" && openControl ? (
          // "tapping elsewhere ... closes the open one" — a full-mapArea,
          // invisible dismiss layer. Rendered BEFORE `controlsRow` below (so
          // it stacks under it: the still-visible icon buttons stay
          // clickable on top) and gated on `openControl` so it's only ever
          // present while a popover is actually open — keyboard users get
          // the same dismissal via the Escape-key effect above, so this
          // layer is hidden from the accessibility tree entirely rather
          // than becoming an unlabeled full-screen "button".
          <Pressable
            testID="map-controls-backdrop"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.controlsBackdrop}
            onPress={closeOpenControl}
          />
        ) : null}

        {loadState === "ready" ? (
          <View
            style={[styles.controlsRow, { padding: spacing[3] }]}
            pointerEvents="box-none"
          >
            <ScopeToggle value={scope} onChange={handleScopeChange} />
            <View
              style={[
                styles.controlsColumn,
                { gap: spacing[2] },
                isCompactControls && styles.controlsColumnCompact,
              ]}
            >
              <MapFilterPanel
                magnitudeBounds={magnitudeBounds}
                magnitudeRange={effectiveMagnitudeRange}
                onMagnitudeRangeChange={(range) =>
                  setMagnitudeRange(openMagnitudeSelection(range, magnitudeBounds))
                }
                dateBounds={dateBounds}
                dateRange={effectiveDateRange}
                onDateRangeChange={(range) =>
                  setDateRange(openDateSelection(range, dateBounds))
                }
                onReset={handleResetFilters}
                expanded={openControl === "filters"}
                onToggleExpanded={() => toggleControl("filters")}
                compact={isCompactControls}
              />
              <MapStylePicker
                value={styleId}
                onChange={handleStyleChange}
                expanded={openControl === "style"}
                onToggleExpanded={() => toggleControl("style")}
                compact={isCompactControls}
                overlays={overlays}
                onToggleOverlay={handleToggleOverlay}
              />
            </View>
          </View>
        ) : null}

        {loadState === "ready" && background.provider === "maptiler" ? (
          <View style={styles.attributionLogo} pointerEvents="box-none">
            <MapTilerAttributionLogo />
          </View>
        ) : null}

        {loadState === "ready" && !openControl && overlayInfo ? (
          <MapOverlayInfoCard info={overlayInfo} onClose={() => setOverlayInfo(null)} />
        ) : null}
        {loadState === "ready" && !openControl && !overlayInfo ? (
          <MapOverlayLegend
            active={activeOverlayIds(overlays)}
            compact={isCompactControls}
            periodDays={
              scope === "world" ? WORLD_FEED_WINDOW_DAYS : REGION_FEED_WINDOW_DAYS
            }
          />
        ) : null}

        {loadState === "error" ? (
          <View
            style={[
              styles.overlay,
              styles.centered,
              { backgroundColor: colors.surface.base, padding: spacing[6] },
            ]}
          >
            <View
              style={[
                styles.offlineBox,
                {
                  backgroundColor: colors.surface.sunken,
                  borderColor: colors.border.default,
                  padding: spacing[4],
                  gap: spacing[2],
                },
              ]}
            >
              <View style={[styles.offlineRow, { gap: spacing[2] }]}>
                <Ionicons
                  name="cloud-offline-outline"
                  size={16}
                  color={colors.text.secondary}
                />
                <Text
                  style={{
                    color: colors.text.primary,
                    fontSize: typography.bodyDefault.fontSize,
                    fontFamily: nativeFontFamily(typography.bodyDefault, "600"),
                    ...READING_START,
                    lineHeight: typography.bodyDefault.lineHeight,
                    fontWeight: "600",
                  }}
                >
                  {t("map.offlineTitle")}
                </Text>
              </View>
              <Text
                style={{
                  color: colors.text.secondary,
                  fontSize: typography.bodyMeta.fontSize,
                  fontFamily: nativeFontFamily(typography.bodyMeta),
                  ...READING_START,
                  lineHeight: typography.bodyMeta.lineHeight,
                }}
              >
                {t("map.offlineDescription")}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={handleRetry}
                style={styles.retry}
              >
                <Text
                  style={{
                    color: colors.text.link,
                    fontSize: typography.bodyMeta.fontSize,
                    fontFamily: nativeFontFamily(typography.bodyMeta, "600"),
                    ...READING_START,
                    fontWeight: "600",
                  }}
                >
                  {t("map.retry")}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {loadState === "loading" ? (
          <View
            style={[
              styles.overlay,
              styles.centered,
              { backgroundColor: colors.surface.base },
            ]}
            pointerEvents="none"
          >
            <ActivityIndicator color={colors.brand.primary} />
            <Text
              style={{
                color: colors.text.secondary,
                fontSize: typography.bodyMeta.fontSize,
                fontFamily: nativeFontFamily(typography.bodyMeta),
                ...READING_START,
                lineHeight: typography.bodyMeta.lineHeight,
                marginTop: spacing[2],
              }}
            >
              {t("map.loading")}
            </Text>
          </View>
        ) : null}

        {/* Draggable event-preview sheet (map-UX wave) — rendered LAST so it
         * stacks above every other overlay in this file's established
         * "later JSX = on top" paint-order convention (see
         * `controlsBackdrop`'s own doc comment). Mounted ONLY while an event
         * is selected: `EventPreviewSheet` itself owns its whole open/close
         * animation lifecycle, so mounting = "start the entrance animation"
         * and unmounting = "the close animation already finished" (its
         * `onDismiss` prop, wired to `eventSheet.dismiss`, is what clears
         * the selection and lets this conditional actually unmount it) —
         * never torn down/recreated for any OTHER reason (a filter change,
         * a style swap, a data refetch), so the map underneath keeps
         * rendering completely undisturbed the whole time the sheet is
         * open. */}
        {loadState === "ready" && eventSheet.content ? (
          <EventPreviewSheet
            ref={sheetRef}
            content={eventSheet.content}
            detent={eventSheet.detent}
            onDetentChange={eventSheet.setDetent}
            onDismiss={handleSheetDismiss}
            onRestHeightChange={handleSheetRestHeight}
          />
        ) : null}
      </View>
    </View>
  );
}

// A plain object (not `StyleSheet.create`, which react-native-web can't
// resolve for a raw DOM element) — the map container needs to fill its
// parent for MapLibre's canvas to size correctly.
const mapContainerStyle: Record<string, string> = {
  width: "100%",
  height: "100%",
  // Keeps MapLibre's own stacking numbers (its controls, our pins) inside the
  // map, under the sheet and the app's controls.
  isolation: "isolate",
};

/** Class on this map's container: scopes `MAP_TOUCH_CONTROLS_CSS` to the
 * Map tab alone (the stations, handbook and pin maps are separate screens
 * with their own controls, and this bundle loads lazily on the web — an
 * unscoped rule would restyle them only after the Map tab had been opened). */
const MAP_TOUCH_CONTROLS_CLASS = "bml-map-touch-controls";
const MAP_TOUCH_CONTROLS_STYLE_ID = "bml-map-touch-controls-css";

/**
 * MapLibre's stock controls are 29 px buttons, a 24 px attribution toggle and
 * inline attribution links 14 px tall (review A-9/B-12). These rules lift
 * every control on this map to the 44 pt tap minimum without touching the
 * icons: the zoom/group buttons (if ever added here) become 44 px squares,
 * the compact attribution pill is a 44 px circle when closed (its 24 px "i"
 * icon drawn once, centred — not tiled across the bigger circle), and each
 * credit link is a 44 px-tall inline block once it is open. The credit text
 * itself is unchanged (OpenStreetMap's guidelines: never removed, one press
 * away). The first rule keeps the pins' stacking (newest on top) among
 * themselves, below these controls.
 */
const MAP_TOUCH_CONTROLS_CSS = `
.${MAP_TOUCH_CONTROLS_CLASS} .maplibregl-canvas-container { isolation: isolate; }
.${MAP_TOUCH_CONTROLS_CLASS} .maplibregl-ctrl-group button { width: 44px; height: 44px; }
.${MAP_TOUCH_CONTROLS_CLASS} .maplibregl-ctrl-attrib.maplibregl-compact { min-height: 44px; padding: 0 44px 0 0; border-radius: 22px; }
.${MAP_TOUCH_CONTROLS_CLASS} .maplibregl-ctrl-attrib.maplibregl-compact-show { padding: 0 48px 0 10px; }
.${MAP_TOUCH_CONTROLS_CLASS} .maplibregl-ctrl-attrib-button { width: 44px; height: 44px; border-radius: 22px; background-position: center; background-repeat: no-repeat; background-size: 24px 24px; }
.${MAP_TOUCH_CONTROLS_CLASS} .maplibregl-ctrl-attrib-inner { line-height: 44px; }
.${MAP_TOUCH_CONTROLS_CLASS} .maplibregl-ctrl-attrib a { display: inline-block; min-height: 44px; line-height: 44px; }
`;

/** Adds the rules above to the document once (idempotent by element id). */
function ensureMapTouchControlStyles(): void {
  if (
    typeof document === "undefined" ||
    document.getElementById(MAP_TOUCH_CONTROLS_STYLE_ID)
  ) {
    return;
  }
  const style = document.createElement("style");
  style.id = MAP_TOUCH_CONTROLS_STYLE_ID;
  style.textContent = MAP_TOUCH_CONTROLS_CSS;
  document.head.appendChild(style);
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  title: {
    // No explicit textAlign — the default already follows the active
    // writing direction (RTL locales right-align without forcing a
    // physical side, per the project's TypeScript conventions' logical-properties
    // rule).
  },
  mapArea: {
    flex: 1,
    position: "relative",
  },
  overlay: {
    position: "absolute",
    top: 0,
    start: 0,
    end: 0,
    bottom: 0,
  },
  centered: {
    alignItems: "center",
    justifyContent: "center",
  },
  offlineBox: {
    borderWidth: 1,
    borderRadius: 12,
    maxWidth: 320,
  },
  retry: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start" },
  offlineRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  controlsRow: {
    position: "absolute",
    top: 0,
    start: 0,
    end: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  controlsColumn: {
    alignItems: "flex-end",
  },
  // Compact width (`isCompactControls`): the filter/style controls collapse
  // to a pair of small icon buttons — laying them out in a ROW (instead of
  // the wide layout's stacked column of full-width bars) reads as a single
  // compact toolbar and keeps the whole controls row shorter, leaving more
  // of the map visible. Popovers opened from either icon are absolutely
  // positioned (`MapFilterPanel`/`MapStylePicker`'s own `popover` style),
  // so they float free of this row's flex layout regardless of direction.
  controlsColumnCompact: {
    flexDirection: "row",
    alignItems: "center",
  },
  // Bottom left in every language: MapLibre's (i) button is bottom right in
  // every language and lay over the name (review MP-10).
  attributionLogo: {
    position: "absolute",
    bottom: 0,
    left: 0,
  },
  controlsBackdrop: {
    position: "absolute",
    top: 0,
    start: 0,
    end: 0,
    bottom: 0,
    // No explicit `zIndex` — this file otherwise never uses one, relying on
    // plain JSX/DOM paint order for absolutely-positioned siblings (later =
    // on top). Rendered BEFORE `controlsRow` below, so the still-visible
    // icon buttons naturally paint above this dismiss layer without needing
    // to coordinate a numeric stacking value against it.
  },
});
