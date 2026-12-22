import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { gazetteerPlaceById, placeDisplayName } from "@/features/geo";
import i18n from "@/i18n";
import { enqueueTier1Report, useFeltQueueStore } from "../";
import type { FeltLocation } from "../types";

/**
 * Shared completion screen (2026-08-15 flow restructure, owner directive)
 * — reached from either window 3's Submit or the questionnaire's last
 * step. Subscribes to the same report's live queue state, same
 * queued/sent wording the old tier-1 confirmation screen used.
 */

const mockBack = jest.fn();
const mockCanDismiss = jest.fn(() => false);
const mockDismiss = jest.fn();
const routeParams = { feltReportId: "unset", eventId: "evt-1" };

const mockCloseFlow = jest.fn();

jest.mock("expo-router", () => ({
  // Android Back listener (useHardwareBack): not exercised here.
  useFocusEffect: () => undefined,
  // The flow closes through its parent stack entry (useCloseFeltFlow).
  useNavigation: () => ({
    getParent: () => ({ canGoBack: () => true, goBack: mockCloseFlow }),
  }),
  useLocalSearchParams: () => routeParams,
  useRouter: () => ({
    back: mockBack,
    canDismiss: mockCanDismiss,
    dismiss: mockDismiss,
  }),
}));

jest.mock("expo-crypto", () => ({
  randomUUID: () => {
    const g = globalThis as { __doneTestUuidCounter?: number };
    g.__doneTestUuidCounter = (g.__doneTestUuidCounter ?? 0) + 1;
    return `test-done-uuid-${g.__doneTestUuidCounter}`;
  },
}));

// eslint-disable-next-line import/first -- after the mocks above, see comment
import FeltReportDoneScreen from "../../../../app/felt-report/done";

const testSafeAreaMetrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

function renderWithProviders(ui: ReactElement) {
  return render(
    <SafeAreaProvider initialMetrics={testSafeAreaMetrics}>{ui}</SafeAreaProvider>,
  );
}

const SAMPLE_LOCATION: FeltLocation = { quality: "gps", lat: 36.19, lon: 44.01 };

describe("Shared done screen", () => {
  const originalLanguage = i18n.language;

  beforeEach(async () => {
    mockBack.mockClear();
    mockCanDismiss.mockClear();
    mockDismiss.mockClear();
    useFeltQueueStore.setState({ items: [] });
    if (i18n.language !== "en") {
      await i18n.changeLanguage("en");
    }
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage(originalLanguage);
  });

  it("shows the queued message while the report hasn't reached a real backend (PendingTransport, no Supabase configured)", async () => {
    const tier1 = await enqueueTier1Report({
      cartoonLevel: 4,
      location: SAMPLE_LOCATION,
      eventId: "evt-1",
    });
    routeParams.feltReportId = tier1.reportId;

    await act(async () => {
      renderWithProviders(<FeltReportDoneScreen />);
    });

    expect(screen.getByText(i18n.t("felt.done.title"))).toBeTruthy();
    expect(screen.getByText(i18n.t("felt.done.queuedMessage"))).toBeTruthy();
  });

  it("Close leaves the whole flow (not just this screen)", async () => {
    const tier1 = await enqueueTier1Report({
      cartoonLevel: 4,
      location: SAMPLE_LOCATION,
      eventId: "evt-1",
    });
    routeParams.feltReportId = tier1.reportId;
    mockCanDismiss.mockReturnValue(true);

    await act(async () => {
      renderWithProviders(<FeltReportDoneScreen />);
    });

    fireEvent.press(screen.getByRole("button", { name: i18n.t("felt.done.close") }));
    expect(mockCloseFlow).toHaveBeenCalledTimes(1);
    expect(mockDismiss).not.toHaveBeenCalled();
  });
  describe("a report sent without any location (migration 0093)", () => {
    const DEFAULT_LOCATION: FeltLocation = {
      quality: "default",
      lat: 36.19,
      lon: 44.01,
      placeId: "erbil",
    };
    const name = (id: string) => placeDisplayName(gazetteerPlaceById(id)!, "en");

    it("shows the window-1 row, and choosing a town moves the report", async () => {
      const tier1 = await enqueueTier1Report({
        cartoonLevel: 4,
        location: DEFAULT_LOCATION,
        eventId: "evt-1",
      });
      routeParams.feltReportId = tier1.reportId;
      await act(async () => {
        renderWithProviders(<FeltReportDoneScreen />);
      });

      const row = screen.getByRole("button", {
        name: new RegExp(i18n.t("felt.tier1.locationManual", { place: name("erbil") })),
      });
      expect(screen.getByText(i18n.t("felt.tier1.changeLocation"))).toBeTruthy();
      await act(async () => {
        fireEvent.press(row);
      });
      await act(async () => {
        fireEvent.changeText(screen.getByLabelText(i18n.t("placeSearch.label")), "Duhok");
      });
      await act(async () => {
        fireEvent.press(screen.getByTestId("report-place-search-result-duhok"));
      });

      expect(
        screen.getByText(i18n.t("felt.tier1.locationManual", { place: name("duhok") })),
      ).toBeTruthy();
      expect(screen.queryByText(i18n.t("felt.tier1.changeLocation"))).toBeNull();
      const stored = useFeltQueueStore
        .getState()
        .items.find((entry) => entry.tier1.reportId === tier1.reportId);
      expect(stored?.tier1.location).toMatchObject({
        quality: "manual",
        placeId: "duhok",
      });
    });

    it("shows nothing for a report with a real place", async () => {
      for (const location of [
        SAMPLE_LOCATION,
        { ...DEFAULT_LOCATION, quality: "manual" as const },
      ]) {
        const tier1 = await enqueueTier1Report({
          cartoonLevel: 4,
          location,
          eventId: "evt-1",
        });
        routeParams.feltReportId = tier1.reportId;
        await act(async () => {
          renderWithProviders(<FeltReportDoneScreen />);
        });
        expect(screen.queryByTestId("report-place-row")).toBeNull();
        cleanup();
      }
    });
  });
});
