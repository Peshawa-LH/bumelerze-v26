/**
 * Shared maplibre-gl mock + fixtures for the Map (web) screen test files
 * (`map-web-*.test.tsx`).
 */
import { act } from "@testing-library/react-native";

import type { Event } from "@/features/events";

export const mockPush = jest.fn();

export const mockUseRegionEvents = jest.fn();
export const mockUseWorldEvents = jest.fn();

/**
 * The background's style documents, by provider. The screen fetches them
 * itself (`background-style.ts`), so a test decides here who answers:
 * "ok" (the fixture style below), a refusing HTTP status, "offline" (the
 * request fails) or "hang" (no answer at all).
 */
type MockStyleAnswer = "ok" | "offline" | "hang" | number;
let mockStyleAnswers: { maptiler: MockStyleAnswer; openfreemap: MockStyleAnswer } = {
  maptiler: "ok",
  openfreemap: "ok",
};
export function setMockStyleAnswers(answers: Partial<typeof mockStyleAnswers>) {
  mockStyleAnswers = { ...mockStyleAnswers, ...answers };
}
/** Every style document asked for, in order. */
export const mockStyleFetch = jest.fn(async (url: string) => {
  const provider = url.includes("api.maptiler.com") ? "maptiler" : "openfreemap";
  const answer = mockStyleAnswers[provider];
  if (answer === "hang") return new Promise<never>(() => {});
  if (answer === "offline") throw new TypeError("Failed to fetch");
  const ok = answer === "ok";
  return {
    ok,
    status: ok ? 200 : answer,
    json: async () => ({
      version: 8,
      name: url,
      layers: structuredClone(nextMockStyleLayers),
      sources: structuredClone(nextMockStyleSources),
    }),
  };
});

/** Whether a background put on the map also draws its tiles by itself. */
let mockTilesArrive = true;
export function setMockTilesArrive(value: boolean) {
  mockTilesArrive = value;
}

/** Makes `new Map(...)` throw: a phone without WebGL. */
let mockMapConstructorFails = false;
export function setMockMapConstructorFails(value: boolean) {
  mockMapConstructorFails = value;
}

export const mockMapAddControl = jest.fn();
export const mockMapRemove = jest.fn();
export const mockMarkerSetLngLat = jest.fn();
export const mockMarkerAddTo = jest.fn();
export const mockMarkerRemove = jest.fn();
export const mockMapConstructorOptions: Record<string, unknown>[] = [];
export const mockMarkerConstructorOptions: { element: HTMLElement }[] = [];

/** Terrain/label wiring mocks — record every call so tests can assert on
 * what `primeTerrainAndLabelCache`/`applyLocaleLabels` (map.web.tsx) did,
 * without needing a real MapLibre style/renderer. */
export const mockMapAddSource = jest.fn();
export const mockMapAddLayer = jest.fn();
export const mockMapSetLayoutProperty = jest.fn();
export const mockMapGetLayoutProperty = jest.fn();
export const mockMapGetSource = jest.fn();
/** `(sourceId, data)` — every `GeoJSONSource.setData(...)` call recorded
 * across every geojson source any mock `Map` instance was given, own-labels
 * locale refresh (`map.web.tsx`) being the only caller today. */
export const mockSourceSetData = jest.fn();

export interface MockStyleLayer {
  id: string;
  type: string;
  layout?: Record<string, unknown>;
}

/** A small but representative style: a fill (land), a line (roads), and a
 * name-labeling symbol layer — enough to exercise the hillshade insertion
 * position (before the first line/symbol layer) and label-localization
 * (the one name-labeling symbol layer) logic meaningfully. No `raster-dem`
 * source by default, so terrain insertion is exercised by default too;
 * `setMockMapStyleFixture` lets individual tests override either. */
function defaultMockStyleLayers(): MockStyleLayer[] {
  return [
    { id: "background", type: "background" },
    { id: "land", type: "fill" },
    { id: "roads", type: "line" },
    { id: "place-labels", type: "symbol", layout: { "text-field": ["get", "name"] } },
  ];
}
function defaultMockStyleSources(): Record<string, { type: string }> {
  return { openmaptiles: { type: "vector" } };
}

let nextMockStyleLayers = defaultMockStyleLayers();
let nextMockStyleSources = defaultMockStyleSources();

