/**
 * @jest-environment ./jest.jsdom-environment.js
 *
 * Web Map screen (`app/(tabs)/(map)/map.web.tsx`) — terrain hillshade insertion,
 * label localization by locale, and the MapTiler→OpenFreeMap runtime
 * fallback. See `map-web-creation.test.tsx`'s doc comment for the
 * jsdom-environment/mocking rationale.
 */
import {
  act,
  cleanup,
  render,
  waitFor,
  type RenderResult,
} from "@testing-library/react-native";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import i18n from "@/i18n";
import {
  MockAttributionControl,
  mockMapAddLayer,
  mockMapAddSource,
  mockMapConstructorOptions,
  MockMap,
  mockMapSetLayoutProperty,
  MockMarker,
  mockGetRTLTextPluginStatus,
  mockSetRTLTextPlugin,
  mockSetWorkerUrl,
  mockUseRegionEvents,
  mockUseWorldEvents,
  resetMapWebMocks,
  setMockMapStyleFixture,
  testSafeAreaMetrics,
} from "@/features/map/__fixtures__/map-web-helpers";
import {
  OWN_LABELS_SOURCE_ID,
  TERRAIN_DEM_SOURCE_ID,
  TERRAIN_HILLSHADE_LAYER_ID,
} from "@/features/map";

jest.mock("expo-router", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require required inside a jest.mock factory
  const { useEffect } = require("react");
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      useEffect(() => effect(), [effect]);
    },
    useRouter: () => ({ push: jest.fn() }),
  };
});

// Migration 0085: the earthquakes hidden for everyone come from
// `useHiddenEarthquakes`, a real `useQuery` hook; this file's render has no
// QueryClientProvider, so it is mocked like the feed hooks (nothing hidden).
jest.mock("@/features/home-extras", () => {
  const actual = jest.requireActual("@/features/home-extras");
  return { ...actual, useHiddenEarthquakes: () => actual.NO_HIDDEN };
});

jest.mock("@/features/events", () => {
  const actual = jest.requireActual("@/features/events");
  return {
    ...actual,
    useRegionEvents: () => mockUseRegionEvents(),
    useWorldEvents: () => mockUseWorldEvents(),
  };
});

// `{ virtual: true }`: maplibre-gl ships ESM-only — see
// map-web-creation.test.tsx.
jest.mock(
  "maplibre-gl",
  () => ({
    Map: MockMap,
    Marker: MockMarker,
    AttributionControl: MockAttributionControl,
    setWorkerUrl: mockSetWorkerUrl,
    setRTLTextPlugin: mockSetRTLTextPlugin,
    getRTLTextPluginStatus: mockGetRTLTextPluginStatus,
  }),
  { virtual: true },
);

// Imported after the mocks above so the mocked module graph is in place.
// eslint-disable-next-line import/first -- see comment above
import MapScreenWeb from "@/features/map/WebMapTab.web";

async function renderWithProviders(ui: ReactElement): Promise<RenderResult> {
  return render(
    <SafeAreaProvider initialMetrics={testSafeAreaMetrics}>{ui}</SafeAreaProvider>,
  );
}

const originalLanguage = i18n.language;
const originalMapTilerKey = process.env.EXPO_PUBLIC_MAPTILER_KEY;

beforeEach(() => {
  resetMapWebMocks();
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage(originalLanguage);
  if (originalMapTilerKey === undefined) {
    delete process.env.EXPO_PUBLIC_MAPTILER_KEY;
  } else {
    process.env.EXPO_PUBLIC_MAPTILER_KEY = originalMapTilerKey;
  }
});

