/**
 * @jest-environment ./jest.jsdom-environment.js
 *
 * Web Map screen: the pins do not depend on the background (map review,
 * 2026-12-26). See `map-web-creation.test.tsx`'s doc comment for the
 * jsdom-environment/mocking rationale.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import i18n from "@/i18n";
import { useMapPreferencesStore } from "@/features/map";
import {
  makeEvent,
  MOCK_DATA_UPDATED_AT,
  MockAttributionControl,
  mockGetRTLTextPluginStatus,
  MockMap,
  mockMapConstructorOptions,
  mockMapFitBounds,
  mockMapInstances,
  mockMapRemove,
  mockMapSetStyle,
  MockMarker,
  mockMarkerConstructorOptions,
  mockMarkerRemove,
  mockSetRTLTextPlugin,
  mockSetWorkerUrl,
  mockStyleFetch,
  mockUseRegionEvents,
  mockUseWorldEvents,
  resetMapWebMocks,
  setMockMapConstructorFails,
  setMockStyleAnswers,
  setMockTilesArrive,
  testSafeAreaMetrics,
} from "@/features/map/__fixtures__/map-web-helpers";

/** Whether the Map tab is the one on screen. */
const mockFocus = { current: true, listeners: new Set<() => void>() };
async function setFocused(value: boolean) {
  mockFocus.current = value;
  await act(async () => mockFocus.listeners.forEach((listener) => listener()));
}

jest.mock("expo-router", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require required inside a jest.mock factory
  const { useEffect, useReducer } = require("react");
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      const [, rerender] = useReducer((n: number) => n + 1, 0);
      const focused = mockFocus.current;
      useEffect(() => {
        mockFocus.listeners.add(rerender);
        return () => {
          mockFocus.listeners.delete(rerender);
        };
      }, []);
      useEffect(() => (focused ? effect() : undefined), [effect, focused]);
    },
    useRouter: () => ({ push: jest.fn() }),
  };
});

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

const mockUserAnchor = {
  current: { hasFix: false, lat: null, lon: null } as {
    hasFix: boolean;
    lat: number | null;
    lon: number | null;
  },
};
jest.mock("@/features/location/use-user-distance-anchor", () => ({
  useUserDistanceAnchor: () => mockUserAnchor.current,
}));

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

const queryClient = new QueryClient({
  defaultOptions: { queries: { enabled: false, gcTime: Infinity } },
});
function screenUi(ui: ReactElement) {
  return (
    <QueryClientProvider client={queryClient}>
      <GestureHandlerRootView>
        <SafeAreaProvider initialMetrics={testSafeAreaMetrics}>{ui}</SafeAreaProvider>
      </GestureHandlerRootView>
    </QueryClientProvider>
  );
}
async function renderMap(): Promise<RenderResult> {
  return render(screenUi(<MapScreenWeb />));
}
async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}
const theMap = () => mockMapInstances[0] as MockMap;
const backgroundUrls = () => mockStyleFetch.mock.calls.map(([url]) => url);

beforeEach(() => {
  resetMapWebMocks();
  delete process.env.EXPO_PUBLIC_MAPTILER_KEY;
  mockFocus.current = true;
  mockUserAnchor.current = { hasFix: false, lat: null, lon: null };
  mockUseRegionEvents.mockReturnValue({
    events: [makeEvent({ id: "a" }), makeEvent({ id: "b", lat: 36.2 })],
    dataUpdatedAt: MOCK_DATA_UPDATED_AT,
  });
});

afterEach(async () => {
  await cleanup();
});

describe("Map: pins before the background", () => {
  it("shows pins and controls while the background has not answered, with a small note only", async () => {
    setMockStyleAnswers({ openfreemap: "hang" });
    await renderMap();
    await waitFor(() => expect(mockMarkerConstructorOptions).toHaveLength(2));

    expect(mockMapSetStyle).not.toHaveBeenCalled();
    expect(screen.getByText(i18n.t("map.loading"))).toBeTruthy();
    expect(screen.getByRole("radio", { name: i18n.t("map.scope.home") })).toBeTruthy();
    expect(screen.queryByText(i18n.t("map.offlineTitle"))).toBeNull();
  });

  it("starts without asking the network for a style", async () => {
    await renderMap();
    await waitFor(() => expect(mockMapConstructorOptions).toHaveLength(1));
    expect(mockMapConstructorOptions[0]?.style).toMatchObject({ sources: {} });
  });

  it("takes the note away once the background is on screen", async () => {
    await renderMap();
    await waitFor(() => expect(mockMapSetStyle).toHaveBeenCalledTimes(1));
    await settle();
    expect(screen.queryByText(i18n.t("map.loading"))).toBeNull();
    expect(screen.queryByText(i18n.t("map.backgroundFailed"))).toBeNull();
  });
});