/** Overrides the layers and sources of the background style documents
 * fetched from now on — reset to the representative default (above) by
 * `resetMapWebMocks`. `structuredClone` so each test's mutations (via
 * `setLayoutProperty`/`addSource`/`addLayer` below) never leak into another
 * test's fixture object. */
export function setMockMapStyleFixture(fixture: {
  layers?: MockStyleLayer[];
  sources?: Record<string, { type: string }>;
}) {
  nextMockStyleLayers = fixture.layers ?? defaultMockStyleLayers();
  nextMockStyleSources = fixture.sources ?? defaultMockStyleSources();
}

export const mockMapFitBounds = jest.fn();
export const mockMapSetStyle = jest.fn();
/** The event-preview sheet's subtle recenter-on-select (`map.easeTo`,
 * `map.web.tsx`'s marker `activate` handler) — recorded the same way every
 * other camera call in this fixture is, so a test can assert on the
 * `center`/`offset`/`duration` a marker selection actually requested. */
export const mockMapEaseTo = jest.fn();

/** Records the order `setWorkerUrl(...)` and `new Map(...)` are called in,
 * across all mocks below — locks map.web.tsx's requirement that the worker
 * URL is assigned before the map (and therefore its worker pool) is
 * constructed. See MAP_WORKER_URL's doc comment (config.ts) for why this
 * ordering matters. */
export const mockWorkerUrlCallOrder: string[] = [];
export const mockSetWorkerUrl = jest.fn((url: string) => {
  mockWorkerUrlCallOrder.push(`setWorkerUrl:${url}`);
});

/**
 * RTL text plugin mocks — mimic the REAL `maplibre-gl` singleton's behavior
 * (module-scope state, `"unavailable"` initially, throws on a second
 * `setRTLTextPlugin` call) closely enough that `map.web.tsx`'s
 * `shouldRequestRTLTextPlugin` idempotency guard is actually exercised
 * rather than trivially passing against an always-compliant mock. Reset by
 * `resetMapWebMocks` each test (module-scope `rtlPluginRequestedUrl` reset
 * to `null`/status back to `"unavailable"`), matching the "fresh page load"
 * state assumption every test starts from.
 */
let rtlPluginRequestedUrl: string | null = null;
let rtlPluginStatus = "unavailable";
export const mockGetRTLTextPluginStatus = jest.fn(() => rtlPluginStatus);
/** Lets a test simulate "the RTL plugin was already requested earlier this
 * page session" (e.g. by a previous Map-tab mount) WITHOUT actually
 * rendering and tearing down a real map instance first — the idempotency
 * guard (`shouldRequestRTLTextPlugin`) only cares about the reported
 * status, so this is a much more direct way to exercise it than a real
 * double-mount, which is prone to unrelated cross-test async/act
 * interleaving in this suite's promise-driven `MockMap`. */
export function setMockRTLTextPluginStatus(status: string) {
  rtlPluginRequestedUrl = status === "unavailable" ? null : "already-requested";
  rtlPluginStatus = status;
}
export const mockSetRTLTextPlugin = jest.fn((url: string, lazy?: boolean) => {
  if (rtlPluginRequestedUrl) {
    return Promise.reject(new Error("setRTLTextPlugin cannot be called multiple times."));
  }
  rtlPluginRequestedUrl = url;
  rtlPluginStatus = lazy ? "deferred" : "loaded";
  mockWorkerUrlCallOrder.push(`setRTLTextPlugin:${url}`);
  return Promise.resolve();
});
function resetMockRTLTextPlugin() {
  rtlPluginRequestedUrl = null;
  rtlPluginStatus = "unavailable";
  mockGetRTLTextPluginStatus.mockClear();
  mockSetRTLTextPlugin.mockClear();
}

/** Every `MockMap` constructed this test run, in construction order — lets
 * a test reach the live instance directly (e.g. `.handlers.click?.()`) for
 * scenarios a jest.fn() spy alone can't drive. Cleared by
 * `resetMapWebMocks`. */
export const mockMapInstances: MockMap[] = [];

interface MockStyleDocument {
  layers: MockStyleLayer[];
  sources: Record<string, { type: string }>;
}

export class MockMap {
  options: Record<string, unknown>;
  listeners: Record<string, ((event: unknown) => void)[]> = {};
  private styleLayers: MockStyleLayer[] = [];
  private styleSources: Record<string, { type: string }> = {};

