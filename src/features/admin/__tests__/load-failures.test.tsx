/**
 * A tool whose data did not arrive says so and offers a new try; it never
 * looks like "nothing is waiting" or "not allowed" (Admin review, 2026-12-28).
 */
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";

import { onlineManager } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react-native";

import {
  makeTransport,
  renderWithProviders,
} from "@/features/eventhub/__fixtures__/testing";
import { HubError } from "@/features/eventhub/types";
import type { Permission } from "@/features/eventhub/types";
import i18n from "@/i18n";

import { ActivityRow } from "../components/ActivityRow";
import { ModerationContent } from "../components/ModerationContent";
import { PersonNotes } from "../people/components/PersonNotes";
import type { PeopleTransport } from "../people/transport";
import type { AdminTransport } from "../transport";
import type { ActivityEntry } from "../types";
import { StatsContent } from "../stats/StatsContent";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  getSupabaseClient: () => null,
}));
jest.mock("@/features/account/use-account", () => ({
  useAccount: () => ({ status: "account", userId: "admin-1" }),
}));

const MODERATOR: Permission[] = ["comments.moderate"];

function adminTransport(): jest.Mocked<AdminTransport> {
  return {
    fetchQueue: jest.fn(async () => []),
    fetchReportedProfiles: jest.fn(async () => []),
    fetchReportedPosts: jest.fn(async () => []),
  } as unknown as jest.Mocked<AdminTransport>;
}

beforeEach(async () => {
  if (i18n.language !== "en") await i18n.changeLanguage("en");
});
afterEach(cleanup);

describe("[AD-1] permissions that could not be read", () => {
  it("are not 'not allowed': the page offers a new try, which opens it", async () => {
    const hub = makeTransport({ permissions: MODERATOR });
    hub.fetchMyPermissions.mockRejectedValueOnce(new HubError("network"));
    await renderWithProviders(
      <ModerationContent transport={adminTransport()} hubTransport={hub} />,
    );
    expect(await screen.findByTestId("admin-access-failed")).toBeTruthy();
    expect(screen.queryByTestId("moderation-no-access")).toBeNull();
    // The old role check is for a server without the function, not for a lost
    // connection: its answer hid every tool for ten minutes.
    expect(hub.fetchRoles).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("admin-access-failed-retry"));
    expect(await screen.findByTestId("admin-queue")).toBeTruthy();
  });

  it("say 'Loading…' while they are on their way, not a blank page", async () => {
    const hub = makeTransport({ permissions: MODERATOR });
    hub.fetchMyPermissions.mockReturnValue(new Promise(() => undefined));
    await renderWithProviders(<StatsContent hubTransport={hub} />);
    expect(screen.getByTestId("admin-access-loading")).toHaveTextContent("Loading…");
    expect(screen.queryByTestId("stats-no-access")).toBeNull();
  });

  it("while the phone is offline they are not known, not missing", async () => {
    onlineManager.setOnline(false);
    try {
      await renderWithProviders(
        <StatsContent hubTransport={makeTransport({ permissions: ["stats.read"] })} />,
      );
      expect(await screen.findByTestId("admin-access-failed")).toBeTruthy();
      expect(screen.queryByTestId("stats-no-access")).toBeNull();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("read the same on the other tools", async () => {
    const hub = makeTransport({ permissions: MODERATOR });
    hub.fetchMyPermissions.mockRejectedValue(new HubError("network"));
    await renderWithProviders(<StatsContent hubTransport={hub} />);
    expect(await screen.findByTestId("admin-access-failed")).toBeTruthy();
    expect(screen.queryByTestId("stats-no-access")).toBeNull();
  });

  it("go through one component on every admin page", () => {
    const files: string[] = [];
    const walk = (dir: string) =>
      readdirSync(dir).forEach((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== "__tests__") walk(path);
        } else if (path.endsWith(".tsx")) files.push(path);
      });
    walk(join(__dirname, "../../.."));
    const own = files.filter((path) => {
      const text = readFileSync(path, "utf8");
      return (
        text.includes("useAdminAccess(") && text.includes("community.errors.forbidden")
      );
    });
    expect(own).toEqual([]);
  });
});

describe("[AD-2] a moderation list that could not be read", () => {
  it.each([
    ["admin-reports-failed", "fetchReportedProfiles"],
    ["admin-posts-failed", "fetchReportedPosts"],
    ["admin-queue-error", "fetchQueue"],
  ] as const)("%s: says so with a new try, instead of being absent", async (id, read) => {
    const transport = adminTransport();
    transport[read].mockRejectedValueOnce(new Error("offline"));
    await renderWithProviders(
      <ModerationContent
        transport={transport}
        hubTransport={makeTransport({ permissions: MODERATOR })}
      />,
    );
    await fireEvent.press(await screen.findByTestId(`${id}-retry`));
    await waitFor(() => expect(screen.queryByTestId(id)).toBeNull());
    expect(transport[read]).toHaveBeenCalledTimes(2);
  });

  it("the replies under posts too", async () => {
    // This list tries a second time by itself.
    const queue = jest
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue([]);
    await renderWithProviders(
      <ModerationContent
        transport={adminTransport()}
        hubTransport={makeTransport({ permissions: MODERATOR })}
        postCommentsTransport={{ fetchQueue: queue } as never}
      />,
    );
    await fireEvent.press(
      await screen.findByTestId(
        "admin-post-comments-failed-retry",
        {},
        { timeout: 4000 },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("admin-post-comments-failed")).toBeNull(),
    );
  });
});

describe("[AD-4] private notes that could not be read", () => {
  it("do not read 'No notes.'", async () => {
    const notes = jest
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue([]);
    await renderWithProviders(
      <PersonNotes userId="u1" transport={{ notes } as unknown as PeopleTransport} />,
    );
    expect(await screen.findByTestId("person-notes-error")).toBeTruthy();
    expect(screen.queryByTestId("person-notes-empty")).toBeNull();
    await fireEvent.press(screen.getByTestId("person-notes-error-retry"));
    expect(await screen.findByTestId("person-notes-empty")).toBeTruthy();
  });
});

describe("[AD-9, AD-10] the activity row", () => {
  const entry = (more: Partial<ActivityEntry>) =>
    ({
      id: "a1",
      cursor: "",
      createdAt: 0,
      action: "role_restore",
      actorId: null,
      targetUserId: "u1",
      targetName: "Aso",
      reason: null,
      note: null,
      revertedBy: null,
      ...more,
    }) as ActivityEntry;

  it("names every action and reason the server writes", async () => {
    await renderWithProviders(<ActivityRow entry={entry({})} />);
    expect(screen.getByTestId("activity-action-a1")).toHaveTextContent(
      "Gave a badge back",
    );
    await cleanup();
    await renderWithProviders(
      <ActivityRow entry={entry({ action: "purge", reason: "author_deleted_posts" })} />,
    );
    expect(screen.getByText("Old deleted posts cleaned up")).toBeTruthy();
  });

  it("has a person line tall enough for a finger", async () => {
    await renderWithProviders(
      <ActivityRow entry={entry({})} onFilterPerson={jest.fn()} />,
    );
    expect(screen.getByTestId("activity-target-a1")).toHaveStyle({ minHeight: 44 });
  });
});
