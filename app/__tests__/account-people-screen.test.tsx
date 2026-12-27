import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import i18n from "@/i18n";

/** Settings of people (requests, blocked, muted): what the page says when the
 * lists are empty, still loading or could not be read (review PS-5). */

jest.mock("expo-router", () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), canGoBack: () => true }),
  Stack: { Screen: () => null },
}));
jest.mock("@/features/tab-bar", () => ({ useTabBarScroll: () => ({}) }));
jest.mock("@/features/profile/area-loader", () => ({
  loadProfileArea: () => ({
    BlockedSection: () => null,
    FollowRequestsSection: () => null,
    MutedSection: () => null,
  }),
}));
let mockStatus = "account";
jest.mock("@/features/account/use-account", () => ({
  useAccount: () => ({ status: mockStatus, userId: "u1" }),
}));

interface List {
  data: unknown[] | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
}
const list = (over: Partial<List> = {}): List => ({
  data: [],
  isLoading: false,
  isError: false,
  refetch: jest.fn(async () => undefined),
  ...over,
});
let mockRequests = list();
let mockBlocked = list();
let mockMuted = list();
jest.mock("@/features/community/queries", () => ({
  useFollowRequests: () => mockRequests,
  useBlockedPeople: () => mockBlocked,
}));
jest.mock("@/features/mute", () => ({ useMutedPeople: () => mockMuted }));

// eslint-disable-next-line import/first -- after the mocks
import PeopleScreen from "../(tabs)/(home,map,sensor,profile,settings)/account/people";

const show = () =>
  render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 360, height: 640 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <PeopleScreen />
    </SafeAreaProvider>,
  );

describe("People page", () => {
  beforeEach(async () => {
    mockStatus = "account";
    mockRequests = list();
    mockBlocked = list();
    mockMuted = list();
    await i18n.changeLanguage("en");
  });
  afterEach(cleanup);

  it("says there is nobody only when all three lists were read", async () => {
    await show();
    expect(screen.getByTestId("people-nothing")).toHaveTextContent(
      i18n.t("community.people.nothing"),
    );
  });

  it("a list that failed: says so with Retry, never 'nobody'", async () => {
    mockRequests = list({ data: undefined, isError: true });
    await show();
    expect(screen.queryByTestId("people-nothing")).toBeNull();
    expect(screen.getByText(i18n.t("nav.loadFailed"))).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByTestId("people-failed-retry"));
    });
    expect(mockRequests.refetch).toHaveBeenCalledTimes(1);
    expect(mockBlocked.refetch).not.toHaveBeenCalled();
  });

  it("while loading: says so, never 'nobody'", async () => {
    mockMuted = list({ data: undefined, isLoading: true });
    await show();
    expect(screen.queryByTestId("people-nothing")).toBeNull();
    expect(screen.getByText(i18n.t("nav.loading"))).toBeTruthy();
  });

  it("a guest is asked to sign in", async () => {
    mockStatus = "anonymous";
    mockRequests = list({ data: undefined });
    await show();
    expect(screen.getByTestId("people-nothing")).toHaveTextContent(
      i18n.t("community.people.needsAccount"),
    );
  });
});
