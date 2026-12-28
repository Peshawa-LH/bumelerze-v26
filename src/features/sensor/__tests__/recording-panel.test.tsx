import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import i18n from "@/i18n";

// Focus that a test can take away and give back, as switching tabs does.
let mockFocused = true;
let mockMotionAllowed = true;
const mockPermission = () =>
  Promise.resolve({
    status: mockMotionAllowed ? "granted" : "denied",
    granted: mockMotionAllowed,
    canAskAgain: mockMotionAllowed,
    expires: "never",
  });
const mockFocusListeners = new Set<() => void>();
async function setFocused(focused: boolean) {
  await act(async () => {
    mockFocused = focused;
    mockFocusListeners.forEach((notify) => notify());
  });
}
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require required inside a jest.mock factory
    const { useEffect, useSyncExternalStore } = require("react");
    const focused = useSyncExternalStore(
      (notify: () => void) => {
        mockFocusListeners.add(notify);
        return () => mockFocusListeners.delete(notify);
      },
      () => mockFocused,
    );
    useEffect(() => (focused ? effect() : undefined), [effect, focused]);
  },
}));

type Listener = (reading: { x: number; y: number; z: number }) => void;
let listener: Listener | null = null;

jest.mock("expo-sensors", () => ({
  Accelerometer: {
    isAvailableAsync: () => Promise.resolve(true),
    getPermissionsAsync: () => mockPermission(),
    requestPermissionsAsync: () => mockPermission(),
    setUpdateInterval: jest.fn(),
    addListener: (fn: Listener) => {
      listener = fn;
      return { remove: () => (listener = null) };
    },
  },
}));

const mockSave = jest.fn<Promise<void>, [string, string]>();
jest.mock("../save-recording", () => ({
  saveRecordingText: (text: string, name: string) => mockSave(text, name),
}));

// The live stations have tests of their own; here only the switch matters.
jest.mock("@/features/stations", () => ({ StationsPanel: () => null }));

// eslint-disable-next-line import/first -- after the mocks above
import SensorScreen from "../../../../app/(tabs)/(sensor)/sensor";

const metrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

