import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";

import { pretendNativeMapLibre } from "@/features/map/__fixtures__/native-maplibre-mock";
import i18n from "@/i18n";
import { findLiveStation, listLiveStations } from "../catalog";
import { StationsPanel } from "../components/StationsPanel";
import { freshnessFromCatalog } from "../freshness";
import type { StationFreshness } from "../types";
import type { UseStationFreshnessResult, UseStationTraceResult } from "../queries";

jest.mock(
  "@maplibre/maplibre-react-native",
  () => jest.requireActual("@/features/map/__fixtures__/native-maplibre-mock").mockModule,
);

let mockLeave: (() => void) | null = null;
jest.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require required inside a jest.mock factory
    const { useEffect } = require("react");
    useEffect(() => {
      mockLeave = effect() ?? null;
    }, [effect]);
  },
}));

const IDLE: UseStationTraceResult = {
  status: "idle",
  trace: null,
  freshness: "unknown",
  lagMs: null,
  streaming: false,
};
const mockFreshness = jest.fn<
  UseStationFreshnessResult,
  [unknown, { active: boolean }]
>();
const mockTrace = jest.fn<UseStationTraceResult, [unknown, { active: boolean }]>();
jest.mock("../queries", () => ({
  useStationFreshness: (...args: [unknown, { active: boolean }]) =>
    mockFreshness(...args),
  useStationTrace: (...args: [unknown, { active: boolean }]) => mockTrace(...args),
}));
jest.mock("../components/StationsMap", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    StationsMap: (props: {
      accessibilityLabel: string;
      onSelect: (id: string) => void;
    }) => (
      <Text testID="stations-map" onPress={() => props.onSelect("MP.KIR1")}>
        {props.accessibilityLabel}
      </Text>
    ),
  };
});

const first = listLiveStations()[0]!;
const press = (node: Parameters<typeof fireEvent.press>[0]) =>
  act(async () => {
    fireEvent.press(node);
  });