  constructor(options: Record<string, unknown>) {
    if (mockMapConstructorFails) throw new Error("Failed to initialize WebGL");
    this.options = options;
    this.useStyle(options.style as MockStyleDocument);
    mockMapConstructorOptions.push(options);
    mockWorkerUrlCallOrder.push("mapConstructed");
    mockMapInstances.push(this);
  }

  on(event: string, handler: (event: unknown) => void) {
    this.listeners[event] = [...(this.listeners[event] ?? []), handler];
  }

  off(event: string, handler: (event: unknown) => void) {
    this.listeners[event] = (this.listeners[event] ?? []).filter((h) => h !== handler);
  }

  private fire(event: string, payload: unknown = {}) {
    (this.listeners[event] ?? []).forEach((handler) => handler(payload));
  }

  /** Fires a map event the way MapLibre would, inside `act`: await it. */
  async emit(event: string, payload: unknown = {}) {
    await act(async () => this.fire(event, payload));
  }

  addControl(control: unknown) {
    mockMapAddControl(control);
  }

  remove() {
    mockMapRemove();
  }

  private useStyle(style: MockStyleDocument) {
    this.styleLayers = structuredClone(style.layers);
    this.styleSources = structuredClone(style.sources);
    // One `act` for the whole sequence: overlapping ones break the next test.
    void Promise.resolve().then(() =>
      act(() => {
        this.fire("style.load");
        const [sourceId] = Object.keys(style.sources);
        if (sourceId && mockTilesArrive) {
          this.fire("sourcedata", { sourceId, tile: {} });
          this.fire("idle");
        }
      }),
    );
  }

  fitBounds(bounds: unknown, options?: unknown) {
    mockMapFitBounds(bounds, options);
  }

  easeTo(options: unknown) {
    mockMapEaseTo(options);
  }

  // Images placed by the station map; like sources, gone with the style.
  images = new Set<string>();
  hasImage(id: string) {
    return this.images.has(id);
  }
  addImage(id: string) {
    this.images.add(id);
  }

  /** One degree is ten pixels, north is up. */
  project([lon, lat]: [number, number]) {
    return { x: lon * 10, y: -lat * 10 };
  }

  getCanvas() {
    return { style: {} as { cursor?: string } };
  }

  /** Like MapLibre's own: the ENTIRE style is replaced (every source and
   * layer we added is gone), then "style.load" fires. */
  setStyle(style: MockStyleDocument, options?: unknown) {
    mockMapSetStyle(style, options);
    this.geoJsonSources = {};
    this.images.clear();
    this.useStyle(style);
  }

  getStyle() {
    return { layers: this.styleLayers, sources: this.styleSources };
  }

  // geojson sources only — enough to back `getSource(id).setData(...)`,
  // which is all `map.web.tsx`'s own-labels locale-refresh path calls.
  private geoJsonSources: Record<string, { setData: (data: unknown) => void }> = {};

  addSource(id: string, source: { type: string; data?: unknown }) {
    mockMapAddSource(id, source);
    this.styleSources[id] = source;
    if (source.type === "geojson") {
      this.geoJsonSources[id] = {
        setData: (data: unknown) => mockSourceSetData(id, data),
      };
    }
  }

  getSource(id: string) {
    mockMapGetSource(id);
    return this.geoJsonSources[id];
  }

  addLayer(layer: MockStyleLayer, beforeId?: string) {
    mockMapAddLayer(layer, beforeId);
    const insertAt = beforeId ? this.styleLayers.findIndex((l) => l.id === beforeId) : -1;
    if (insertAt === -1) {
      this.styleLayers.push(layer);
    } else {
      this.styleLayers.splice(insertAt, 0, layer);
    }
  }

  // Enough of the layer/source lifecycle for `applyFaultsOverlay`
  // (layer-registry.ts): presence checks, removal, and "is a style loaded".
  getLayer(id: string) {
    return this.styleLayers.find((layer) => layer.id === id);
  }

  removeLayer(id: string) {
    this.styleLayers = this.styleLayers.filter((layer) => layer.id !== id);
  }

  removeSource(id: string) {
    delete this.styleSources[id];
    delete this.geoJsonSources[id];
  }

  getLayoutProperty(layerId: string, name: string) {
    mockMapGetLayoutProperty(layerId, name);
    return this.styleLayers.find((layer) => layer.id === layerId)?.layout?.[name];
  }

