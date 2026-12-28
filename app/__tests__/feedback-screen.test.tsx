import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { ReactElement } from "react";
import { StyleSheet, type ViewStyle } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import i18n from "@/i18n";
import { PhotoUnusableError } from "@/lib/photo-unusable";
import {
  FEEDBACK_PHOTO_MAX_COUNT,
  keepFeedbackDraft,
  useFeedbackQueueStore,
} from "@/features/feedback";

/**
 * Feedback screen (owner directive, see `src/features/feedback/queue.ts`'s
 * own header for the full quote). Mirrors
 * `src/features/felt/__tests__/details-screen.test.tsx`'s photo-picker mock
 * shape and `act(async () => { fireEvent.press(...); await Promise.resolve();
 * ... })` convention for any press that triggers an async handler (the
 * picker's own resolved promise, `enqueueFeedback`'s AsyncStorage-backed
 * `getDeviceId()`/queue write) — a bare synchronous `fireEvent.press`
 * followed by a fixed number of ticks outside `act()` left a state update
 * landing outside any act-tracked scope here, corrupting the shared
 * react-test-renderer root for whichever test ran next. The `expo-router`
 * mock covers `Stack.Screen` + `useRouter` — this screen uses both.
 *
 * No Supabase env vars are set in this test environment
 * (`isSupabaseConfigured()` is false), so `enqueueFeedback` resolves through
 * `PendingFeedbackTransport` — the queue item settles into
 * "awaiting-backend", never "submitted". This is exactly the env-gating
 * case the brief calls out: the confirmation screen must never claim
 * the feedback was sent under that condition.
 *
 * Multi-photo (migration 0021 wave): the picker mock now returns however
 * many `assets` a test configures — `launchImageLibraryAsync` is a single
 * call whether the user picked one screenshot or several, mirroring how
 * `expo-image-picker`'s own `allowsMultipleSelection` API works.
 */

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockCanGoBack = jest.fn(() => true);
const mockCanDismiss = jest.fn(() => false);
const mockDismiss = jest.fn();
let mockSearchParams: Record<string, string> = {};

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockSearchParams,
  useRouter: () => ({
    push: mockPush,
    back: mockBack,
    canGoBack: () => mockCanGoBack(),
    replace: mockReplace,
    canDismiss: mockCanDismiss,
    dismiss: mockDismiss,
  }),
  Stack: Object.assign(() => null, {
    Screen: () => null,
  }),
}));

const mockLaunchImageLibraryAsync = jest.fn();
jest.mock("expo-image-picker", () => ({
  MediaTypeOptions: { Images: "Images" },
  launchImageLibraryAsync: (...args: unknown[]) => mockLaunchImageLibraryAsync(...args),
}));

// The phone's re-save (downscale + JPEG, which drops the place a photo was
// taken) has its own tests in `src/lib/__tests__/durable-photo-file.test.ts`.
// Here it works and keeps the picked uri, unless a test makes it refuse the
// photo (security audit APP-10).
const mockWriteDurablePhoto = jest.fn(async (asset: { uri: string }) => asset.uri);
jest.mock("@/lib/durable-photo-file", () => ({
  writeDurablePhotoFile: (asset: { uri: string }) => mockWriteDurablePhoto(asset),
  releaseDurablePhoto: jest.fn(),
  releaseAllDurablePhotos: jest.fn(),
}));

jest.mock("expo-crypto", () => ({
  randomUUID: () => {
    const g = globalThis as { __feedbackScreenTestUuidCounter?: number };
    g.__feedbackScreenTestUuidCounter = (g.__feedbackScreenTestUuidCounter ?? 0) + 1;
    return `test-feedback-screen-uuid-${g.__feedbackScreenTestUuidCounter}`;
  },
}));

// Imported after the mocks above so the mocked module graph is in place.
// eslint-disable-next-line import/first -- see comment above
import FeedbackScreen from "../feedback";

const testSafeAreaMetrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

function renderWithProviders(ui: ReactElement) {
  return render(
    <SafeAreaProvider initialMetrics={testSafeAreaMetrics}>{ui}</SafeAreaProvider>,
  );
}