async function renderScreen(ui: ReactElement) {
  return render(<SafeAreaProvider initialMetrics={metrics}>{ui}</SafeAreaProvider>);
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function press(element: ReturnType<typeof screen.getByText>) {
  await act(async () => {
    fireEvent.press(element);
    await Promise.resolve();
  });
}

describe("Sensor recording panel", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse("2026-09-27T20:15:03.000Z"));
    mockSave.mockReset();
    mockSave.mockResolvedValue(undefined);
    listener = null;
    mockFocused = true;
    mockMotionAllowed = true;
  });

  afterEach(() => {
    cleanup();
    jest.useRealTimers();
  });

  it("records the requested window, summarises it and saves a named text file", async () => {
    await renderScreen(<SensorScreen />);
    await flush();
    expect(listener).not.toBeNull();

    await press(screen.getByText(i18n.t("sensor.recording.duration", { seconds: 10 })));
    await press(screen.getByRole("button", { name: i18n.t("sensor.recording.start") }));
    expect(
      screen.getByText(i18n.t("sensor.recording.countdown", { seconds: 10 })),
    ).toBeTruthy();

    // 50 Hz for 2 s, then stop early.
    await act(async () => {
      for (let i = 0; i < 100; i += 1) {
        jest.advanceTimersByTime(20);
        listener?.({ x: 0.02, y: 0, z: 1 });
      }
    });
    await press(screen.getByText(i18n.t("sensor.recording.stop")));

    const summary = screen.getByText(/100 samples/);
    expect(summary.props.children).toContain("50.0 Hz");

    await press(screen.getByText(i18n.t("sensor.recording.save")));
    await flush();

    expect(mockSave).toHaveBeenCalledTimes(1);
    const [text, name] = mockSave.mock.calls[0]!;
    expect(name).toBe("bumelerze-accel-20260927-201503Z.txt");
    expect(text).toContain("# Bumelerze — phone accelerometer recording");
    expect(text).toContain("# samples: 100");
    expect(
      text
        .trimEnd()
        .split("\n")
        .filter((l) => !l.startsWith("#")),
    ).toHaveLength(100);
    expect(screen.getByText(i18n.t("sensor.recording.saved"))).toBeTruthy();

    await press(screen.getByText(i18n.t("sensor.recording.discard")));
    expect(
      screen.getByRole("button", { name: i18n.t("sensor.recording.start") }),
    ).toBeTruthy();
  });

  it("stops by itself when the window elapses", async () => {
    await renderScreen(<SensorScreen />);
    await flush();

    await press(screen.getByText(i18n.t("sensor.recording.duration", { seconds: 10 })));
    await press(screen.getByRole("button", { name: i18n.t("sensor.recording.start") }));
    await act(async () => {
      for (let i = 0; i < 600; i += 1) {
        jest.advanceTimersByTime(20);
        listener?.({ x: 0, y: 0, z: 1 });
      }
    });

    expect(screen.queryByText(i18n.t("sensor.recording.stop"))).toBeNull();
    expect(screen.getByText(i18n.t("sensor.recording.save"))).toBeTruthy();
    // Only samples inside the 10 s window are kept (~500 at 50 Hz).
    expect(screen.getByText(/(499|50[01]) samples/)).toBeTruthy();
  });

  /** Starts a 10 s recording and delivers two seconds of samples. */
  async function recordTwoSeconds() {
    await renderScreen(<SensorScreen />);
    await flush();
    await press(screen.getByText(i18n.t("sensor.recording.duration", { seconds: 10 })));
    await press(screen.getByRole("button", { name: i18n.t("sensor.recording.start") }));
    await act(async () => {
      for (let i = 0; i < 100; i += 1) {
        jest.advanceTimersByTime(20);
        listener?.({ x: 0, y: 0, z: 1 });
      }
    });
  }

  // Sensor review, 2026-12-27: the recording ran on without samples and then
  // showed "10.0 s", with a hole nobody was told about.
  it("ends the recording when another tab is opened, and says so", async () => {
    await recordTwoSeconds();
    await setFocused(false);
    await act(async () => {
      jest.advanceTimersByTime(4000);
    });
    await setFocused(true);
    await flush();

    expect(screen.queryByText(i18n.t("sensor.recording.stop"))).toBeNull();
    expect(screen.getByText(/^2\.0 s · 100 samples · 50\.0 Hz/)).toBeTruthy();
    expect(screen.getByText(i18n.t("sensor.recording.stoppedByLeaving"))).toBeTruthy();
  });

  it("ends the recording when the app goes to the background", async () => {
    const spy = jest.mocked(AppState.addEventListener);
    spy.mockClear();
    await recordTwoSeconds();
    const changes = spy.mock.calls
      .filter(([type]) => type === "change")
      .map(([, handler]) => handler as (state: AppStateStatus) => void);
    expect(changes.length).toBeGreaterThan(0);
    await act(async () => changes.forEach((change) => change("background")));

    expect(screen.getByText(/^2\.0 s · 100 samples/)).toBeTruthy();
    expect(screen.getByText(i18n.t("sensor.recording.stoppedByLeaving"))).toBeTruthy();
  });

  it("[SE-15] finishes a running recording behind the live stations", async () => {
    await recordTwoSeconds();
    await press(screen.getByText(i18n.t("sensor.mode.stations")));
    expect(listener).not.toBeNull();
    await act(async () => {
      for (let i = 0; i < 450; i += 1) {
        jest.advanceTimersByTime(20);
        listener?.({ x: 0.02, y: 0, z: 1 });
      }
    });
    // Done: only now does the sensor rest.
    expect(listener).toBeNull();
    await press(screen.getByText(i18n.t("sensor.mode.phone")));
    expect(screen.getByText(/^10\.0 s · (499|500) samples/)).toBeTruthy();
    expect(screen.queryByText(i18n.t("sensor.recording.stoppedByLeaving"))).toBeNull();
  });

  it("[SE-14] writes Sorani digits", async () => {
    await i18n.changeLanguage("ckb");
    try {
      await renderScreen(<SensorScreen />);
      await flush();
      expect(screen.getByText(/٣٠ چرکە/)).toBeTruthy();
      await press(screen.getByRole("button", { name: i18n.t("sensor.recording.start") }));
      expect(screen.getByText(/تۆمار دەکرێت… .*[٠-٩]+ چرکە/)).toBeTruthy();
      await act(async () => {
        listener?.({ x: 0.02, y: 0, z: 1 });
        jest.advanceTimersByTime(20);
        listener?.({ x: 0.02, y: 0, z: 1 });
      });
      await press(screen.getByText(i18n.t("sensor.recording.stop")));
      const summary = screen.getByText(/نموونە/);
      expect(String(summary.props.children)).not.toMatch(/[0-9]/);
    } finally {
      await cleanup();
      await i18n.changeLanguage("en");
    }
  });

  it("says nothing about leaving when the recording was stopped by hand", async () => {
    await recordTwoSeconds();
    await press(screen.getByText(i18n.t("sensor.recording.stop")));
    expect(screen.getByText(/100 samples/)).toBeTruthy();
    expect(screen.queryByText(i18n.t("sensor.recording.stoppedByLeaving"))).toBeNull();
  });

  // An iPhone browser asks again for the motion sensor after every return to
  // the tab; the recording that ended on leaving was hidden until then.
  it("still offers the ended recording when the sensor is not running on return", async () => {
    await recordTwoSeconds();
    await setFocused(false);
    mockMotionAllowed = false;
    await setFocused(true);
    await flush();
    expect(screen.queryByTestId("sensor-note")).toBeNull();
    expect(screen.getByText(i18n.t("sensor.recording.stoppedByLeaving"))).toBeTruthy();
    await press(screen.getByText(i18n.t("sensor.recording.save")));
    expect(mockSave).toHaveBeenCalledTimes(1);
    await press(screen.getByText(i18n.t("sensor.recording.discard")));
    // Nothing to record with, so no empty panel is left behind.
    expect(screen.queryByText(i18n.t("sensor.recording.title"))).toBeNull();
  });
});
