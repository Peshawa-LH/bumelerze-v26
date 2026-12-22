/**
 * Tunable constants for the web map (Map tab). Web only — see
 * `app/(tabs)/(map)/map.web.tsx`'s doc comment for why the interactive map is
 * gated to the web platform.
 */

/**
 * OpenFreeMap (https://openfreemap.org) style URLs — free, no API key, no
 * signup, per the project's "boring, well-documented" preference and the
 * brief's explicit basemap choice. Verified live (2026-08-16: both
 * URLs return `200 application/json` style documents) rather than assumed
 * from docs. Picked by the app's active color scheme (`useTheme().scheme`),
 * matching the app's own dark-is-primary convention (the design language
 * §4) instead of always shipping one style.
 */
export const MAP_STYLE_URLS = {
  light: "https://tiles.openfreemap.org/styles/liberty",
  dark: "https://tiles.openfreemap.org/styles/dark",
} as const;

/**
 * The style *documents* above carry no `attribution` string on their
 * `sources` block (verified live), but the vector `openmaptiles` source
 * they reference points at a separate TileJSON endpoint
 * (https://tiles.openfreemap.org/planet) which DOES carry a correct,
 * live-verified `attribution` string — MapLibre fetches that TileJSON
 * itself and feeds it into `AttributionControl` automatically. We used to
 * also pass a hand-typed `customAttribution` copy of that same credit line;
 * MapLibre concatenates `customAttribution` with every source's real
 * attribution rather than de-duping near-identical-but-not-byte-identical
 * HTML strings, which is exactly what made the credit line render twice on
 * screen. Fix: don't hand-maintain a duplicate copy — the source already
 * supplies the correct text, so `AttributionControl` is constructed below
 * with `compact: true` and no `customAttribution`. Compact (owner,
 * 2026-09-27) collapses the credit line to MapLibre's own (i) button that
 * expands on tap, which OpenStreetMap's attribution guidelines accept on
 * small screens; the credit itself is never removed. This supersedes the
 * August brief's "always expanded".
 */

/**
 * maplibre-gl 6.x has no bundler-friendly "workerClass"/CSP-worker option
 * (removed from the package; verified against the installed version's own
 * source) — it always instantiates a real `new Worker(workerUrl, { type:
 * "module" })`, and by default derives that URL relative to its own chunk's
 * URL (`import.meta.url`). Metro's web bundler never emits a matching
 * sibling file next to that chunk (it only bundles modules reached through
 * static/dynamic `import`, never a runtime string handed to the real
 * `Worker` constructor), so the default URL always 404s — masked as an SPA
 * fallback HTML page in the deployed export, hanging the map forever.
 *
 * Fix: `scripts/sync-maplibre-worker.js` copies the worker bundle (and the
 * shared chunk it imports) from `node_modules/maplibre-gl/dist` into
 * `public/` on every `npm install` — Expo's web dev server serves `public/`
 * verbatim at the origin root, and the production export copies it into
 * the export output root — so this path resolves to a real, always-served
 * file in both environments. `process.env.EXPO_BASE_URL` is the same
 * build-time-inlined constant Expo Router itself uses for subpath hosting
 * (empty locally and at app.bumelerze.com; a subpath only when a build sets
 * `BUMELERZE_WEB_BASE_URL`, see `app.config.ts`), so this always matches
 * wherever the app itself is actually served from.
 */
/**
 * Build stamp on the URLs of the files MapLibre fetches from `public/`.
 * scripts/build-app-web.sh (Cloudflare Pages) sets `EXPO_PUBLIC_BUILD_ID`
 * to the commit; without it (2026-09-27) the RTL plugin's URL never
 * changed, so phones kept the
 * old plugin long after a deploy fixed it. Since maplibre-gl 6.17 the
 * worker is one self-contained file (`maplibre-gl-shared.mjs` ships empty),
 * so everything the worker runs comes from this stamped URL.
 */
export const MAP_ASSET_REVISION = process.env.EXPO_PUBLIC_BUILD_ID ?? "dev";

export const MAP_WORKER_URL = `${process.env.EXPO_BASE_URL ?? ""}/maplibre-gl-worker.mjs?v=${MAP_ASSET_REVISION}`;

/**
 * The RTL text-shaping plugin (`@mapbox/mapbox-gl-rtl-text`) — required for
 * MapLibre to render Arabic-script labels (Sorani `ckb`, `ar`) as correctly
 * *shaped/joined* text instead of a row of disconnected, unshaped glyph
 * forms. This is a genuinely separate concern from `MAP_WORKER_URL` above:
 * that one is maplibre-gl's OWN worker bundle (Metro doesn't serve it by
 * default); this one is a THIRD-PARTY plugin script maplibre-gl never
 * bundles at all (verified: `node_modules/maplibre-gl/dist` ships no
 * `*rtl*` file in this installed 6.x version) — MapLibre only knows how to
 * fetch it from a URL handed to `setRTLTextPlugin()`, so it needs the exact
 * same "real static file Metro never manages" treatment.
 *
 * Same fix, same file (`scripts/sync-maplibre-worker.js` copies
 * `node_modules/@mapbox/mapbox-gl-rtl-text/dist/mapbox-gl-rtl-text.js` into
 * `public/` alongside the worker bundle), same `EXPO_BASE_URL` base-path
 * derivation so this always resolves wherever the app itself is served
 * from.
 */
export const MAP_RTL_TEXT_PLUGIN_URL = `${process.env.EXPO_BASE_URL ?? ""}/mapbox-gl-rtl-text.js?v=${MAP_ASSET_REVISION}`;

/** Marker visual size range, magnitude-scaled (marker-helpers.ts). Kept
 * modest — a full-screen map showing dozens of the 30-day region window's
 * events must stay legible, not turn into a field of giant circles. */
export const MARKER_MIN_DIAMETER_PX = 14;
export const MARKER_MAX_DIAMETER_PX = 34;

/** Magnitude clamp bounds feeding the linear diameter interpolation —
 * events below `MARKER_MAGNITUDE_FLOOR` all render at the minimum size,
 * events at/above `MARKER_MAGNITUDE_CEILING` all render at the maximum
 * (the event-pipeline design territory doesn't fix a display ceiling, so
 * this is an engineering default, D14). */
export const MARKER_MAGNITUDE_FLOOR = 0;
export const MARKER_MAGNITUDE_CEILING = 7;

/** Extra invisible padding around each marker's visible dot, widening the
 * clickable/tappable area beyond what the small dot itself would give —
 * "big touch targets on markers (extra hit radius)" (brief,
 * panic-time UX). Applied symmetrically, so the hit target is always
 * `diameter + 2 * MARKER_HIT_PADDING_PX` on each side. */
export const MARKER_HIT_PADDING_PX = 10;

/** The tappable box of a map marker never goes under 44 px across, the
 * touch-target floor the rest of the app keeps (first-visitor walk F-3:
 * small earthquakes' markers measured 38-43 px on the web). */
export const MARKER_MIN_HIT_PX = 44;

/** Width and height of a marker's tappable box: the dot plus
 * `MARKER_HIT_PADDING_PX` on every side, at least `MARKER_MIN_HIT_PX`. */
export function markerHitSizePx(diameterPx: number): number {
  return Math.max(diameterPx + MARKER_HIT_PADDING_PX * 2, MARKER_MIN_HIT_PX);
}

/** Padding (px) around the fitted region bbox so edge markers aren't
 * clipped by the viewport/screen edge on initial load. */
export const MAP_FIT_BOUNDS_PADDING_PX = 32;