describe("Map: one failed file never takes the pins away", () => {
  it("keeps everything when a tile fails on a map that already shows some", async () => {
    await renderMap();
    await waitFor(() => expect(mockMapSetStyle).toHaveBeenCalledTimes(1));
    await settle();

    await theMap().emit("error", { sourceId: "openmaptiles", error: { status: 500 } });
    await theMap().emit("idle");
    await settle();

    expect(mockMarkerRemove).not.toHaveBeenCalled();
    expect(mockMapRemove).not.toHaveBeenCalled();
    expect(screen.queryByText(i18n.t("map.backgroundFailed"))).toBeNull();
    expect(screen.queryByText(i18n.t("map.offlineTitle"))).toBeNull();
  });

  it("keeps everything when one of our own layers fails to load", async () => {
    setMockTilesArrive(false);
    await renderMap();
    await waitFor(() => expect(mockMapSetStyle).toHaveBeenCalledTimes(1));
    await settle();

    await theMap().emit("error", { sourceId: "bumelerze-afead", error: { status: 404 } });
    await theMap().emit("idle");
    await settle();
    expect(screen.queryByText(i18n.t("map.backgroundFailed"))).toBeNull();
    expect(mockMarkerRemove).not.toHaveBeenCalled();
  });
});

describe("Map: no background to be had", () => {
  it("says so in one line, keeps the pins, and Retry asks again on the same map", async () => {
    setMockStyleAnswers({ openfreemap: "offline" });
    await renderMap();
    await waitFor(() =>
      expect(screen.getByText(i18n.t("map.backgroundFailed"))).toBeTruthy(),
    );
    expect(mockMarkerConstructorOptions).toHaveLength(2);
    expect(mockMarkerRemove).not.toHaveBeenCalled();

    setMockStyleAnswers({ openfreemap: "ok" });
    await act(async () => {
      fireEvent.press(screen.getByRole("button", { name: i18n.t("map.retry") }));
    });
    await waitFor(() => expect(mockMapSetStyle).toHaveBeenCalledTimes(1));
    await settle();
    expect(screen.queryByText(i18n.t("map.backgroundFailed"))).toBeNull();
    expect(mockMapConstructorOptions).toHaveLength(1);
    expect(mockMapRemove).not.toHaveBeenCalled();
  });

  it("asks again by itself when the connection comes back", async () => {
    setMockStyleAnswers({ openfreemap: "offline" });
    await renderMap();
    await waitFor(() =>
      expect(screen.getByText(i18n.t("map.backgroundFailed"))).toBeTruthy(),
    );
    setMockStyleAnswers({ openfreemap: "ok" });
    await act(async () => {
      window.dispatchEvent(new window.Event("online"));
    });
    await waitFor(() => expect(mockMapSetStyle).toHaveBeenCalledTimes(1));
  });

  it("says so too when the style arrives but not one tile does", async () => {
    setMockTilesArrive(false);
    await renderMap();
    await waitFor(() => expect(mockMapSetStyle).toHaveBeenCalledTimes(1));
    await settle();
    await theMap().emit("error", {
      sourceId: "openmaptiles",
      error: new TypeError("net"),
    });
    expect(screen.queryByText(i18n.t("map.backgroundFailed"))).toBeNull();
    await theMap().emit("idle");
    await waitFor(() =>
      expect(screen.getByText(i18n.t("map.backgroundFailed"))).toBeTruthy(),
    );
    expect(mockMarkerRemove).not.toHaveBeenCalled();
  });
});