describe("StationsPanel", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    mockFreshness.mockReturnValue({ tiers: {}, checking: true, offline: false });
    mockTrace.mockReturnValue(IDLE);
  });
  afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
  });

  it("[regression] shows the station map when MapLibre's native code is in the build", async () => {
    pretendNativeMapLibre();
    await render(<StationsPanel />);
    expect(screen.getByTestId("stations-map")).toBeTruthy();
    expect(screen.queryByText(i18n.t("stations.webOnlyMap"))).toBeNull();
  });

  it("keeps the list-only note in Expo Go", async () => {
    await render(<StationsPanel />);
    expect(screen.queryByTestId("stations-map")).toBeNull();
    expect(screen.getByText(i18n.t("stations.webOnlyMap"))).toBeTruthy();
  });

  // Sensor review, 2026-12-27: the readings opened up to 1,900 px above the
  // finger, so tapping a station in the list seemed to do nothing.
  it("asks the page to show the readings after a tap in the list, each time", async () => {
    pretendNativeMapLibre();
    const onShowDetails = jest.fn();
    await render(<StationsPanel onShowDetails={onShowDetails} />);
    expect(onShowDetails).not.toHaveBeenCalled();
    const row = () => screen.getByTestId(`station-meta-${first.id}`);
    await press(row());
    expect(screen.getByTestId("station-details-badge")).toBeTruthy();
    expect(onShowDetails).toHaveBeenCalledTimes(1);
    expect(onShowDetails.mock.calls[0][0]).toBeTruthy();
    await press(row());
    expect(onShowDetails).toHaveBeenCalledTimes(2);
  });

  it("leaves the page where it is after a tap on the map", async () => {
    pretendNativeMapLibre();
    const onShowDetails = jest.fn();
    await render(<StationsPanel onShowDetails={onShowDetails} />);
    await press(screen.getByTestId("stations-map"));
    expect(screen.getByTestId("station-details-badge")).toBeTruthy();
    expect(onShowDetails).not.toHaveBeenCalled();
  });

  it("says 'Checking…' only while stations are being checked", async () => {
    const meta = () => screen.getByTestId(`station-meta-${first.id}`).props.children;
    const view = await render(<StationsPanel />);
    expect(meta()).toContain(i18n.t("stations.tier.unknown"));
    mockFreshness.mockReturnValue({ tiers: {}, checking: false, offline: false });
    await view.rerender(<StationsPanel />);
    expect(meta()).not.toContain(i18n.t("stations.tier.unknown"));
    expect(screen.queryByText(i18n.t("nav.loadFailed"))).toBeNull();
  });

  it("says that there is no connection to check the stations with", async () => {
    mockFreshness.mockReturnValue({ tiers: {}, checking: false, offline: true });
    await render(<StationsPanel />);
    expect(screen.getByText(i18n.t("nav.loadFailed"))).toBeTruthy();
  });

  it.each([
    ["offline", "nav.loadFailed"],
    ["error", "stations.error"],
  ] as const)(
    "shows no state badge for a station it could not ask (%s)",
    async (status, text) => {
      mockTrace.mockReturnValue({ ...IDLE, status });
      await render(<StationsPanel />);
      await press(screen.getByTestId(`station-meta-${first.id}`));
      expect(screen.queryByTestId("station-details-badge")).toBeNull();
      expect(screen.getByText(i18n.t(text))).toBeTruthy();
    },
  );

  it("[SE-16] names the refresh it really has: 15 s for a station that is up to date", async () => {
    const trace = { startMs: 0, endMs: 1, samples: [1, 2], sps: 1 } as never;
    mockTrace.mockReturnValue({ ...IDLE, status: "ready", trace, lagMs: 12_000 });
    const view = await render(<StationsPanel />);
    await press(screen.getByTestId(`station-meta-${first.id}`));
    expect(screen.getByText(/12 s ago · refreshes every 15 s/)).toBeTruthy();
    mockTrace.mockReturnValue({ ...IDLE, status: "ready", trace, lagMs: 300_000 });
    await view.rerender(<StationsPanel />);
    expect(screen.getByText(/5 min ago · refreshes every 30 s/)).toBeTruthy();
  });

  it("[D-q] lists stations with data first, then the silent ones, each nearest first", async () => {
    const order = () =>
      screen
        .getAllByTestId(/^station-meta-/)
        .map((node) => String(node.props.testID).replace("station-meta-", ""));
    const ids = listLiveStations().map((station) => station.id);
    const tiers = Object.fromEntries(ids.map((id) => [id, "live"])) as Record<
      string,
      StationFreshness
    >;
    tiers[ids[0]!] = "silent";
    tiers[ids[2]!] = "silent";
    tiers[ids[3]!] = "recent";
    mockFreshness.mockReturnValue({ tiers, checking: false, offline: false });
    await render(<StationsPanel />);
    expect(order()).toEqual([ids[1], ...ids.slice(3), ids[0], ids[2]]);
  });

  it("[D-q] keeps the place a station had at its last sighting until it is checked", async () => {
    await render(<StationsPanel />);
    const shown = screen
      .getAllByTestId(/^station-meta-/)
      .map((node) => String(node.props.testID).replace("station-meta-", ""));
    const silent = (id: string) =>
      freshnessFromCatalog(findLiveStation(id)!.lastSeenAt) === "silent";
    expect(shown.map(silent)).toEqual([...shown.map(silent)].sort());
  });

  it("tells both downloads when the tab is left", async () => {
    await render(<StationsPanel />);
    expect(mockFreshness.mock.lastCall?.[1].active).toBe(true);
    await act(async () => mockLeave?.());
    expect(mockFreshness.mock.lastCall?.[1].active).toBe(false);
    expect(mockTrace.mock.lastCall?.[1].active).toBe(false);
  });
});
