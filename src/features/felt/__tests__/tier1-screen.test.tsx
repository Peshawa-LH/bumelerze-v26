import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { AccessibilityInfo, Dimensions, StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import i18n from "@/i18n";
import { encodeEventRegistrationParam } from "../event-registration";
import { CARTOON_LEVELS } from "../types";

/**
 * Window 1 — the panic-time tap (2026-08-15 flow restructure, owner
 * directive: EXACTLY the original tier-1 grid, unchanged tap behavior, but
 * a tap now navigates straight into window 2 instead of showing an in-place
 * confirmation). Everything downstream of the tap (device id, the offline
 * queue, AsyncStorage) runs for REAL here, same "only mock the network/
 * native boundary" philosophy as `features/events/__tests__/home-screen.
 * test.tsx` — this test exercises the actual queueing pipeline, not a
 * mocked stand-in for it.
 */

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockCanDismiss = jest.fn(() => false);
const mockDismiss = jest.fn();

/** Mutable per-test route params — most tests want the original `() => ({})`
 * (no eventId/eventReg, Home usage); the `eventReg` parsing tests below
 * override this before rendering. Reset in `afterEach` so it never leaks
 * between tests. */
let mockSearchParams: Record<string, string | undefined> = {};

const mockCloseFlow = jest.fn();

// The tests tap faster than a person; the guard has its own test.
jest.mock("../tap-guard", () => ({ takeFlowTap: jest.fn(() => true) }));

jest.mock("expo-router", () => ({
  // The flow closes through its parent stack entry (useCloseFeltFlow).
  useNavigation: () => ({
    getParent: () => ({ canGoBack: () => true, goBack: mockCloseFlow }),
  }),
  useLocalSearchParams: () => mockSearchParams,
  useRouter: () => ({
    push: mockPush,
    back: mockBack,
    canDismiss: mockCanDismiss,
    dismiss: mockDismiss,
  }),
}));

// No location permission granted — exercises the manual-town fallback path
// (the v1 spec §4.6: "never blocks submission").
jest.mock("expo-location", () => ({
  PermissionStatus: {
    GRANTED: "granted",
    DENIED: "denied",
    UNDETERMINED: "undetermined",
  },
  Accuracy: { Balanced: 3 },
  getForegroundPermissionsAsync: () => Promise.resolve({ status: "denied" }),
  getLastKnownPositionAsync: () => Promise.resolve(null),
  getCurrentPositionAsync: () => Promise.resolve(null),
}));

jest.mock("expo-crypto", () => ({
  randomUUID: () => {
    const g = globalThis as { __tier1TestUuidCounter?: number };
    g.__tier1TestUuidCounter = (g.__tier1TestUuidCounter ?? 0) + 1;
    return `test-tier1-uuid-${g.__tier1TestUuidCounter}`;
  },
}));

// Imported after the mocks above so the mocked module graph is in place.
// eslint-disable-next-line import/first -- see comment above
import Tier1FeltReportScreen from "../../../../app/felt-report/index";
// eslint-disable-next-line import/first -- see comment above
import { usePrefsStore } from "@/features/onboarding";
// eslint-disable-next-line import/first -- see comment above
import { useFeltQueueStore } from "../queue";

const testSafeAreaMetrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

function renderWithProviders(ui: ReactElement) {
  return render(
    <SafeAreaProvider initialMetrics={testSafeAreaMetrics}>{ui}</SafeAreaProvider>,
  );
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Window 1 — tier-1 felt-report screen", () => {
  const originalLanguage = i18n.language;

  beforeEach(async () => {
    mockPush.mockClear();
    mockBack.mockClear();
    mockCanDismiss.mockClear();
    mockDismiss.mockClear();
    mockSearchParams = {};
    // Fresh queue between tests — this suite intentionally exercises the
    // REAL store (not a mock), so it must not leak state across tests.
    useFeltQueueStore.setState({ items: [] });
    if (i18n.language !== "en") {
      await i18n.changeLanguage("en");
    }
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage(originalLanguage);
  });

  it("renders all 12 IMS-25 level tiles, none disabled", async () => {
    await renderWithProviders(<Tier1FeltReportScreen />);
    await flush();

    for (const level of CARTOON_LEVELS) {
      const label = i18n.t(`felt.tier1.levels.${level}.label`);
      const tile = screen.getByLabelText(`${level}. ${label}`);
      expect(tile).toBeTruthy();
      expect(tile.props.accessibilityState?.disabled).not.toBe(true);
      // A blind user needs to know a tap durably records their report even
      // though the screen is about to navigate away (Phase 5 accessibility
      // audit).
      expect(tile.props.accessibilityHint).toBe(i18n.t("felt.tier1.levelA11yHint"));
    }

    // Levels 10-12 render under the "severe destruction" sub-header
    // (science pack §1.2) — the header text itself is present.
    expect(screen.getByText(i18n.t("felt.tier1.severeDestructionHeader"))).toBeTruthy();
  });

  it("one tap queues a tier-1-only report (the one-tap promise) AND navigates into window 2 (damage)", async () => {
    await renderWithProviders(<Tier1FeltReportScreen />);
    await flush();

    const level5Label = i18n.t("felt.tier1.levels.5.label");
    const tile = screen.getByLabelText(`5. ${level5Label}`);

    await act(async () => {
      fireEvent.press(tile);
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();

    // The report genuinely reached the durable local queue (D8: no report
    // is ever lost) BEFORE navigation — verified via the real (non-mocked)
    // store. This is the "quit after window 1" safety guarantee: even if
    // the user closes the app right here, this record already exists.
    const items = useFeltQueueStore.getState().items;
    expect(items).toHaveLength(1);
    expect(items[0]?.tier1.cartoonLevel).toBe(5);
    expect(items[0]?.tier1.eventId).toBeNull();
    // No fix and no place chosen: only the fallback town (migration 0093).
    expect(items[0]?.tier1.location.quality).toBe("default");
    expect(items[0]?.tier2).toBeNull();

    const createdReportId = items[0]?.tier1.reportId;
    expect(mockPush).toHaveBeenCalledWith(
      expect.objectContaining({
        pathname: "/felt-report/damage",
        params: expect.objectContaining({ feltReportId: createdReportId, eventId: "" }),
      }),
    );
  });

  it("without GPS the location starts at the silent reference place (Hawler) and is 'default' quality (migration 0093: counted, not mapped)", async () => {
    await renderWithProviders(<Tier1FeltReportScreen />);
    await flush();

    expect(screen.getByText("Location: Hawler")).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByLabelText(`5. ${i18n.t("felt.tier1.levels.5.label")}`));
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();
    expect(useFeltQueueStore.getState().items[0]?.tier1.location).toEqual({
      quality: "default",
      lat: 36.19,
      lon: 44.01,
      placeId: "erbil",
    });
  });

  it("picking Hawler itself in 'Change' makes the report 'manual' (the person named it)", async () => {
    await renderWithProviders(<Tier1FeltReportScreen />);
    await flush();
    await act(async () => {
      fireEvent.press(screen.getByText("Change"));
    });
    await flush();
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText("Search for a place"), "Hawler");
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-place-search-result-erbil"));
    });
    await flush();
    await act(async () => {
      fireEvent.press(screen.getByLabelText(`5. ${i18n.t("felt.tier1.levels.5.label")}`));
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();
    expect(useFeltQueueStore.getState().items[0]?.tier1.location.quality).toBe("manual");
  });

  it("starts at the reference place when there is one (nearest town to the last fix)", async () => {
    usePrefsStore.setState({
      referencePlace: { placeId: "slemani", lat: 35.56, lon: 45.43 },
    });
    await renderWithProviders(<Tier1FeltReportScreen />);
    await flush();
    expect(screen.getByText("Location: Slemani")).toBeTruthy();
    usePrefsStore.setState({ referencePlace: null });
  });

  it("'Change' opens the place search; a picked village becomes the manual location and is recorded", async () => {
    await renderWithProviders(<Tier1FeltReportScreen />);
    await flush();

    await act(async () => {
      fireEvent.press(screen.getByText("Change"));
    });
    await flush();
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText("Search for a place"), "Sehbiyax");
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-place-search-result-n9852690211"));
    });
    await flush();

    // The search closes and the line shows the picked place.
    expect(screen.queryByLabelText("Search for a place")).toBeNull();
    expect(screen.getByText("Location: Şehbîyax")).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByLabelText(`5. ${i18n.t("felt.tier1.levels.5.label")}`));
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();
    const location = useFeltQueueStore.getState().items[0]?.tier1.location;
    expect(location).toEqual({
      quality: "manual",
      lat: 33.7502,
      lon: 46.9757,
      placeId: "n9852690211",
    });
  });

  it("announces the queued report to screen readers before navigating on", async () => {
    const announceSpy = jest
      .spyOn(AccessibilityInfo, "announceForAccessibility")
      .mockImplementation(() => undefined);

    await renderWithProviders(<Tier1FeltReportScreen />);
    await flush();

    const level5Label = i18n.t("felt.tier1.levels.5.label");
    const tile = screen.getByLabelText(`5. ${level5Label}`);

    await act(async () => {
      fireEvent.press(tile);
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();

    expect(announceSpy).toHaveBeenCalledWith(i18n.t("felt.tier1.queuedAnnouncement"));

    announceSpy.mockRestore();
  });

  it("'Close' and the 'Location … · Change' row are 44 pt targets (review A-9/B-12)", async () => {
    await renderWithProviders(<Tier1FeltReportScreen />);

    const close = screen.getByRole("button", { name: i18n.t("felt.tier1.close") });
    const closeStyle = StyleSheet.flatten(close.props.style);
    expect(closeStyle.minHeight).toBeGreaterThanOrEqual(44);
    expect(closeStyle.minWidth).toBeGreaterThanOrEqual(44);

    const changeText = await screen.findByText(i18n.t("felt.tier1.changeLocation"));
    const row = changeText.parent;
    expect(StyleSheet.flatten(row?.props.style).minHeight).toBeGreaterThanOrEqual(44);
  });

  it("lets the place wrap beside 'Change' so large text never pushes 'Change' off the screen (parity S5, GAP 3)", async () => {
    await renderWithProviders(<Tier1FeltReportScreen />);

    const changeText = await screen.findByText(i18n.t("felt.tier1.changeLocation"));
    const row = changeText.parent;
    const [place] = row?.children ?? [];
    if (!place || typeof place === "string") {
      throw new Error("the place text is not an element");
    }
    expect(StyleSheet.flatten(place.props.style).flexShrink).toBe(1);
    // "Change" itself never shrinks, and keeps a gap from the wrapped place.
    expect(StyleSheet.flatten(changeText.props.style).flexShrink).toBeUndefined();
    expect(StyleSheet.flatten(row?.props.style).columnGap).toBeGreaterThan(0);
  });

  describe("iOS accessibility text sizes (parity re-check N2: words wrap whole)", () => {
    const setFontScale = (fontScale: number) =>
      Dimensions.set({
        window: { width: 402, height: 874, scale: 3, fontScale },
        screen: { width: 402, height: 874, scale: 3, fontScale },
      });
    afterEach(() => setFontScale(1));

    it("keeps the title beside Close and three cards per row at the ordinary sizes", async () => {
      setFontScale(1.353); // XXXL
      await renderWithProviders(<Tier1FeltReportScreen />);
      const title = screen.getByRole("header", { name: i18n.t("felt.tier1.title") });
      const close = screen.getByRole("button", { name: i18n.t("felt.tier1.close") });
      expect(title.parent).toBe(close.parent);
      const change = await screen.findByText(i18n.t("felt.tier1.changeLocation"));
      expect(StyleSheet.flatten(change.parent?.props.style).flexDirection).toBe("row");
      for (const artwork of screen.getAllByTestId("level-tile-artwork", {
        includeHiddenElements: true,
      })) {
        expect(StyleSheet.flatten(artwork.parent?.props.style).maxWidth).toBeUndefined();
      }
    });

    it("[regression] at Accessibility XL gives the title the full width under Close, and one card per row in English", async () => {
      setFontScale(2.643);
      await renderWithProviders(<Tier1FeltReportScreen />);
      const title = screen.getByRole("header", { name: i18n.t("felt.tier1.title") });
      const close = screen.getByRole("button", { name: i18n.t("felt.tier1.close") });
      // Close sits alone in its row; the title scrolls with the levels.
      expect(close.parent?.children).toHaveLength(1);
      expect(title.parent).not.toBe(close.parent);
      // "Change" under the place, not squeezing it ("Locatio" / "n:" at AX5).
      const change = await screen.findByText(i18n.t("felt.tier1.changeLocation"));
      expect(StyleSheet.flatten(change.parent?.props.style).flexDirection).toBe("column");
      // One card per row ("shaking" no longer splits), the artwork capped.
      const artworks = screen.getAllByTestId("level-tile-artwork", {
        includeHiddenElements: true,
      });
      expect(artworks).toHaveLength(12);
      for (const artwork of artworks) {
        expect(StyleSheet.flatten(artwork.parent?.props.style).maxWidth).toBe(200);
      }
    });
  });

  describe("eventReg route param (migration 0011: FeltReportPill's registration snapshot)", () => {
    it("decodes a valid eventReg param (base64url codec — raw JSON does not survive expo-router URL serialization) onto the queued item's eventRegistration", async () => {
      mockSearchParams = {
        eventId: "us1000abcd",
        eventReg: encodeEventRegistrationParam({
          provider: "usgs",
          providerId: "us1000abcd",
          originTime: 1_700_000_000_000,
          lat: 35.56,
          lon: 45.43,
          depthKm: 10,
          magnitude: 5.4,
          magType: "mww",
          placeName: "32 km SE of Halabja, Iraq",
        }),
      };

      await renderWithProviders(<Tier1FeltReportScreen />);
      await flush();

      const level5Label = i18n.t("felt.tier1.levels.5.label");
      const tile = screen.getByLabelText(`5. ${level5Label}`);
      await act(async () => {
        fireEvent.press(tile);
        await Promise.resolve();
        await Promise.resolve();
      });
      await flush();

      const items = useFeltQueueStore.getState().items;
      expect(items).toHaveLength(1);
      expect(items[0]?.tier1.eventId).toBe("us1000abcd");
      expect(items[0]?.tier1.eventRegistration).toEqual({
        provider: "usgs",
        providerId: "us1000abcd",
        originTime: 1_700_000_000_000,
        lat: 35.56,
        lon: 45.43,
        depthKm: 10,
        magnitude: 5.4,
        magType: "mww",
        placeName: "32 km SE of Halabja, Iraq",
      });
    });

    it("degrades to eventRegistration: null (never throws) when eventReg is malformed JSON", async () => {
      mockSearchParams = { eventId: "us1000abcd", eventReg: "{not valid json" };

      await renderWithProviders(<Tier1FeltReportScreen />);
      await flush();

      const level5Label = i18n.t("felt.tier1.levels.5.label");
      const tile = screen.getByLabelText(`5. ${level5Label}`);
      await act(async () => {
        fireEvent.press(tile);
        await Promise.resolve();
        await Promise.resolve();
      });
      await flush();

      const items = useFeltQueueStore.getState().items;
      expect(items).toHaveLength(1);
      // The one-tap promise still holds even with a corrupt route param —
      // the report is still queued, just without a registration snapshot.
      expect(items[0]?.tier1.eventId).toBe("us1000abcd");
      expect(items[0]?.tier1.eventRegistration).toBeNull();
    });
  });
});
