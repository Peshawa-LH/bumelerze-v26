/**
 * @jest-environment ./jest.jsdom-environment.js
 *
 * The station map on the web: its triangles do not depend on the background,
 * and a near miss still selects a station (Sensor review, 2026-12-27).
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import {
  MockAttributionControl,
  mockGetRTLTextPluginStatus,
  MockMap,
  mockMapAddLayer,
  mockMapAddSource,
  mockMapInstances,
  mockMapRemove,
  mockMapSetStyle,
  mockSetRTLTextPlugin,
  mockSetWorkerUrl,
  mockSourceSetData,
  mockStyleFetch,
  resetMapWebMocks,
  setMockMapConstructorFails,
  setMockStyleAnswers,
} from "@/features/map/__fixtures__/map-web-helpers";
import { useMapPreferencesStore } from "@/features/map/preferences-store";
import i18n from "@/i18n";
import { listLiveStations } from "../catalog";
import type { StationFreshness } from "../types";

jest.mock(
  "maplibre-gl",
  () => ({
    Map: MockMap,
    AttributionControl: MockAttributionControl,
    setWorkerUrl: mockSetWorkerUrl,
    setRTLTextPlugin: mockSetRTLTextPlugin,
    getRTLTextPluginStatus: mockGetRTLTextPluginStatus,
  }),
  { virtual: true },
);

// eslint-disable-next-line import/first -- after the mock above
import { StationsMap } from "../components/StationsMap.web";

const stations = listLiveStations();
const onSelect = jest.fn();
const map = () => mockMapInstances[mockMapInstances.length - 1]!;
const hasTriangles = () => map().getLayer("bumelerze-stations-dots") !== undefined;

function ui(tiers: Record<string, StationFreshness> = {}) {
  return (
    <StationsMap
      stations={stations}
      tiers={tiers}
      selectedId={null}
      onSelect={onSelect}
      accessibilityLabel="Stations"
    />
  );
}

describe("StationsMap (web)", () => {
  beforeEach(() => {
    resetMapWebMocks();
    mockMapInstances.length = 0;
    onSelect.mockClear();
    useMapPreferencesStore.setState({ styleId: "outdoor", hasHydrated: true });
    jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(
        new Proxy({}, { get: () => () => ({}), set: () => true }) as never,
      );
  });
  afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
  });

  it("shows the triangles before the background has answered", async () => {
    setMockStyleAnswers({ maptiler: "hang", openfreemap: "hang" });
    await render(ui());
    await waitFor(() => expect(hasTriangles()).toBe(true));
    expect(map().hasImage("station-live")).toBe(true);
    expect(screen.getByText(i18n.t("map.loading"))).toBeTruthy();
  });

  it("keeps them without any background, says so, and tries again on request", async () => {
    setMockStyleAnswers({ maptiler: "offline", openfreemap: "offline" });
    await render(ui());
    await screen.findByText(i18n.t("map.backgroundFailed"));
    expect(hasTriangles()).toBe(true);

    setMockStyleAnswers({ maptiler: "ok", openfreemap: "ok" });
    await act(async () => {
      fireEvent.press(screen.getByRole("button", { name: i18n.t("map.retry") }));
    });
    await waitFor(() =>
      expect(screen.queryByText(i18n.t("map.backgroundFailed"))).toBeNull(),
    );
    expect(mockMapSetStyle).toHaveBeenCalledTimes(1);
    // The new background wiped the map; the triangles are back on top.
    expect(hasTriangles()).toBe(true);
    expect(map().hasImage("station-live")).toBe(true);
  });

  it("puts a changed state on the map in place, and on the next background", async () => {
    const view = await render(ui());
    await waitFor(() => expect(mockMapSetStyle).toHaveBeenCalled());
    await view.rerender(ui({ [stations[0]!.id]: "live" }));
    const last = mockSourceSetData.mock.calls.at(-1)?.[1] as {
      features: { properties: { tier: string } }[];
    };
    expect(last.features[0]?.properties.tier).toBe("live");

    mockMapAddSource.mockClear();
    await act(async () => useMapPreferencesStore.setState({ styleId: "hybrid" }));
    await waitFor(() => expect(mockMapAddSource).toHaveBeenCalled());
    const [, source] = mockMapAddSource.mock.calls[0] as [string, { data: typeof last }];
    expect(source.data.features[0]?.properties.tier).toBe("live");
    expect(mockMapInstances).toHaveLength(1);
    expect(mockMapAddLayer).toHaveBeenCalled();
  });

  it("selects the nearest station within 22 px of the tap, and none beyond", async () => {
    await render(ui());
    await waitFor(() => expect(hasTriangles()).toBe(true));
    // The station farthest from its neighbours, so "nearest" is certain.
    const at = (s: (typeof stations)[number]) => map().project([s.lon, s.lat]);
    const gap = (s: (typeof stations)[number]) =>
      Math.min(
        ...stations
          .filter((o) => o !== s)
          .map((o) => Math.hypot(at(o).x - at(s).x, at(o).y - at(s).y)),
      );
    const target = [...stations].sort((a, b) => gap(b) - gap(a))[0]!;
    const point = at(target);
    await map().emit("click", { point: { x: point.x + 1, y: point.y } });
    expect(onSelect).toHaveBeenLastCalledWith(target.id);

    onSelect.mockClear();
    const top = Math.min(...stations.map((s) => at(s).y));
    await map().emit("click", { point: { x: point.x, y: top - 21.9 - 0.2 } });
    await map().emit("click", { point: { x: -500, y: 500 } });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("[SE-12] leaves a one-finger swipe to the page, and says how to move the map", async () => {
    await render(ui());
    await waitFor(() => expect(mockMapInstances).toHaveLength(1));
    expect(map().options.cooperativeGestures).toBe(true);
    const words = map().options.locale as Record<string, string>;
    expect(words["CooperativeGesturesHandler.MobileHelpText"]).toBe(
      i18n.t("stations.mapTwoFingers"),
    );
    expect(words["CooperativeGesturesHandler.WindowsHelpText"]).toContain("Ctrl");
    expect(words["CooperativeGesturesHandler.MacHelpText"]).toContain("⌘");
  });

  it("offers a retry when the map cannot start, and removes it when closed", async () => {
    setMockMapConstructorFails(true);
    const view = await render(ui());
    await screen.findByText(i18n.t("map.retry"));
    setMockMapConstructorFails(false);
    await act(async () => {
      fireEvent.press(screen.getByRole("button", { name: i18n.t("map.retry") }));
    });
    await waitFor(() => expect(mockMapInstances.length).toBe(1));
    await waitFor(() => expect(hasTriangles()).toBe(true));
    await view.unmount();
    expect(mockMapRemove).toHaveBeenCalledTimes(1);
    expect(mockStyleFetch).toHaveBeenCalled();
  });
});