/** Flushes a handful of microtask AND macrotask turns from inside an active
 * `act()` scope — covers both plain `Promise.resolve()` chains (the picker
 * mock) and `setTimeout`-based ones (AsyncStorage's mock), matching
 * `app/__tests__/settings-permissions.test.tsx`'s own `flush()` helper. */
async function flush() {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Presses a button and flushes whatever async handler it triggers, all
 * inside ONE `act()` scope — see this file's header comment for why a bare
 * `fireEvent.press` isn't enough for the two async presses this screen has
 * (add screenshot, submit). */
async function pressAndFlush(button: ReturnType<typeof screen.getByRole>) {
  await act(async () => {
    fireEvent.press(button);
    await flush();
  });
}

function mockPickerAssets(uris: string[]) {
  mockLaunchImageLibraryAsync.mockResolvedValueOnce({
    canceled: false,
    assets: uris.map((uri) => ({ uri })),
  });
}

/** Presses whichever of the two photo-picker triggers is currently shown —
 * "Add screenshots" (no photos yet) or "Add more" (at least one already
 * attached) — the cap-reached state hides both, so callers should not use
 * this once at the limit. */
async function addScreenshots() {
  const button =
    screen.queryByRole("button", { name: i18n.t("feedback.photo.addLabel") }) ??
    screen.getByRole("button", { name: i18n.t("feedback.photo.addMoreLabel") });
  await pressAndFlush(button);
}

function removeThumbnailButton(index: number) {
  return screen.getByRole("button", {
    name: i18n.t("feedback.photo.removeThumbnailLabel", { index }),
  });
}

async function submit() {
  await pressAndFlush(screen.getByRole("button", { name: i18n.t("feedback.submit") }));
}

describe("Feedback screen", () => {
  const originalLanguage = i18n.language;

  beforeEach(async () => {
    keepFeedbackDraft(null);
    mockPush.mockClear();
    mockSearchParams = {};
    mockBack.mockClear();
    mockDismiss.mockClear();
    mockCanDismiss.mockReset().mockReturnValue(false);
    mockLaunchImageLibraryAsync.mockReset();
    useFeedbackQueueStore.setState({ items: [] });
    if (i18n.language !== "en") {
      await i18n.changeLanguage("en");
    }
  });

  afterEach(async () => {
    // Awaited (unlike most of this repo's other screen tests' plain
    // `cleanup()`): `cleanup()` is itself async (it awaits each queued
    // `unmount()`, its own `act()` call) — leaving it un-awaited let the
    // unmount race the next test's own render() call.
    await cleanup();
    await i18n.changeLanguage(originalLanguage);
  });

  it("disables Submit until a message is entered", async () => {
    await renderWithProviders(<FeedbackScreen />);

    expect(
      screen.getByRole("button", { name: i18n.t("feedback.submit") }).props
        .accessibilityState?.disabled,
    ).toBe(true);

    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(i18n.t("feedback.messageLabel")),
        "Something is broken.",
      );
    });

    expect(
      screen.getByRole("button", { name: i18n.t("feedback.submit") }).props
        .accessibilityState?.disabled,
    ).toBe(false);
  });

  it("[PS-15] keeps what was typed when the person goes back and returns, until it is sent", async () => {
    await renderWithProviders(<FeedbackScreen />);
    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(i18n.t("feedback.messageLabel")),
        "The map is slow",
      );
    });
    await cleanup();
    await renderWithProviders(<FeedbackScreen />);
    expect(screen.getByLabelText(i18n.t("feedback.messageLabel")).props.value).toBe(
      "The map is slow",
    );
    await act(async () => {
      fireEvent.press(screen.getByRole("button", { name: i18n.t("feedback.submit") }));
      await flush();
    });
    await cleanup();
    await renderWithProviders(<FeedbackScreen />);
    expect(screen.getByLabelText(i18n.t("feedback.messageLabel")).props.value).toBe("");
  });

  it("[PS-8] Close opens Settings when there is nothing to go back to", async () => {
    mockCanGoBack.mockReturnValue(false);
    await renderWithProviders(<FeedbackScreen />);
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(i18n.t("feedback.messageLabel")), "Hi");
    });
    await act(async () => {
      fireEvent.press(screen.getByRole("button", { name: i18n.t("feedback.submit") }));
      await flush();
    });
    fireEvent.press(
      screen.getByRole("button", { name: i18n.t("feedback.confirmation.close") }),
    );
    expect(mockReplace).toHaveBeenCalledWith("/settings");
    mockCanGoBack.mockReturnValue(true);
  });

  it("[PS-10, PS-11] the remove cross is 44 px, and Sorani reads Sorani digits", async () => {
    await act(async () => {
      await i18n.changeLanguage("ckb");
    });
    mockPickerAssets(["file:///tmp/screenshot.jpg"]);
    await renderWithProviders(<FeedbackScreen />);
    expect(
      screen.getByRole("button", { name: i18n.t("feedback.photo.addLabel") }).props
        .accessibilityHint,
    ).toBe(i18n.t("feedback.photo.hint", { max: "٥" }));
    await addScreenshots();
    const cross = screen.getByRole("button", {
      name: i18n.t("feedback.photo.removeThumbnailLabel", { index: "١" }),
    });
    expect(StyleSheet.flatten(cross.props.style as ViewStyle)).toMatchObject({
      width: 44,
      height: 44,
    });
    await act(async () => {
      await i18n.changeLanguage("en");
    });
  });

  it("adding one screenshot shows a thumbnail with a remove control; removing it clears the set", async () => {
    mockPickerAssets(["file:///tmp/screenshot.jpg"]);

    await renderWithProviders(<FeedbackScreen />);
    await addScreenshots();

    expect(removeThumbnailButton(1)).toBeTruthy();

    await act(async () => {
      fireEvent.press(removeThumbnailButton(1));
    });

    expect(
      screen.queryByRole("button", {
        name: i18n.t("feedback.photo.removeThumbnailLabel", { index: 1 }),
      }),
    ).toBeNull();
    // Back to "Add screenshots" (not "Add more") once the set is empty again.
    expect(
      screen.getByRole("button", { name: i18n.t("feedback.photo.addLabel") }),
    ).toBeTruthy();
  });

  it("multi-select: picking several screenshots at once gives each one its own thumbnail and remove control", async () => {
    mockPickerAssets([
      "file:///tmp/one.jpg",
      "file:///tmp/two.jpg",
      "file:///tmp/three.jpg",
    ]);

    await renderWithProviders(<FeedbackScreen />);
    await addScreenshots();

    expect(mockLaunchImageLibraryAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        allowsMultipleSelection: true,
        selectionLimit: FEEDBACK_PHOTO_MAX_COUNT,
      }),
    );
    expect(removeThumbnailButton(1)).toBeTruthy();
    expect(removeThumbnailButton(2)).toBeTruthy();
    expect(removeThumbnailButton(3)).toBeTruthy();
    // The trigger switches to "Add more" once at least one photo is attached.
    expect(
      screen.getByRole("button", { name: i18n.t("feedback.photo.addMoreLabel") }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: i18n.t("feedback.photo.addLabel") }),
    ).toBeNull();
  });

  it("adding more in a second pass appends to (never replaces) the existing set", async () => {
    mockPickerAssets(["file:///tmp/one.jpg"]);
    await renderWithProviders(<FeedbackScreen />);
    await addScreenshots();

    mockPickerAssets(["file:///tmp/two.jpg", "file:///tmp/three.jpg"]);
    await addScreenshots();

    expect(removeThumbnailButton(1)).toBeTruthy();
    expect(removeThumbnailButton(2)).toBeTruthy();
    expect(removeThumbnailButton(3)).toBeTruthy();
    // The second pass only ever needs to fill the REMAINING slots.
    expect(mockLaunchImageLibraryAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({ selectionLimit: FEEDBACK_PHOTO_MAX_COUNT - 1 }),
    );
  });

  it("removing one thumbnail before sending removes only that photo, not its siblings", async () => {
    mockPickerAssets(["file:///tmp/one.jpg", "file:///tmp/two.jpg"]);
    await renderWithProviders(<FeedbackScreen />);
    await addScreenshots();

    await act(async () => {
      fireEvent.press(removeThumbnailButton(1));
    });

    // Exactly one remove control survives — the (renumbered) survivor.
    expect(removeThumbnailButton(1)).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: i18n.t("feedback.photo.removeThumbnailLabel", { index: 2 }),
      }),
    ).toBeNull();
  });

  it("[regression] a screenshot that cannot be re-saved is left out and said so, never attached as picked (audit APP-10)", async () => {
    mockPickerAssets(["file:///tmp/one.jpg", "file:///tmp/two.heic"]);
    mockWriteDurablePhoto.mockImplementation(async (asset: { uri: string }) => {
      if (asset.uri.endsWith(".heic")) {
        throw new PhotoUnusableError();
      }
      return asset.uri;
    });
    try {
      await renderWithProviders(<FeedbackScreen />);
      await addScreenshots();

      expect(removeThumbnailButton(1)).toBeTruthy();
      expect(
        screen.queryByRole("button", {
          name: i18n.t("feedback.photo.removeThumbnailLabel", { index: 2 }),
        }),
      ).toBeNull();
      expect(
        screen.getByText(i18n.t("feedback.photo.unreadable", { count: 1 })),
      ).toBeTruthy();
    } finally {
      mockWriteDurablePhoto.mockImplementation(
        async (asset: { uri: string }) => asset.uri,
      );
    }
  });

  it("a canceled picker leaves the existing set untouched", async () => {
    mockPickerAssets(["file:///tmp/one.jpg"]);
    await renderWithProviders(<FeedbackScreen />);
    await addScreenshots();

    mockLaunchImageLibraryAsync.mockResolvedValueOnce({ canceled: true, assets: null });
    await addScreenshots();

    expect(removeThumbnailButton(1)).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: i18n.t("feedback.photo.removeThumbnailLabel", { index: 2 }),
      }),
    ).toBeNull();
  });

  it("enforces the photo cap: hides the add trigger and shows a calm limit message once reached", async () => {
    mockPickerAssets(
      Array.from({ length: FEEDBACK_PHOTO_MAX_COUNT }, (_, i) => `file:///tmp/${i}.jpg`),
    );
    await renderWithProviders(<FeedbackScreen />);
    await addScreenshots();

    expect(
      screen.queryByRole("button", { name: i18n.t("feedback.photo.addMoreLabel") }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: i18n.t("feedback.photo.addLabel") }),
    ).toBeNull();
    expect(
      screen.getByText(
        i18n.t("feedback.photo.limitReached", { count: FEEDBACK_PHOTO_MAX_COUNT }),
      ),
    ).toBeTruthy();
  });

  it("truncates to the remaining slots even if the platform picker ignores selectionLimit and returns more", async () => {
    mockPickerAssets(
      Array.from(
        { length: FEEDBACK_PHOTO_MAX_COUNT + 2 },
        (_, i) => `file:///tmp/${i}.jpg`,
      ),
    );
    await renderWithProviders(<FeedbackScreen />);
    await addScreenshots();

    expect(removeThumbnailButton(FEEDBACK_PHOTO_MAX_COUNT)).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: i18n.t("feedback.photo.removeThumbnailLabel", {
          index: FEEDBACK_PHOTO_MAX_COUNT + 1,
        }),
      }),
    ).toBeNull();
  });

  it("submitting durably queues the message with the trimmed contact and every attached photo", async () => {
    mockPickerAssets(["file:///tmp/one.jpg", "file:///tmp/two.jpg"]);

    await renderWithProviders(<FeedbackScreen />);

    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(i18n.t("feedback.messageLabel")),
        "  The map crashed.  ",
      );
      fireEvent.changeText(
        screen.getByLabelText(i18n.t("feedback.contactLabel")),
        "  tester@example.com  ",
      );
    });
    await addScreenshots();
    await submit();

    const items = useFeedbackQueueStore.getState().items;
    expect(items).toHaveLength(1);
    expect(items[0]?.submission.message).toBe("The map crashed.");
    expect(items[0]?.submission.contact).toBe("tester@example.com");
    expect(items[0]?.submission.context).not.toHaveProperty("screen");
    expect(items[0]?.submission.photos.map((photo) => photo.uri)).toEqual([
      "file:///tmp/one.jpg",
      "file:///tmp/two.jpg",
    ]);
    // Each photo gets its own distinct client-generated id.
    const photoIds = items[0]?.submission.photos.map((photo) => photo.photoId) ?? [];
    expect(new Set(photoIds).size).toBe(2);
  });

  it("submitting with no photos stores an empty photo list, not an error", async () => {
    await renderWithProviders(<FeedbackScreen />);

    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(i18n.t("feedback.messageLabel")),
        "No photo this time.",
      );
    });
    await submit();

    const items = useFeedbackQueueStore.getState().items;
    expect(items[0]?.submission.photos).toEqual([]);
  });

  it("the 'This is a badge request' choice tags the submission; unticked feedback carries no category", async () => {
    await renderWithProviders(<FeedbackScreen />);
    const toggle = screen.getByTestId("feedback-badge-request");
    expect(toggle.props.accessibilityState).toEqual(
      expect.objectContaining({ checked: false }),
    );

    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(i18n.t("feedback.messageLabel")),
        "Engineer badge please.",
      );
      fireEvent.press(toggle);
    });
    expect(screen.getByTestId("feedback-badge-request").props.accessibilityState).toEqual(
      expect.objectContaining({ checked: true }),
    );
    await submit();

    expect(useFeedbackQueueStore.getState().items[0]?.submission.category).toBe(
      "badge_request",
    );
  });

  it("starts a password reset request when 'Forgot your password?' sends the route flag", async () => {
    mockSearchParams = { passwordReset: "1" };
    await renderWithProviders(<FeedbackScreen />);
    expect(screen.getByLabelText(i18n.t("feedback.messageLabel")).props.value).toBe(
      "Password reset request. I can't sign in. My username or email: ",
    );
    // Nothing to do with badges: the choice only pushed the contact field away.
    expect(screen.queryByTestId("feedback-badge-request")).toBeNull();
  });

  it("opens with the badge request ticked and the rank named when the route says so", async () => {
    mockSearchParams = { badgeRequest: "1", rank: "seismologist" };
    await renderWithProviders(<FeedbackScreen />);
    expect(screen.getByTestId("feedback-badge-request").props.accessibilityState).toEqual(
      expect.objectContaining({ checked: true }),
    );
    expect(screen.getByLabelText(i18n.t("feedback.messageLabel")).props.value).toBe(
      "Badge request: Seismologist",
    );
    await submit();
    expect(useFeedbackQueueStore.getState().items[0]?.submission).toEqual(
      expect.objectContaining({
        category: "badge_request",
        message: "Badge request: Seismologist",
      }),
    );
  });

  it("names the Government official rank from its badge (D88)", async () => {
    mockSearchParams = { badgeRequest: "1", rank: "authority" };
    await renderWithProviders(<FeedbackScreen />);
    expect(screen.getByLabelText(i18n.t("feedback.messageLabel")).props.value).toBe(
      "Badge request: Government official",
    );
  });

  it("ignores a rank param that is not a requestable rank", async () => {
    mockSearchParams = { rank: "official" };
    await renderWithProviders(<FeedbackScreen />);
    expect(screen.getByLabelText(i18n.t("feedback.messageLabel")).props.value).toBe("");
    expect(screen.getByTestId("feedback-badge-request").props.accessibilityState).toEqual(
      expect.objectContaining({ checked: false }),
    );
  });

  it("ordinary feedback has no category", async () => {
    await renderWithProviders(<FeedbackScreen />);
    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(i18n.t("feedback.messageLabel")),
        "Plain note.",
      );
    });
    await submit();
    expect(useFeedbackQueueStore.getState().items[0]?.submission).not.toHaveProperty(
      "category",
    );
  });

  it("submitting with no contact stores contact as null, not an empty string", async () => {
    await renderWithProviders(<FeedbackScreen />);

    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(i18n.t("feedback.messageLabel")),
        "No contact provided.",
      );
    });
    await submit();

    const items = useFeedbackQueueStore.getState().items;
    expect(items).toHaveLength(1);
    expect(items[0]?.submission.contact).toBeNull();
  });

  it("shows the 'saved on this device' confirmation, never 'sent', when Supabase isn't configured", async () => {
    await renderWithProviders(<FeedbackScreen />);

    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(i18n.t("feedback.messageLabel")),
        "Test without a backend.",
      );
    });
    await submit();

    await waitFor(() =>
      expect(
        screen.getByText(i18n.t("feedback.confirmation.queuedMessage")),
      ).toBeTruthy(),
    );
    expect(screen.queryByText(i18n.t("feedback.confirmation.sentMessage"))).toBeNull();
  });

  it("starts right under the stack header: no second status-bar inset on top (parity S5, GAP 2)", async () => {
    // An iPhone with a notch: the header already sits below the 59 pt status
    // bar, so the form must not add it again (it left an empty band).
    await render(
      <SafeAreaProvider
        initialMetrics={{
          ...testSafeAreaMetrics,
          insets: { top: 59, left: 0, right: 0, bottom: 34 },
        }}
      >
        <FeedbackScreen />
      </SafeAreaProvider>,
    );
    const container = screen.getByText(i18n.t("feedback.description")).parent;
    const style = StyleSheet.flatten(container?.props.style) as ViewStyle;
    expect(style.paddingTop).toBe(16);
    // The home indicator still gets its room at the bottom.
    expect(style.paddingBottom).toBe(34 + 20);
  });

  it("Close on the confirmation screen dismisses (or goes back)", async () => {
    mockCanDismiss.mockReturnValue(true);
    await renderWithProviders(<FeedbackScreen />);

    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(i18n.t("feedback.messageLabel")),
        "Closing after submit.",
      );
    });
    await submit();

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: i18n.t("feedback.confirmation.close") }),
      ).toBeTruthy(),
    );
    await act(async () => {
      fireEvent.press(
        screen.getByRole("button", { name: i18n.t("feedback.confirmation.close") }),
      );
    });

    expect(mockDismiss).toHaveBeenCalledTimes(1);
  });

  it("a double tap on Send sends one message (review PS-4)", async () => {
    await renderWithProviders(<FeedbackScreen />);
    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(i18n.t("feedback.messageLabel")),
        "Once.",
      );
    });
    const button = screen.getByRole("button", { name: i18n.t("feedback.submit") });
    await act(async () => {
      fireEvent.press(button);
      fireEvent.press(button);
      await flush();
    });
    expect(useFeedbackQueueStore.getState().items).toHaveLength(1);
  });

  it("a password reset request can only be sent with a name and a way to answer (review PS-3)", async () => {
    mockSearchParams = { passwordReset: "1" };
    await renderWithProviders(<FeedbackScreen />);
    const send = () => screen.getByRole("button", { name: i18n.t("feedback.submit") });
    const contact = () =>
      screen.getByLabelText(i18n.t("feedback.passwordReset.contactLabel"));
    const message = screen.getByLabelText(i18n.t("feedback.messageLabel"));
    const prefill = message.props.value as string;

    expect(send()).toBeDisabled();
    expect(screen.getByText(i18n.t("feedback.passwordReset.needed"))).toBeTruthy();
    await act(async () => fireEvent.changeText(contact(), "a@b.co"));
    expect(send()).toBeDisabled();
    await act(async () => fireEvent.changeText(contact(), " "));
    await act(async () => fireEvent.changeText(message, `${prefill}shilan`));
    expect(send()).toBeDisabled();
    await act(async () => fireEvent.changeText(contact(), "a@b.co"));
    expect(send()).toBeEnabled();
    expect(screen.queryByText(i18n.t("feedback.passwordReset.needed"))).toBeNull();
  });

  it("no room on the device: the form stays open with the text and says why (review PS-1)", async () => {
    const setItem = jest
      .spyOn(AsyncStorage, "setItem")
      .mockRejectedValue(new Error("QuotaExceededError"));
    try {
      await renderWithProviders(<FeedbackScreen />);
      await act(async () => {
        fireEvent.changeText(
          screen.getByLabelText(i18n.t("feedback.messageLabel")),
          "Keep me.",
        );
      });
      await submit();
      expect(screen.getByText(i18n.t("feedback.storageFull"))).toBeTruthy();
      expect(screen.getByLabelText(i18n.t("feedback.messageLabel")).props.value).toBe(
        "Keep me.",
      );
      expect(
        screen.getByRole("button", { name: i18n.t("feedback.submit") }),
      ).toBeEnabled();
    } finally {
      setItem.mockRestore();
    }
  });
});
