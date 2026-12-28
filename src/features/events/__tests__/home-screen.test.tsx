import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { AccessibilityInfo, StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { useHomeNoticeStore, type HomeExtras } from "@/features/home-extras";
import { usePrefsStore } from "@/features/onboarding";
import i18n, { isRTLLocale } from "@/i18n";
import type { Event } from "../types";
import type { PossibleEvent } from "../possible";

// Home (app/(tabs)/(home)/index.tsx) is a pushed-navigator screen — it and the
// shared EventListScreen both call `useRouter()`. We don't need real
// navigation for this render test, just a stable no-op.
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
}));

// Only the network-backed query hooks are mocked; EventCard, EventListScreen,
// format.ts, distance.ts etc. all run for real, so this test exercises the
// actual rendering/formatting pipeline against canned data.
//
// `usePossibleEvents` (D26 item 3) and `useNotableTailEvents` (adaptive
// Home-feed policy, the August 2026 update plan §1.1) are mocked here for the
// same reason `useRegionEvents` already is: they're real `useQuery` hooks
// under the hood, and this file's `renderWithProviders` deliberately has no
// `QueryClientProvider` in its tree (see that function below) — mocking
// them keeps every existing test in this file working unchanged, and lets
// the dedicated possible-event test below control its return value
// directly without needing real Supabase env wiring.
const mockUseRegionEvents = jest.fn();
const mockUsePossibleEvents = jest.fn();
const mockUseNotableTailEvents = jest.fn();
jest.mock("@/features/events", () => {
  const actual = jest.requireActual("@/features/events");
  return {
    ...actual,
    useRegionEvents: () => mockUseRegionEvents(),
    usePossibleEvents: () => mockUsePossibleEvents(),
    useNotableTailEvents: () => mockUseNotableTailEvents(),
  };
});

// `EventListScreen` imports `useEventSourceAgencies` by its concrete
// relative path, not the barrel (this feature folder's own convention,
// same reason `EventCard`/`types` are relative imports too) — mocking the
// barrel above does NOT intercept that call, so it needs its own mock here
// for the same "no QueryClientProvider in this file's tree" reason as
// above.
// Mutable so a test can hand the list real corroboration (which is also
// what carries "this event has a published shaking map") without a second
// mock factory.
const mockCorroboration = { current: new Map<string, unknown>() };
jest.mock("../source-corroboration", () => {
  const actual = jest.requireActual("../source-corroboration");
  return {
    ...actual,
    useEventSourceAgencies: () => mockCorroboration.current,
  };
});

// Admin > Home screen (migration 0084): the message and the chosen
// earthquakes come from `useHomeExtras`, a real `useQuery` hook, mocked for
// the same "no QueryClientProvider" reason.
const mockUseHomeExtras = jest.fn();
jest.mock("@/features/home-extras", () => {
  const actual = jest.requireActual("@/features/home-extras");
  return { ...actual, useHomeExtras: () => mockUseHomeExtras() };
});

// Imported after the mocks above so the mocked module graph is in place.
// eslint-disable-next-line import/first -- see comment above
import HomeScreen from "../../../../app/(tabs)/(home)/index";

const testSafeAreaMetrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

function withProviders(ui: ReactElement) {
  return <SafeAreaProvider initialMetrics={testSafeAreaMetrics}>{ui}</SafeAreaProvider>;
}

function renderWithProviders(ui: ReactElement) {
  return render(withProviders(ui));
}

const sampleEvent: Event = {
  id: "us7000abcd",
  bumelerzeId: null,
  originTime: Date.now() - 5 * 60_000, // 5 minutes ago
  lat: 35.56,
  lon: 45.43,
  depthKm: 12,
  magnitude: { value: 4.6, type: "mb" },
  placeName: "32 km SE of Halabja, Iraq",
  provenance: {
    provider: "usgs",
    providerId: "us7000abcd",
    fetchedAt: Date.now(),
    providerUpdatedAt: Date.now(),
  },
  sig: 460,
  isRegional: true,
  url: "https://earthquake.usgs.gov/earthquakes/eventpage/us7000abcd",
};