  setLayoutProperty(layerId: string, name: string, value: unknown) {
    mockMapSetLayoutProperty(layerId, name, value);
    const layer = this.styleLayers.find((candidate) => candidate.id === layerId);
    if (layer) {
      layer.layout = { ...(layer.layout ?? {}), [name]: value };
    }
  }
}

export class MockMarker {
  element: HTMLElement;

  constructor(options: { element: HTMLElement }) {
    this.element = options.element;
    mockMarkerConstructorOptions.push(options);
  }

  setLngLat(lngLat: [number, number]) {
    mockMarkerSetLngLat(lngLat);
    return this;
  }

  addTo(map: MockMap) {
    mockMarkerAddTo(map);
    return this;
  }

  remove() {
    mockMarkerRemove();
  }
}

export class MockAttributionControl {
  options: Record<string, unknown>;
  constructor(options: Record<string, unknown>) {
    this.options = options;
  }
}

export const testSafeAreaMetrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

/**
 * A fixed, deterministic stand-in for `dataUpdatedAt` (React Query's own
 * last-successful-fetch timestamp) — `map.web.tsx`'s date-filter bounds key
 * off this field directly, not a bare `Date.now()` read (see that file's
 * own doc comment for why: a render-time value there used to defeat
 * memoization and rebuild every marker on every unrelated re-render). Any
 * test mocking a non-empty event list should pass this as `dataUpdatedAt`
 * alongside `events` — set safely after `makeEvent`'s own default
 * `originTime` so a default-shaped event's timestamp always falls inside
 * the resulting bounds.
 */
export const MOCK_DATA_UPDATED_AT = Date.UTC(2026, 7, 17, 12, 0, 0);

export function makeEvent(overrides: Partial<Event> = {}): Event {
  return {
    id: "us7000abcd",
    bumelerzeId: null,
    originTime: Date.UTC(2026, 7, 15, 12, 0, 0),
    lat: 35.56,
    lon: 45.43,
    depthKm: 10,
    magnitude: { value: 4.5, type: "mb" },
    placeName: "32 km SE of Halabja, Iraq",
    provenance: {
      provider: "usgs",
      providerId: "us7000abcd",
      fetchedAt: Date.now(),
      providerUpdatedAt: Date.now(),
    },
    sig: 300,
    isRegional: true,
    url: "https://earthquake.usgs.gov/earthquakes/eventpage/us7000abcd",
    ...overrides,
  };
}

export function resetMapWebMocks() {
  mockStyleAnswers = { maptiler: "ok", openfreemap: "ok" };
  mockTilesArrive = true;
  mockMapConstructorFails = false;
  mockStyleFetch.mockClear();
  global.fetch = mockStyleFetch as unknown as typeof fetch;
  mockPush.mockClear();
  mockMapAddControl.mockClear();
  mockMapRemove.mockClear();
  mockMarkerSetLngLat.mockClear();
  mockMarkerAddTo.mockClear();
  mockMarkerRemove.mockClear();
  mockMapConstructorOptions.length = 0;
  mockMarkerConstructorOptions.length = 0;
  mockSetWorkerUrl.mockClear();
  mockWorkerUrlCallOrder.length = 0;
  // `dataUpdatedAt` matches the real `useEventsFeed`'s shape (React Query's
  // own last-fetch timestamp, defaulting to `0` before any fetch ever
  // succeeds) — `map.web.tsx`'s date-filter bounds (`dateBounds`) key off
  // this field directly (see that file's own doc comment for why), so a
  // mock that omitted it entirely used to silently produce `NaN` bounds and
  // zero rendered markers whenever a test supplied non-empty events.
  mockUseRegionEvents.mockReturnValue({ events: [], dataUpdatedAt: 0 });
  mockUseWorldEvents.mockReturnValue({ events: [], dataUpdatedAt: 0 });
  mockMapAddSource.mockClear();
  mockMapAddLayer.mockClear();
  mockMapSetLayoutProperty.mockClear();
  mockMapGetLayoutProperty.mockClear();
  mockMapGetSource.mockClear();
  mockSourceSetData.mockClear();
  mockMapFitBounds.mockClear();
  mockMapEaseTo.mockClear();
  mockMapSetStyle.mockClear();
  setMockMapStyleFixture({});
  resetMockRTLTextPlugin();
  mockMapInstances.length = 0;
}