describe("MapScreenWeb terrain hillshade", () => {
  it("adds the terrain DEM source + hillshade layer, before the first line/symbol layer", async () => {
    await renderWithProviders(<MapScreenWeb />);

    // Our own labels are added too, already on the plain ground
    // (`map-web-own-labels.test.tsx`); this test is about the terrain half,
    // which waits for a real background.
    await waitFor(() => {
      expect(mockMapAddSource).toHaveBeenCalledWith(
        TERRAIN_DEM_SOURCE_ID,
        expect.objectContaining({ type: "raster-dem", encoding: "terrarium" }),
      );
    });
    const terrainCalls = mockMapAddLayer.mock.calls.filter(
      ([layer]) => (layer as { id: string }).id === TERRAIN_HILLSHADE_LAYER_ID,
    );
    expect(terrainCalls).toHaveLength(1);

    const [layer, beforeId] = terrainCalls[0] as [{ id: string }, string];
    expect(layer.id).toBe(TERRAIN_HILLSHADE_LAYER_ID);
    // The fixture style's layers are background/land(fill)/roads(line)/
    // place-labels(symbol) — "roads" is the first line-or-symbol layer, so
    // hillshade goes above the fill but below every line/label.
    expect(beforeId).toBe("roads");
  });

  it("skips adding a second hillshade when the style already ships a raster-dem source", async () => {
    setMockMapStyleFixture({
      sources: { openmaptiles: { type: "vector" }, terrain: { type: "raster-dem" } },
    });

    await renderWithProviders(<MapScreenWeb />);

    // Let the "load" handler (and its terrain/label priming) settle.
    await waitFor(() => {
      expect(mockMapConstructorOptions).toHaveLength(1);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // No SECOND raster-dem/hillshade — but the own-labels source/layer
    // still gets added regardless of terrain (an unrelated concern).
    expect(mockMapAddSource).not.toHaveBeenCalledWith(
      TERRAIN_DEM_SOURCE_ID,
      expect.anything(),
    );
    expect(mockMapAddLayer).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: TERRAIN_HILLSHADE_LAYER_ID }),
      expect.anything(),
    );
    expect(mockMapAddSource).toHaveBeenCalledWith(
      OWN_LABELS_SOURCE_ID,
      expect.objectContaining({ type: "geojson" }),
    );
  });
});

describe("MapScreenWeb label localization", () => {
  it("[MP-12] asks for Latin names for a non-Arabic-script locale (en)", async () => {
    await renderWithProviders(<MapScreenWeb />);

    await waitFor(() => {
      expect(mockMapSetLayoutProperty).toHaveBeenCalled();
    });
    const [layerId, name, value] = mockMapSetLayoutProperty.mock.calls[0] as [
      string,
      string,
      unknown,
    ];
    expect(layerId).toBe("place-labels");
    expect(name).toBe("text-field");
    expect(value).toEqual([
      "coalesce",
      ["get", "name:en"],
      ["get", "name_en"],
      ["get", "name:latin"],
      ["get", "name"],
    ]);
  });

  it("switches name-labeling layers to coalesce(name:ar, name) for ckb", async () => {
    await i18n.changeLanguage("ckb");

    await renderWithProviders(<MapScreenWeb />);

    await waitFor(() => {
      expect(mockMapSetLayoutProperty).toHaveBeenCalled();
    });
    const lastCall = mockMapSetLayoutProperty.mock.calls.at(-1) as [
      string,
      string,
      unknown,
    ];
    expect(lastCall[0]).toBe("place-labels");
    expect(lastCall[2]).toEqual(["coalesce", ["get", "name:ar"], ["get", "name"]]);
  });

  it("re-applies localization when the locale changes on an already-ready map", async () => {
    await renderWithProviders(<MapScreenWeb />);
    await waitFor(() => {
      expect(mockMapSetLayoutProperty).toHaveBeenCalled();
    });
    mockMapSetLayoutProperty.mockClear();

    await act(async () => {
      await i18n.changeLanguage("ar");
    });

    await waitFor(() => {
      expect(mockMapSetLayoutProperty).toHaveBeenCalledWith(
        "place-labels",
        "text-field",
        ["coalesce", ["get", "name:ar"], ["get", "name"]],
      );
    });

    mockMapSetLayoutProperty.mockClear();
    await act(async () => {
      await i18n.changeLanguage("en");
    });

    await waitFor(() => {
      expect(mockMapSetLayoutProperty).toHaveBeenCalledWith(
        "place-labels",
        "text-field",
        [
          "coalesce",
          ["get", "name:en"],
          ["get", "name_en"],
          ["get", "name:latin"],
          ["get", "name"],
        ],
      );
    });
  });
});