// Slemani coordinates again (same as sampleEvent) — nearestCities resolves
// this to "Slemani" in every locale's own gazetteer name.
const samplePossibleEvent: PossibleEvent = {
  id: "possible-event-1",
  originTime: Date.now() - 2 * 60_000,
  lat: 35.56,
  lon: 45.43,
  createdAt: Date.now() - 90_000,
  firstReportAt: Date.now() - 3 * 60_000,
  userCount: 9,
};

describe("Home screen (region feed) under the Sorani (RTL) locale", () => {
  const originalLanguage = i18n.language;

  beforeEach(() => {
    mockPush.mockClear();
    mockUseRegionEvents.mockReturnValue({
      events: [sampleEvent],
      isInitialLoading: false,
      isOfflineIsh: false,
      isHardError: false,
      isRefreshing: false,
      dataUpdatedAt: Date.now(),
      skippedCount: 0,
      refetch: jest.fn(),
    });
    // Default: no possible events (the common case) — matches
    // `usePossibleEvents`' own "unconfigured/empty" shape.
    mockUsePossibleEvents.mockReturnValue({ events: [], isReady: false });
    // Default: no notable-tail backfill (the common case — no M>=6 event in
    // the last year). Individual tests override this to exercise the
    // adaptive policy's notable carve-out.
    mockUseNotableTailEvents.mockReturnValue({ events: [] });
    // Default: the registry knows nothing about these events, which is
    // what every pre-existing test in this file assumes.
    mockCorroboration.current = new Map();
    // Default: nothing added by hand on Home.
    mockUseHomeExtras.mockReturnValue({ notice: null, pins: [] });
    useHomeNoticeStore.setState({ hiddenNoticeId: null });
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage(originalLanguage);
  });

  it("renders an event card with Sorani strings and the gazetteer place line", async () => {
    expect(isRTLLocale("ckb")).toBe(true);
    await i18n.changeLanguage("ckb");

    await renderWithProviders(<HomeScreen />);

    // Screen title renders in Sorani.
    expect(screen.getByText("ماڵەوە")).toBeTruthy();

    // The raw USGS place string is gone — replaced by our own gazetteer
    // place line (the UI backlog wave 5 item 3). The event's coordinates are
    // Slemani's own, so the nearest-gazetteer-city phrase names Slemani in
    // Sorani and carries the Kurdistan (Iraq) region label.
    expect(screen.queryByText("32 km SE of Halabja, Iraq")).toBeNull();
    expect(screen.getByText(/سلێمانی/)).toBeTruthy();
    expect(screen.getByText(/کوردستان \(عێراق\)/)).toBeTruthy();

    // Magnitude digit-localizes to Eastern Arabic-Indic in Sorani
    // (the UI backlog wave 5 item 1 — reverses the design language §3.2's
    // earlier "always Latin" call, per Peshawa's native-speaker review).
    expect(screen.getByText("٤.٦ پلە")).toBeTruthy();

    // Source tag (TagRow's fallback provider chip, no corroboration data
    // mocked in this test) — hidden from the a11y tree individually (the
    // card's own combined `accessibilityLabel` is what a screen reader
    // hears), same `includeHiddenElements` convention as
    // `ShakeMapView.test.tsx`/`FeltMapView.test.tsx`.
    expect(screen.getByText("USGS", { includeHiddenElements: true })).toBeTruthy();
  });

  it("shows exactly three header links (World, Significant, Historical) with Catalog removed (owner 2026-08-21: header felt crowded on a phone)", async () => {
    await renderWithProviders(<HomeScreen />);

    expect(screen.getByRole("button", { name: "World" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Significant" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Historical" })).toBeTruthy();
    // Catalog is reachable one tap further in, from Historical's own footer
    // link (`app/(tabs)/(home,map,sensor,profile,settings)/historical.tsx`) — not from this header row anymore.
    expect(screen.queryByRole("button", { name: "Catalog" })).toBeNull();
  });

  it("gives each header link a 44 pt row, not an 18 px line with a slop (review A-9)", async () => {
    await renderWithProviders(<HomeScreen />);

    for (const name of ["World", "Significant", "Historical"]) {
      const link = screen.getByRole("button", { name });
      expect(StyleSheet.flatten(link.props.style).minHeight).toBeGreaterThanOrEqual(44);
      expect(link.props.hitSlop).toBeUndefined();
    }
  });

  it("lets the three links move under the title and wrap at large text sizes instead of running off the screen (parity S5, GAP 3)", async () => {
    await renderWithProviders(<HomeScreen />);

    // React Native does not shrink a box by default: at iOS's accessibility
    // text sizes the links kept their one-line width and were cut
    // ("World Sig…") instead of wrapping.
    const links = screen.getByRole("button", { name: "World" }).parent;
    expect(StyleSheet.flatten(links?.props.style)).toMatchObject({
      flexShrink: 1,
      flexWrap: "wrap",
    });
    const header = links?.parent;
    expect(StyleSheet.flatten(header?.props.style).flexWrap).toBe("wrap");
  });

  it("[A2-3] moves the links to a line of their own under the title once they wrap beside it", async () => {
    await renderWithProviders(<HomeScreen />);
    const links = screen.getByTestId("home-header-links");
    expect(StyleSheet.flatten(links.props.style).width).toBeUndefined();

    // One 44 pt row: they fit beside the title, nothing changes.
    await fireEvent(links, "layout", { nativeEvent: { layout: { x: 0, y: 0, width: 220, height: 44 } } });
    expect(StyleSheet.flatten(screen.getByTestId("home-header-links").props.style).width).toBeUndefined();

    // Two rows beside the title (Sorani at Android's 130 % text: one word
    // dropped to a line of its own): the group takes the whole next line.
    await fireEvent(links, "layout", { nativeEvent: { layout: { x: 0, y: 0, width: 140, height: 88 } } });
    expect(StyleSheet.flatten(screen.getByTestId("home-header-links").props.style)).toMatchObject({
      width: "100%",
      flexShrink: 0,
    });
  });

  it("pushes /world from the World header link", async () => {
    await renderWithProviders(<HomeScreen />);

    fireEvent.press(screen.getByRole("button", { name: "World" }));

    expect(mockPush).toHaveBeenCalledWith("/world");
  });

  it("hides sub-3.0 micro-events from the Home list (owner directive 2026-08-16 display floor) while keeping M>=3 events", async () => {
    const microEvent: Event = {
      ...sampleEvent,
      id: "emsc-micro-1",
      magnitude: { value: 1.8, type: "ml" },
      provenance: {
        ...sampleEvent.provenance,
        provider: "emsc",
        providerId: "emsc-micro-1",
      },
    };
    mockUseRegionEvents.mockReturnValue({
      events: [microEvent, sampleEvent],
      isInitialLoading: false,
      isOfflineIsh: false,
      isHardError: false,
      isRefreshing: false,
      dataUpdatedAt: Date.now(),
      skippedCount: 0,
      refetch: jest.fn(),
    });

    await i18n.changeLanguage("ckb");
    await renderWithProviders(<HomeScreen />);

    // The M4.6 card renders; the M1.8 card does not.
    expect(screen.getByText("٤.٦ پلە")).toBeTruthy();
    expect(screen.queryByText("١.٨ پلە")).toBeNull();
  });

  it("shows the region-feed empty state (still in Sorani) when there are no cached events", async () => {
    mockUseRegionEvents.mockReturnValue({
      events: [],
      isInitialLoading: false,
      isOfflineIsh: false,
      isHardError: false,
      isRefreshing: false,
      dataUpdatedAt: Date.now(),
      skippedCount: 0,
      refetch: jest.fn(),
    });

    await i18n.changeLanguage("ckb");
    await renderWithProviders(<HomeScreen />);

    expect(
      screen.getByText("لەم دواییانە هیچ بوومەلەرزەیەک لە هەرێمەکەتدا تۆمار نەکراوە."),
    ).toBeTruthy();
  });

  it("renders no possible-event card when usePossibleEvents reports unconfigured/empty (the default)", async () => {
    await renderWithProviders(<HomeScreen />);

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renders a distinct possible-event card ABOVE the event list when one is active (D26 item 3)", async () => {
    mockUsePossibleEvents.mockReturnValue({
      events: [samplePossibleEvent],
      isReady: true,
    });

    await i18n.changeLanguage("ckb");
    await renderWithProviders(<HomeScreen />);

    const card = screen.getByRole("alert");
    expect(card).toBeTruthy();
    // Nearest-city phrasing, localized (Sorani "Slemani" — same gazetteer
    // name the M4.6 event card elsewhere in this file already asserts on).
    expect(card.props.accessibilityLabel).toMatch(/سلێمانی/);

    // The card's own message text also renders visibly (not just in the
    // a11y label) — matched as the exact templated string (not a bare
    // substring regex) since the M4.6 event card's own place line ALSO
    // contains "سلێمانی" in this same render tree.
    const expectedMessage = i18n.t("home.possibleEvent.freshTitle", { city: "سلێمانی" });
    expect(screen.getByText(expectedMessage)).toBeTruthy();
  });

  it("renders the possible-event card's unknown-area fallback text far from any gazetteer city", async () => {
    mockUsePossibleEvents.mockReturnValue({
      events: [{ ...samplePossibleEvent, lat: 0, lon: 0 }],
      isReady: true,
    });

    await renderWithProviders(<HomeScreen />);

    expect(
      screen.getByText(i18n.t("home.possibleEvent.freshTitleUnknownArea", { lng: "en" })),
    ).toBeTruthy();
  });

  it("gives the persistent felt-report pill an accessibilityHint explaining what tapping it does (the design language §8, Phase 5 accessibility audit)", async () => {
    await renderWithProviders(<HomeScreen />);

    const pill = screen.getByRole("button", { name: i18n.t("felt.pill.label") });
    expect(pill.props.accessibilityHint).toBe(i18n.t("felt.pill.hint"));
  });

  it("marks the offline banner as an assertive/polite live region so a screen reader hears the stale-data state (Phase 5 accessibility audit)", async () => {
    mockUseRegionEvents.mockReturnValue({
      events: [sampleEvent],
      isInitialLoading: false,
      isOfflineIsh: true,
      isHardError: false,
      isRefreshing: false,
      dataUpdatedAt: Date.now(),
      skippedCount: 0,
      refetch: jest.fn(),
    });

    await renderWithProviders(<HomeScreen />);

    const banner = screen.getByText(/you're offline/i, { exact: false }).parent;
    expect(banner?.props.accessibilityLiveRegion).toBe("polite");
  });

  it("announces the offline state via AccessibilityInfo too, for VoiceOver (which ignores accessibilityLiveRegion)", async () => {
    const announceSpy = jest
      .spyOn(AccessibilityInfo, "announceForAccessibility")
      .mockImplementation(() => undefined);

    mockUseRegionEvents.mockReturnValue({
      events: [sampleEvent],
      isInitialLoading: false,
      isOfflineIsh: true,
      isHardError: false,
      isRefreshing: false,
      dataUpdatedAt: Date.now(),
      skippedCount: 0,
      refetch: jest.fn(),
    });

    await renderWithProviders(<HomeScreen />);

    expect(announceSpy).toHaveBeenCalledWith(i18n.t("events.offlineAnnouncement"));
    announceSpy.mockRestore();
  });

  describe("new-earthquake announcement (review E-10)", () => {
    const refreshedEvent: Event = {
      ...sampleEvent,
      id: "us7000new1",
      originTime: Date.now() - 60_000,
      magnitude: { value: 4.1, type: "mb" },
      provenance: { ...sampleEvent.provenance, providerId: "us7000new1" },
    };

    function feed(events: Event[], dataUpdatedAt: number) {
      mockUseRegionEvents.mockReturnValue({
        events,
        isInitialLoading: false,
        isOfflineIsh: false,
        isHardError: false,
        isRefreshing: false,
        dataUpdatedAt,
        skippedCount: 0,
        refetch: jest.fn(),
      });
    }

    it("announces how many earthquakes a completed refresh added, in the reader's language", async () => {
      const announceSpy = jest
        .spyOn(AccessibilityInfo, "announceForAccessibility")
        .mockImplementation(() => undefined);
      await i18n.changeLanguage("ckb");
      feed([sampleEvent], 1_000);
      const view = await renderWithProviders(<HomeScreen />);
      // The first population is not news.
      expect(announceSpy).not.toHaveBeenCalled();

      feed([refreshedEvent, sampleEvent], 2_000);
      await view.rerender(withProviders(<HomeScreen />));

      expect(announceSpy).toHaveBeenCalledTimes(1);
      expect(announceSpy).toHaveBeenCalledWith("بوومەلەرزەیەکی نوێ لە لیستەکەدایە");
      announceSpy.mockRestore();
    });

    it("[HE-8] the age of an earthquake keeps counting without a new answer", async () => {
      jest.useFakeTimers();
      try {
        await i18n.changeLanguage("en");
        feed([{ ...sampleEvent, originTime: Date.now() - 3 * 3_600_000 }], 1_000);
        const view = await renderWithProviders(<HomeScreen />);
        expect(view.getByText(/3h ago/)).toBeTruthy();
        await act(async () => {
          await jest.advanceTimersByTimeAsync(2 * 3_600_000);
        });
        expect(view.getByText(/5h ago/)).toBeTruthy();
      } finally {
        jest.useRealTimers();
      }
    });

    it("says nothing when a refresh adds no event, or when the list changes without a fetch", async () => {
      const announceSpy = jest
        .spyOn(AccessibilityInfo, "announceForAccessibility")
        .mockImplementation(() => undefined);
      await i18n.changeLanguage("en");
      feed([sampleEvent], 1_000);
      const view = await renderWithProviders(<HomeScreen />);

      // Same events, newer fetch: nothing new.
      feed([sampleEvent], 2_000);
      await view.rerender(withProviders(<HomeScreen />));
      // The notable-tail pool arriving later changes the list without a new
      // fetch time: old news, remembered but not spoken.
      mockUseNotableTailEvents.mockReturnValue({
        events: [
          {
            ...refreshedEvent,
            id: "notable-old",
            originTime: Date.now() - 200 * 24 * 60 * 60_000,
            magnitude: { value: 6.2, type: "mw" },
          },
        ],
      });
      await view.rerender(withProviders(<HomeScreen />));
      expect(announceSpy).not.toHaveBeenCalled();

      // A real newcomer after that is counted once, in English.
      feed([refreshedEvent, sampleEvent], 3_000);
      await view.rerender(withProviders(<HomeScreen />));
      expect(announceSpy).toHaveBeenCalledTimes(1);
      expect(announceSpy).toHaveBeenCalledWith("1 new earthquake in the list");
      announceSpy.mockRestore();
    });
  });

  it("passes no dir prop to the card: the web app root sets the reading direction (AppRoot.web.tsx)", async () => {
    await i18n.changeLanguage("ckb");
    await renderWithProviders(<HomeScreen />);

    const card = screen.getByTestId(`event-card-${sampleEvent.id}`);
    expect(card.props.dir).toBeUndefined();
  });

  /** The card tells a reader, at a glance, whether Bumelerze has computed
   * a shaking map for an event — the same pill treatment as the source tag
   * (owner directive 2026-09-23). */
  it("tags an event whose shaking map has been published", async () => {
    await i18n.changeLanguage("en");
    mockCorroboration.current = new Map([
      [sampleEvent.id, { agencies: ["USGS"], hasShakemap: true }],
    ]);

    await renderWithProviders(<HomeScreen />);

    expect(screen.getByText("shakemap", { includeHiddenElements: true })).toBeTruthy();
  });

  it("does not tag an event with no published map", async () => {
    await i18n.changeLanguage("en");
    mockCorroboration.current = new Map([
      [sampleEvent.id, { agencies: ["USGS"], hasShakemap: false }],
    ]);

    await renderWithProviders(<HomeScreen />);

    expect(screen.queryByText("shakemap", { includeHiddenElements: true })).toBeNull();
  });

  it("does not tag an event the registry has no entry for", async () => {
    // Absent data is absent knowledge, never "no map" — a Supabase outage
    // must not claim an event has nothing.
    await i18n.changeLanguage("en");
    mockCorroboration.current = new Map();

    await renderWithProviders(<HomeScreen />);

    expect(screen.queryByText("shakemap", { includeHiddenElements: true })).toBeNull();
  });

  it("shows the calm 'Be ready' card above the list until it is dismissed (D79)", async () => {
    await i18n.changeLanguage("en");
    usePrefsStore.setState({ beReadyHidden: false });

    await renderWithProviders(<HomeScreen />);
    expect(screen.getByTestId("be-ready-card")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("be-ready-open"));
    expect(mockPush).toHaveBeenCalledWith("/safety");

    await fireEvent.press(screen.getByTestId("be-ready-dismiss"));
    expect(screen.queryByTestId("be-ready-card")).toBeNull();
  });

  it("lets the 'Be ready' and possible-event cards scroll with the feed while the title row and links stay fixed (review A-19)", async () => {
    await i18n.changeLanguage("en");
    usePrefsStore.setState({ beReadyHidden: false });
    mockUsePossibleEvents.mockReturnValue({
      events: [samplePossibleEvent],
      isReady: true,
    });

    await renderWithProviders(<HomeScreen />);

    function insideList(element: { parent: unknown } | null): boolean {
      let node = element as { parent: unknown; props?: { testID?: string } } | null;
      while (node) {
        if (node.props?.testID === "event-list") {
          return true;
        }
        node = node.parent as typeof node;
      }
      return false;
    }

    expect(insideList(screen.getByTestId("be-ready-card"))).toBe(true);
    expect(insideList(screen.getByRole("alert"))).toBe(true);
    expect(insideList(screen.getByTestId(`event-card-${sampleEvent.id}`))).toBe(true);
    expect(insideList(screen.getByText("Home"))).toBe(false);
    expect(insideList(screen.getByRole("button", { name: "World" }))).toBe(false);
  });

  it("shows no 'Be ready' card once the Safety guide has been opened", async () => {
    await i18n.changeLanguage("en");
    usePrefsStore.setState({ beReadyHidden: true });

    await renderWithProviders(<HomeScreen />);
    expect(screen.queryByTestId("be-ready-card")).toBeNull();
  });
  describe("Admin > Home screen (migration 0084)", () => {
    const LATER = () => Date.now() + 86_400_000;
    const notice = (kind: "info" | "important"): HomeExtras["notice"] => ({
      id: "n1",
      kind,
      texts: { en: "Stay away from damaged buildings.", ckb: "لە بیناکان دوور بکەوە" },
      startsAt: Date.now() - 60_000,
      endsAt: LATER(),
    });

    it("shows the message at the very top, above 'Be ready', in the reader's language (owner choice 4)", async () => {
      await i18n.changeLanguage("ckb");
      usePrefsStore.setState({ beReadyHidden: false });
      mockUseHomeExtras.mockReturnValue({ notice: notice("important"), pins: [] });
      await renderWithProviders(<HomeScreen />);
      expect(screen.getByTestId("home-notice-title")).toHaveTextContent(
        i18n.t("home.notice.titleImportant"),
      );
      expect(screen.getByTestId("home-notice-text")).toHaveTextContent(
        "لە بیناکان دوور بکەوە",
      );
      // In the order they are drawn.
      expect(
        screen
          .getAllByTestId(/^(home-notice|be-ready-card)$/)
          .map((node) => node.props.testID),
      ).toEqual(["home-notice", "be-ready-card"]);
    });

    it("falls back to English for a language the message lacks (owner choice 3)", async () => {
      await i18n.changeLanguage("ar");
      mockUseHomeExtras.mockReturnValue({ notice: notice("info"), pins: [] });
      await renderWithProviders(<HomeScreen />);
      expect(screen.getByTestId("home-notice-title")).toHaveTextContent(
        i18n.t("home.notice.title"),
      );
      expect(screen.getByTestId("home-notice-text")).toHaveTextContent(
        "Stay away from damaged buildings.",
      );
      expect(
        StyleSheet.flatten(screen.getByTestId("home-notice-text").props.style),
      ).toMatchObject({
        writingDirection: "ltr",
      });
    });

    it("hides the message on this phone until a new one is posted (owner choice 2)", async () => {
      await i18n.changeLanguage("en");
      mockUseHomeExtras.mockReturnValue({ notice: notice("info"), pins: [] });
      await renderWithProviders(<HomeScreen />);
      await fireEvent.press(screen.getByRole("button", { name: "Hide this message" }));
      expect(screen.queryByTestId("home-notice")).toBeNull();
      expect(useHomeNoticeStore.getState().hiddenNoticeId).toBe("n1");
    });

    it("shows no message after its end time, also offline", async () => {
      mockUseHomeExtras.mockReturnValue({
        notice: { ...notice("info")!, endsAt: Date.now() - 1 },
        pins: [],
      });
      await renderWithProviders(<HomeScreen />);
      expect(screen.queryByTestId("home-notice")).toBeNull();
    });

    it("puts a chosen earthquake the list would hide at the top, tagged, and does not repeat the feed's copy", async () => {
      await i18n.changeLanguage("en");
      // Older than the Home window and below its floor: the policy alone
      // would never show it.
      const old: Event = {
        ...sampleEvent,
        id: "us6000old",
        bumelerzeId: "bml2025x09",
        originTime: Date.now() - 400 * 86_400_000,
        magnitude: { value: 2.4, type: "ml" },
        provenance: { ...sampleEvent.provenance, providerId: "us6000old" },
      };
      mockUseHomeExtras.mockReturnValue({
        notice: null,
        pins: [
          {
            registryId: "u-old",
            event: old,
            providerIds: ["us6000old"],
            endsAt: LATER(),
          },
          // The feed's own event, chosen too: shown once, at the top.
          {
            registryId: "u-1",
            event: { ...sampleEvent, id: "emsc-1" },
            providerIds: ["emsc-1", sampleEvent.id],
            endsAt: LATER(),
          },
        ],
      });
      await renderWithProviders(<HomeScreen />);
      const cards = screen
        .getAllByTestId(/^event-card-/)
        .map((card) => card.props.testID);
      expect(cards).toEqual([`event-card-${old.id}`, `event-card-${sampleEvent.id}`]);
      expect(screen.getByTestId(`event-card-${old.id}`).props.accessibilityLabel).toMatch(
        /Chosen by Bumelerze/,
      );
      expect(
        screen.getAllByText("Chosen by Bumelerze", { includeHiddenElements: true }),
      ).toHaveLength(2);
      // Over 30 days old: its date, not "400d ago".
      const oldCard = screen.getByTestId(`event-card-${old.id}`);
      expect(oldCard).not.toHaveTextContent(/d ago/);
      expect(oldCard).toHaveTextContent(
        new RegExp(String(new Date(old.originTime).getFullYear())),
      );
      expect(screen.getByTestId(`event-card-${sampleEvent.id}`)).toHaveTextContent(
        /m ago/,
      );
    });

    it("drops a chosen earthquake after its end time", async () => {
      await i18n.changeLanguage("en");
      mockUseHomeExtras.mockReturnValue({
        notice: null,
        pins: [
          {
            registryId: "u-1",
            event: sampleEvent,
            providerIds: [sampleEvent.id],
            endsAt: Date.now() - 120_000,
          },
        ],
      });
      await renderWithProviders(<HomeScreen />);
      expect(
        screen.queryByText("Chosen by Bumelerze", { includeHiddenElements: true }),
      ).toBeNull();
      expect(screen.getByTestId(`event-card-${sampleEvent.id}`)).toBeTruthy();
    });
  });

  describe("earthquakes hidden for everyone (migration 0085)", () => {
    // A second card for the sample earthquake: EMSC's copy, registered on
    // its own (40 s off, so the phone's merge keeps both), hidden in favour
    // of the USGS card; and a quarry blast hidden as not real.
    const secondCard: Event = {
      ...sampleEvent,
      id: "20261126_0000042",
      originTime: sampleEvent.originTime + 40_000,
      provenance: {
        ...sampleEvent.provenance,
        provider: "emsc",
        providerId: "20261126_0000042",
      },
    };
    const blast: Event = {
      ...sampleEvent,
      id: "us7000blst",
      originTime: Date.now() - 60_000,
      lat: 36.1,
      lon: 44.2,
      provenance: { ...sampleEvent.provenance, providerId: "us7000blst" },
    };
    const hidden = [
      {
        bumelerzeId: "bml2026x02",
        providerIds: ["20261126_0000042"],
        reasonKind: "duplicate" as const,
        kept: { bumelerzeId: "bml2026x01", providerIds: [sampleEvent.id] },
      },
      {
        bumelerzeId: "bml2026x03",
        providerIds: ["us7000blst", "crowd-sy7d-29468400"],
        reasonKind: "removed" as const,
        kept: null,
      },
    ];

    beforeEach(async () => {
      await i18n.changeLanguage("en");
      mockUseRegionEvents.mockReturnValue({
        events: [blast, secondCard, sampleEvent],
        isInitialLoading: false,
        isOfflineIsh: false,
        isHardError: false,
        isRefreshing: false,
        dataUpdatedAt: Date.now(),
        skippedCount: 0,
        refetch: jest.fn(),
      });
      mockUseHomeExtras.mockReturnValue({ notice: null, pins: [], hidden });
    });

    it("leaves the hidden ones out of the list and keeps the card that stays", async () => {
      await renderWithProviders(<HomeScreen />);
      const cards = screen
        .getAllByTestId(/^event-card-/)
        .map((card) => card.props.testID);
      expect(cards).toEqual([`event-card-${sampleEvent.id}`]);
    });

    it("never points the felt-report pill at a hidden earthquake", async () => {
      // The blast is the newest regional event: before 0085 the pill
      // would have sent the report to it.
      await renderWithProviders(<HomeScreen />);
      fireEvent.press(screen.getByRole("button", { name: i18n.t("felt.pill.label") }));
      expect(mockPush).toHaveBeenCalledWith(
        expect.objectContaining({
          pathname: "/felt-report",
          params: expect.objectContaining({ eventId: sampleEvent.id }),
        }),
      );
    });

    it("never shows a hidden earthquake as a chosen one", async () => {
      mockUseHomeExtras.mockReturnValue({
        notice: null,
        pins: [
          {
            registryId: "u-blast",
            event: blast,
            providerIds: ["us7000blst"],
            endsAt: Date.now() + 86_400_000,
          },
        ],
        hidden,
      });
      await renderWithProviders(<HomeScreen />);
      expect(
        screen.queryByText("Chosen by Bumelerze", { includeHiddenElements: true }),
      ).toBeNull();
      expect(screen.queryByTestId("event-card-us7000blst")).toBeNull();
    });

    it("leaves a hidden possible earthquake out, by its crowd source id", async () => {
      mockUsePossibleEvents.mockReturnValue({
        events: [
          {
            ...samplePossibleEvent,
            id: "p-hidden",
            providerIds: ["crowd-sy7d-29468400"],
          },
        ],
        isReady: true,
      });
      await renderWithProviders(<HomeScreen />);
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("still shows everything with a saved copy from before 26.5.2 (no hidden list)", async () => {
      mockUseHomeExtras.mockReturnValue({ notice: null, pins: [] });
      await renderWithProviders(<HomeScreen />);
      expect(screen.getAllByTestId(/^event-card-/)).toHaveLength(3);
    });
  });
});