describe("Map: MapTiler falls back to OpenFreeMap on the same map", () => {
  beforeEach(() => {
    process.env.EXPO_PUBLIC_MAPTILER_KEY = "test-key";
  });
  afterEach(() => {
    delete process.env.EXPO_PUBLIC_MAPTILER_KEY;
  });
  const logo = () =>
    screen.queryByRole("link", { name: i18n.t("map.attribution.maptilerLogoA11yLabel") });

  it("when its style is refused", async () => {
    setMockStyleAnswers({ maptiler: 429 });
    await renderMap();
    await waitFor(() => expect(mockMapSetStyle).toHaveBeenCalledTimes(1));
    expect(backgroundUrls()).toEqual([
      expect.stringContaining("api.maptiler.com"),
      expect.stringContaining("tiles.openfreemap.org"),
    ]);
    expect(mockMapConstructorOptions).toHaveLength(1);
    expect(logo()).toBeNull();
  });

  it("when its tiles are refused, once", async () => {
    setMockTilesArrive(false);
    await renderMap();
    await waitFor(() => expect(mockMapSetStyle).toHaveBeenCalledTimes(1));
    await settle();
    expect(logo()).toBeTruthy();

    setMockTilesArrive(true);
    await theMap().emit("error", { sourceId: "openmaptiles", error: { status: 429 } });
    await theMap().emit("error", { sourceId: "openmaptiles", error: { status: 429 } });
    await waitFor(() => expect(mockMapSetStyle).toHaveBeenCalledTimes(2));
    await settle();
    expect(mockMapSetStyle.mock.calls[1]?.[0].name).toContain("tiles.openfreemap.org");
    expect(mockMapSetStyle).toHaveBeenCalledTimes(2);
    expect(mockMapRemove).not.toHaveBeenCalled();
    expect(logo()).toBeNull();
  });
});

describe("Map: leaving the tab while it is still loading", () => {
  it("has its pins when the reader comes back", async () => {
    // Opened and left at once, before the saved map choice was read and the
    // map library arrived.
    useMapPreferencesStore.setState({ hasHydrated: false });
    await renderMap();
    await setFocused(false);
    await act(async () => useMapPreferencesStore.setState({ hasHydrated: true }));
    await settle();
    // Built only on screen: a hidden container has no size to frame.
    expect(mockMapConstructorOptions).toHaveLength(0);

    await setFocused(true);
    await waitFor(() => expect(mockMarkerConstructorOptions).toHaveLength(2));
    expect(mockMapConstructorOptions).toHaveLength(1);

    // Later visits keep the one map.
    await setFocused(false);
    await setFocused(true);
    await settle();
    expect(mockMapConstructorOptions).toHaveLength(1);
    expect(mockMapRemove).not.toHaveBeenCalled();
  });
});

describe("Map: the map itself cannot start", () => {
  it("shows the full page, and Retry builds a new map", async () => {
    setMockMapConstructorFails(true);
    await renderMap();
    await waitFor(() =>
      expect(screen.getByText(i18n.t("map.offlineTitle"))).toBeTruthy(),
    );

    setMockMapConstructorFails(false);
    await act(async () => {
      fireEvent.press(screen.getByRole("button", { name: i18n.t("map.retry") }));
    });
    await waitFor(() => expect(mockMarkerConstructorOptions).toHaveLength(2));
    expect(screen.queryByText(i18n.t("map.offlineTitle"))).toBeNull();
  });
});

describe("Map: a location that arrives late", () => {
  const SLEMANI = { hasFix: true, lat: 35.56, lon: 45.43 };

  it("still frames the reader's area when they have not touched the map", async () => {
    const view = await renderMap();
    await waitFor(() => expect(mockMarkerConstructorOptions).toHaveLength(2));
    mockUserAnchor.current = SLEMANI;
    await view.rerender(screenUi(<MapScreenWeb />));
    await waitFor(() => expect(mockMapFitBounds).toHaveBeenCalledTimes(1));
  });

  it("does not pull the map away once they have moved it", async () => {
    const view = await renderMap();
    await waitFor(() => expect(mockMarkerConstructorOptions).toHaveLength(2));
    await theMap().emit("movestart", { originalEvent: {} });
    mockUserAnchor.current = SLEMANI;
    await view.rerender(screenUi(<MapScreenWeb />));
    await settle();
    expect(mockMapFitBounds).not.toHaveBeenCalled();
  });

  it("does not pull the map away from an open preview", async () => {
    const view = await renderMap();
    await waitFor(() => expect(mockMarkerConstructorOptions).toHaveLength(2));
    await act(async () => {
      mockMarkerConstructorOptions[0]?.element.dispatchEvent(
        new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    mockUserAnchor.current = SLEMANI;
    await view.rerender(screenUi(<MapScreenWeb />));
    await settle();
    expect(mockMapFitBounds).not.toHaveBeenCalled();
  });

  it("[MP-9] says so, with Retry, when no source of earthquakes answers", async () => {
    const refetch = jest.fn();
    mockUseRegionEvents.mockReturnValue({
      events: [],
      dataUpdatedAt: 0,
      isHardError: true,
      refetch,
    });
    await renderMap();
    expect(await screen.findByText(i18n.t("events.errorTitle"))).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: i18n.t("events.retry") }));
    expect(refetch).toHaveBeenCalled();
  });
});
