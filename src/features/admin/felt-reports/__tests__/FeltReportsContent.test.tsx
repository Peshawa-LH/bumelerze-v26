import { onlineManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { CommunityError } from "@/features/community/types";
import i18n from "@/i18n";
import {
  makeTransport,
  renderWithProviders,
} from "@/features/eventhub/__fixtures__/testing";
import type { Permission } from "@/features/eventhub/types";
import type { PhotoQueueTransport } from "../../photos/transport";

import { FeltReportsContent } from "../FeltReportsContent";
import type {
  AdminFeltReport,
  FeltFoundEvent,
  FeltReportEvent,
  FeltReportFilter,
  FeltReportsAdminTransport,
  FeltReportsPage,
} from "../transport";

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn() }),
}));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  getSupabaseClient: () => null,
}));
jest.mock("@/features/account/use-account", () => ({
  useAccount: () => ({ status: "account", userId: "admin-1" }),
}));
const mockConfirm = jest.fn();
jest.mock("@/lib/dialogs", () => ({
  confirmDialog: (options: unknown) => mockConfirm(options),
}));

const mockHub = makeTransport({ permissions: [] });
const FIRST_PAINT = { timeout: 5000 };
const T = Date.parse("2026-11-26T08:15:00Z");
const SENT = Date.parse("2026-11-26T08:20:00Z");

const quake = (overrides: Partial<FeltReportEvent> = {}): FeltReportEvent => ({
  eventId: "uuid-bml2026x02",
  bumelerzeId: "bml2026x02",
  place: "Near Halabja",
  magnitude: 4.6,
  originTime: T,
  status: "published",
  possible: false,
  hidden: false,
  ...overrides,
});

const report = (
  id: string,
  overrides: Partial<AdminFeltReport> = {},
): AdminFeltReport => ({
  reportId: id,
  submittedAt: SENT,
  level: 4,
  state: "counted",
  excluded: null,
  event: quake(),
  town: "halabja",
  distanceKm: 14,
  phone: "A1B2C3D4",
  comment: null,
  photo: null,
  warnings: [],
  ...overrides,
});

function transport(
  pages: Partial<Record<FeltReportFilter, FeltReportsPage[]>> = {},
  overrides: Partial<FeltReportsAdminTransport> = {},
) {
  return {
    fetchPage: jest.fn(
      async ({ filter, before }: { filter: FeltReportFilter; before: string | null }) => {
        const list = pages[filter] ?? [{ rows: [], nextBefore: null }];
        const index = before === null ? 0 : Number(before.replace("cursor-", ""));
        return list[index] ?? { rows: [], nextBefore: null };
      },
    ),
    findEvents: jest.fn(async (_query: string): Promise<FeltFoundEvent[]> => [
      {
        ...quake({ eventId: "uuid-bml2026x09", bumelerzeId: "bml2026x09" }),
        reports: 12,
      },
    ]),
    exclude: jest.fn(async () => undefined),
    include: jest.fn(async () => undefined),
    ...overrides,
  } as jest.Mocked<FeltReportsAdminTransport>;
}

const photoTransport: jest.Mocked<PhotoQueueTransport> = {
  queue: jest.fn(
    async (_status: "pending" | "approved" | "rejected", _cursor: string | null) => [],
  ),
  sign: jest.fn(async (paths: string[]) =>
    paths.map((path) => ({ path, url: `https://signed.example/${path}` })),
  ),
  moderate: jest.fn(),
  removeFile: jest.fn(),
};

async function render(permissions: Permission[], t = transport()) {
  mockHub.fetchMyPermissions.mockResolvedValue(permissions);
  await renderWithProviders(
    <FeltReportsContent
      transport={t}
      hubTransport={mockHub}
      photoTransport={photoTransport}
    />,
  );
  return t;
}

const one = (
  rows: AdminFeltReport[],
  nextBefore: string | null = null,
): FeltReportsPage[] => [{ rows, nextBefore }];

describe("Admin > Felt reports (B2.6 stage 3)", () => {
  beforeEach(async () => {
    mockConfirm.mockReset();
    photoTransport.sign.mockClear();
    if (i18n.language !== "en") await i18n.changeLanguage("en");
  });
  afterEach(cleanup);

  it("is for felt.review only", async () => {
    const t = await render(["photos.moderate", "events.hide"]);
    expect(
      await screen.findByTestId("felt-reports-no-access", {}, FIRST_PAINT),
    ).toBeTruthy();
    expect(t.fetchPage).not.toHaveBeenCalled();
  });

  it("shows the approved intro, the filter and the empty text of each filter (3.3-3.6)", async () => {
    const t = await render(["felt.review"]);
    expect(
      await screen.findByText(
        "Felt reports from the last 30 days. A report you choose not to count leaves the felt maps and the counts for everyone within about 5 minutes. Nothing is deleted. No names and no exact locations are shown here.",
        {},
        FIRST_PAINT,
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("felt-reports-filter-all")).toHaveTextContent("All");
    expect(screen.getByTestId("felt-reports-filter-warned")).toHaveTextContent(
      "With a warning",
    );
    expect(screen.getByTestId("felt-reports-filter-excluded")).toHaveTextContent(
      "Not counted",
    );
    expect(
      screen.getByTestId("felt-reports-filter-all").props.accessibilityState,
    ).toMatchObject({ checked: true });
    expect(await screen.findByTestId("felt-reports-empty")).toHaveTextContent(
      "No felt reports in the last 30 days.",
    );
    expect(t.fetchPage).toHaveBeenLastCalledWith({
      filter: "all",
      eventId: null,
      before: null,
    });

    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-reports-filter-warned"));
    });
    expect(await screen.findByTestId("felt-reports-empty")).toHaveTextContent(
      "No reports with a warning.",
    );
    expect(t.fetchPage).toHaveBeenLastCalledWith({
      filter: "warned",
      eventId: null,
      before: null,
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-reports-filter-excluded"));
    });
    expect(await screen.findByTestId("felt-reports-empty")).toHaveTextContent(
      "Every report is counted.",
    );
    expect(screen.getByTestId("felt-reports-one-event")).toHaveTextContent(
      "One earthquake only",
    );
  });

  it("draws a row: level and time, the earthquake, where from and the phone, warnings (3.7-3.10)", async () => {
    await render(
      ["felt.review"],
      transport({
        all: one([
          report("r1", { warnings: ["far", "repeat"], comment: "It shook", photo: null }),
          report("r2", { event: null, distanceKm: null, town: null }),
        ]),
      }),
    );
    expect(
      await screen.findByTestId("felt-report-first-r1", {}, FIRST_PAINT),
    ).toHaveTextContent(/^Felt: 4 - Felt by many · .*2026/);
    expect(screen.getByTestId("felt-report-event-r1")).toHaveTextContent(
      /M .*4\.6.* · Near Halabja · .*bml2026x02/,
    );
    expect(screen.getByTestId("felt-report-where-r1")).toHaveTextContent(
      "Near Halabja · ⁦14⁩ km from the earthquake · Phone ⁦A1B2C3D4⁩",
    );
    expect(screen.getByTestId("felt-report-warning-far-r1")).toHaveTextContent(
      "Far from the earthquake",
    );
    expect(screen.getByTestId("felt-report-warning-repeat-r1")).toHaveTextContent(
      "Several from one phone or person",
    );
    expect(screen.getByTestId("felt-report-comment-toggle-r1")).toHaveTextContent(
      "Comment",
    );
    expect(screen.queryByTestId("felt-report-photo-toggle-r1")).toBeNull();
    expect(screen.getByTestId("felt-report-exclude-r1")).toHaveTextContent("Don’t count");

    expect(screen.getByTestId("felt-report-event-r2")).toHaveTextContent(
      "No earthquake linked",
    );
    expect(screen.getByTestId("felt-report-where-r2")).toHaveTextContent(
      "Phone ⁦A1B2C3D4⁩",
    );
    expect(screen.queryByTestId("felt-report-warning-far-r2")).toBeNull();
  });

  it("shows the comment and the photo behind a tap, the photo by a signed link", async () => {
    await render(
      ["felt.review"],
      transport({
        all: one([
          report("r1", {
            comment: "It shook",
            photo: { photoId: "p1", storagePath: "dev/r1.jpg", status: "pending" },
          }),
          report("r2", {
            photo: { photoId: "p2", storagePath: "dev/r2.jpg", status: "rejected" },
          }),
        ]),
      }),
    );
    await screen.findByTestId("felt-report-r1", {}, FIRST_PAINT);
    expect(screen.queryByTestId("felt-report-comment-r1")).toBeNull();
    expect(photoTransport.sign).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-report-comment-toggle-r1"));
      fireEvent.press(screen.getByTestId("felt-report-photo-toggle-r1"));
    });
    expect(screen.getByTestId("felt-report-comment-r1")).toHaveTextContent("It shook");
    expect(
      screen.getByTestId("felt-report-comment-toggle-r1").props.accessibilityState,
    ).toMatchObject({ expanded: true });
    expect(await screen.findByTestId("felt-report-photo-r1")).toBeTruthy();
    expect(photoTransport.sign).toHaveBeenCalledWith(["dev/r1.jpg"]);

    // A rejected photo's file is deleted: no link is asked for.
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-report-photo-toggle-r2"));
    });
    expect(screen.getByTestId("felt-report-photo-r2-removed")).toHaveTextContent(
      "File deleted",
    );
    expect(photoTransport.sign).not.toHaveBeenCalledWith(["dev/r2.jpg"]);
  });

  it("marks a not-counted report with its reason, the note for Other, and offers Count again (3.11, 3.19)", async () => {
    const t = await render(
      ["felt.review"],
      transport({
        all: one([
          report("r1", {
            state: "excluded",
            excluded: { at: SENT, reason: "wrong_event", note: null },
          }),
          report("r2", {
            state: "excluded",
            excluded: { at: SENT, reason: "other", note: "Stadium test" },
          }),
        ]),
      }),
    );
    expect(
      await screen.findByTestId("felt-report-excluded-r1", {}, FIRST_PAINT),
    ).toHaveTextContent("Not counted · Wrong earthquake");
    expect(screen.getByTestId("felt-report-excluded-r2")).toHaveTextContent(
      "Not counted · Stadium test",
    );
    expect(screen.queryByTestId("felt-report-exclude-r1")).toBeNull();
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-report-include-r1"));
    });
    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Count this report again?",
        confirmLabel: "Count again",
        cancelLabel: "Cancel",
      }),
    );
    expect(t.include).not.toHaveBeenCalled();
    await act(async () => {
      (mockConfirm.mock.calls[0]![0] as { onConfirm: () => void }).onConfirm();
    });
    expect(t.include).toHaveBeenCalledWith("r1");
    expect(await screen.findByText("Counted again")).toBeTruthy();
    // The list and the counts are read again.
    await waitFor(() => expect(t.fetchPage.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("opens the sheet with the approved words; the button waits for a reason (3.14-3.16)", async () => {
    const t = await render(["felt.review"], transport({ all: one([report("r1")]) }));
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId("felt-report-exclude-r1", {}, FIRST_PAINT),
      );
    });
    const sheet = screen.getByTestId("exclude-sheet-r1");
    expect(sheet).toHaveTextContent(/Don’t count this report\?/);
    for (const words of [
      "Why",
      "Joke or spam",
      "Wrong place",
      "Wrong earthquake",
      "Test",
      "Other",
      'Short note (needed for "Other")',
      'The sender sees "Not counted" in My reports and gets no notification. The comment and photo are hidden with it.',
    ]) {
      expect(screen.getByText(words)).toBeTruthy();
    }
    expect(screen.queryByTestId("exclude-possible-hint")).toBeNull();
    expect(screen.getByTestId("exclude-confirm").props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-confirm"));
    });
    expect(t.exclude).not.toHaveBeenCalled();
  });

  it("leaves a report out with its reason, then says when maps update (3.18)", async () => {
    const t = await render(["felt.review"], transport({ all: one([report("r1")]) }));
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId("felt-report-exclude-r1", {}, FIRST_PAINT),
      );
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-reason-joke_spam"));
    });
    expect(
      screen.getByTestId("exclude-reason-joke_spam").props.accessibilityState,
    ).toMatchObject({ checked: true });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-confirm"));
    });
    expect(t.exclude).toHaveBeenCalledWith({
      reportId: "r1",
      reason: "joke_spam",
      note: null,
    });
    expect(
      await screen.findByText(
        "Not counted. Maps and counts update within about 5 minutes.",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("exclude-sheet-r1")).toBeNull();
  });

  it("needs a note for Other, and sends it cleaned", async () => {
    const t = await render(["felt.review"], transport({ all: one([report("r1")]) }));
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId("felt-report-exclude-r1", {}, FIRST_PAINT),
      );
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-reason-other"));
      fireEvent.changeText(screen.getByTestId("exclude-note"), "   ");
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-confirm"));
    });
    expect(screen.getByTestId("exclude-error")).toHaveTextContent("Write a short note.");
    expect(t.exclude).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.changeText(
        screen.getByTestId("exclude-note"),
        " Same person, three phones ",
      );
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-confirm"));
    });
    expect(t.exclude).toHaveBeenCalledWith({
      reportId: "r1",
      reason: "other",
      note: "Same person, three phones",
    });
  });

  it("adds the possible-earthquake note when the report belongs to one (3.17)", async () => {
    await render(
      ["felt.review"],
      transport({
        all: one([
          report("r1", {
            event: quake({
              status: "possible",
              possible: true,
              magnitude: null,
              place: null,
              bumelerzeId: null,
            }),
            distanceKm: null,
          }),
        ]),
      }),
    );
    expect(
      await screen.findByTestId("felt-report-event-r1", {}, FIRST_PAINT),
    ).toHaveTextContent(/^Unconfirmed shaking nearby · /);
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-report-exclude-r1"));
    });
    expect(screen.getByTestId("exclude-possible-hint")).toHaveTextContent(
      "This report is part of a possible earthquake. To remove the earthquake itself, use Hidden earthquakes.",
    );
  });

  it("says when someone else changed it first (3.20) and reads the list again", async () => {
    const t = await render(
      ["felt.review"],
      transport(
        { all: one([report("r1")]) },
        {
          exclude: jest.fn(async () => {
            throw new CommunityError(
              "unknown",
              "admin_exclude_felt_report: already_excluded",
            );
          }),
        },
      ),
    );
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId("felt-report-exclude-r1", {}, FIRST_PAINT),
      );
    });
    expect(t.fetchPage).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-reason-test"));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-confirm"));
    });
    expect(screen.getByTestId("exclude-error")).toHaveTextContent(
      "This report was already changed. The list is up to date now.",
    );
    await waitFor(() => expect(t.fetchPage).toHaveBeenCalledTimes(2));
  });

  it("says when the sender withdrew it (3.21) and reads the list again, also for Count again", async () => {
    const t = await render(
      ["felt.review"],
      transport(
        {
          all: one([
            report("r1"),
            report("r2", {
              state: "excluded",
              excluded: { at: SENT, reason: "test", note: null },
            }),
          ]),
        },
        {
          exclude: jest.fn(async () => {
            throw new CommunityError("unknown", "admin_exclude_felt_report: withdrawn");
          }),
          include: jest.fn(async () => {
            throw new CommunityError(
              "unknown",
              "admin_include_felt_report: not_excluded",
            );
          }),
        },
      ),
    );
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId("felt-report-exclude-r1", {}, FIRST_PAINT),
      );
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-reason-wrong_place"));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-confirm"));
    });
    expect(screen.getByTestId("exclude-error")).toHaveTextContent(
      "The sender withdrew this report. There is nothing left to do.",
    );
    await waitFor(() => expect(t.fetchPage).toHaveBeenCalledTimes(2));
  });

  it("keeps the Count again refusal on screen when the row leaves the list (3.21 withdrawn, 3.20 changed)", async () => {
    const pages: Partial<Record<FeltReportFilter, FeltReportsPage[]>> = {
      all: one([
        report("r1"),
        report("r2", {
          state: "excluded",
          excluded: { at: SENT, reason: "test", note: null },
        }),
      ]),
      excluded: one([
        report("r3", {
          state: "excluded",
          excluded: { at: SENT, reason: "test", note: null },
        }),
      ]),
    };
    let refusal = "admin_include_felt_report: withdrawn";
    const t = await render(
      ["felt.review"],
      transport(pages, {
        include: jest.fn(async () => {
          // The next read no longer lists the row.
          if (refusal.endsWith("withdrawn")) {
            pages.all = one([report("r1")]);
          } else {
            pages.excluded = one([]);
          }
          throw new CommunityError("unknown", refusal);
        }),
      }),
    );
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId("felt-report-include-r2", {}, FIRST_PAINT),
      );
    });
    await act(async () => {
      (mockConfirm.mock.calls[0]![0] as { onConfirm: () => void }).onConfirm();
    });
    await waitFor(() => expect(screen.queryByTestId("felt-report-r2")).toBeNull());
    expect(screen.getByTestId("felt-reports-action-error")).toHaveTextContent(
      "The sender withdrew this report. There is nothing left to do.",
    );
    // Seen wherever the list is scrolled: the snackbar, and above the first row.
    expect(screen.getByTestId("snackbar-message")).toHaveTextContent(
      "The sender withdrew this report. There is nothing left to do.",
    );
    const order: string[] = [];
    const walk = (node: unknown) => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === "object") {
        const n = node as { props?: { testID?: unknown }; children?: unknown };
        if (typeof n.props?.testID === "string") order.push(n.props.testID);
        walk(n.children);
      }
    };
    walk(screen.toJSON());
    expect(order.indexOf("felt-reports-action-error")).toBeGreaterThan(-1);
    expect(order.indexOf("felt-reports-action-error")).toBeLessThan(
      order.indexOf("felt-report-r1"),
    );
    // Cleared by the next filter change.
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-reports-filter-warned"));
    });
    expect(screen.queryByTestId("felt-reports-action-error")).toBeNull();
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-reports-filter-all"));
    });

    refusal = "admin_include_felt_report: not_excluded";
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-reports-filter-excluded"));
    });
    await act(async () => {
      fireEvent.press(await screen.findByTestId("felt-report-include-r3"));
    });
    await act(async () => {
      (mockConfirm.mock.calls[1]![0] as { onConfirm: () => void }).onConfirm();
    });
    await waitFor(() => expect(screen.queryByTestId("felt-report-r3")).toBeNull());
    expect(screen.getByTestId("felt-reports-action-error")).toHaveTextContent(
      "This report was already changed. The list is up to date now.",
    );
    expect(t.include).toHaveBeenCalledTimes(2);
  });

  it("sends one Count again for a double confirm", async () => {
    let finish: () => void = () => undefined;
    const t = await render(
      ["felt.review"],
      transport(
        {
          all: one([
            report("r2", {
              state: "excluded",
              excluded: { at: SENT, reason: "test", note: null },
            }),
          ]),
        },
        {
          include: jest.fn(
            () =>
              new Promise<void>((resolve) => {
                finish = resolve;
              }),
          ),
        },
      ),
    );
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId("felt-report-include-r2", {}, FIRST_PAINT),
      );
    });
    const confirm = mockConfirm.mock.calls[0]![0] as { onConfirm: () => void };
    await act(async () => {
      confirm.onConfirm();
      confirm.onConfirm();
    });
    expect(t.include).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish();
    });
  });

  it("fails at once offline instead of sending the change later", async () => {
    const t = await render(
      ["felt.review"],
      transport(
        {
          all: one([
            report("r2", {
              state: "excluded",
              excluded: { at: SENT, reason: "test", note: null },
            }),
          ]),
        },
        {
          include: jest.fn(async () => {
            throw new CommunityError("network", "Failed to fetch");
          }),
        },
      ),
    );
    const button = await screen.findByTestId("felt-report-include-r2", {}, FIRST_PAINT);
    onlineManager.setOnline(false);
    try {
      await act(async () => {
        fireEvent.press(button);
      });
      await act(async () => {
        (mockConfirm.mock.calls[0]![0] as { onConfirm: () => void }).onConfirm();
      });
      // Tried now (and refused), not paused until the phone is back online.
      expect(t.include).toHaveBeenCalledTimes(1);
      expect(await screen.findByTestId("felt-reports-action-error")).toHaveTextContent(
        "No connection. Try again.",
      );
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("never states the empty sentence before the list was read", async () => {
    // The page opens while the phone is offline: the list read fails at once.
    mockHub.fetchMyPermissions.mockImplementation(async () => {
      onlineManager.setOnline(false);
      return ["felt.review"];
    });
    const t = transport(
      {},
      {
        fetchPage: jest.fn(async () => {
          throw new CommunityError("network", "Failed to fetch");
        }),
      },
    );
    try {
      await renderWithProviders(
        <FeltReportsContent
          transport={t}
          hubTransport={mockHub}
          photoTransport={photoTransport}
        />,
      );
      expect(
        await screen.findByTestId("felt-reports-list-error", {}, FIRST_PAINT),
      ).toHaveTextContent("No connection. Try again.");
      expect(screen.queryByTestId("felt-reports-empty")).toBeNull();
    } finally {
      onlineManager.setOnline(true);
      mockHub.fetchMyPermissions.mockReset();
    }
    await cleanup();
    await render(
      ["felt.review"],
      transport(
        {},
        { fetchPage: jest.fn(() => new Promise<FeltReportsPage>(() => undefined)) },
      ),
    );
    expect(
      await screen.findByTestId("felt-reports-loading", {}, FIRST_PAINT),
    ).toBeTruthy();
    expect(screen.queryByTestId("felt-reports-empty")).toBeNull();
  });

  it("keeps Show more off while the list is read again after a change", async () => {
    let hold = false;
    const pages = {
      all: [
        {
          rows: [
            report("r1"),
            report("r2", {
              state: "excluded",
              excluded: { at: SENT, reason: "test" as const, note: null },
            }),
          ],
          nextBefore: "cursor-1",
        },
        { rows: [report("r9")], nextBefore: null },
      ],
    };
    const base = transport(pages);
    const t = transport(pages, {
      fetchPage: jest.fn(
        (input: {
          filter: FeltReportFilter;
          eventId: string | null;
          before: string | null;
        }) =>
          hold ? new Promise<FeltReportsPage>(() => undefined) : base.fetchPage(input),
      ),
      include: jest.fn(async () => {
        hold = true;
      }),
    });
    await render(["felt.review"], t);
    expect(
      (await screen.findByTestId("felt-reports-more", {}, FIRST_PAINT)).props
        .accessibilityState,
    ).toMatchObject({ disabled: false });
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-report-include-r2"));
    });
    await act(async () => {
      (mockConfirm.mock.calls[0]![0] as { onConfirm: () => void }).onConfirm();
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("felt-reports-more").props.accessibilityState,
      ).toMatchObject({
        disabled: true,
      }),
    );
    const calls = t.fetchPage.mock.calls.length;
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-reports-more"));
    });
    expect(t.fetchPage.mock.calls.length).toBe(calls);
  });

  it("a slow Don’t count on one report never closes the sheet opened for another", async () => {
    let finish: () => void = () => undefined;
    const t = await render(
      ["felt.review"],
      transport(
        { all: one([report("r1"), report("r2")]) },
        {
          exclude: jest.fn(
            () =>
              new Promise<void>((resolve) => {
                finish = resolve;
              }),
          ),
        },
      ),
    );
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId("felt-report-exclude-r1", {}, FIRST_PAINT),
      );
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-reason-test"));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-confirm"));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-sheet-r1-scrim"));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-report-exclude-r2"));
    });
    expect(screen.getByTestId("exclude-sheet-r2")).toBeTruthy();
    await act(async () => {
      finish();
    });
    expect(t.exclude).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("exclude-sheet-r2")).toBeTruthy();
  });

  it("shows a Don’t count refusal after the rows when its sheet was closed meanwhile", async () => {
    let fail: (error: Error) => void = () => undefined;
    await render(
      ["felt.review"],
      transport(
        { all: one([report("r1")]) },
        {
          exclude: jest.fn(
            () =>
              new Promise<void>((_resolve, reject) => {
                fail = reject;
              }),
          ),
        },
      ),
    );
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId("felt-report-exclude-r1", {}, FIRST_PAINT),
      );
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-reason-test"));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-confirm"));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("exclude-sheet-r1-scrim"));
    });
    await act(async () => {
      fail(new CommunityError("unknown", "admin_exclude_felt_report: withdrawn"));
    });
    expect(await screen.findByTestId("felt-reports-action-error")).toHaveTextContent(
      "The sender withdrew this report. There is nothing left to do.",
    );
  });

  it("loads the next page with next_before (3.13)", async () => {
    const t = await render(
      ["felt.review"],
      transport({
        all: [
          { rows: [report("r1")], nextBefore: "cursor-1" },
          { rows: [report("r2")], nextBefore: null },
        ],
      }),
    );
    const more = await screen.findByTestId("felt-reports-more", {}, FIRST_PAINT);
    expect(more).toHaveTextContent("Show more");
    await act(async () => {
      fireEvent.press(more);
    });
    expect(await screen.findByTestId("felt-report-r2")).toBeTruthy();
    expect(screen.getByTestId("felt-report-r1")).toBeTruthy();
    expect(t.fetchPage).toHaveBeenLastCalledWith({
      filter: "all",
      eventId: null,
      before: "cursor-1",
    });
    await waitFor(() => expect(screen.queryByTestId("felt-reports-more")).toBeNull());
  });

  it("finds one earthquake and lists only its reports; All earthquakes clears it (3.5)", async () => {
    const t = await render(["felt.review"]);
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId("felt-reports-one-event", {}, FIRST_PAINT),
      );
    });
    // The search reuses the hub tool's words.
    expect(screen.getByText("Find an earthquake")).toBeTruthy();
    expect(screen.getByPlaceholderText("Bumelerze ID (bml...) or place")).toBeTruthy();
    const found = await screen.findByTestId("felt-reports-found-uuid-bml2026x09");
    expect(found).toHaveTextContent(/bml2026x09.*12 felt reports/);
    expect(t.findEvents).toHaveBeenCalledWith("");
    await act(async () => {
      fireEvent.press(found);
    });
    expect(screen.getByTestId("felt-reports-event")).toHaveTextContent(/bml2026x09/);
    await waitFor(() =>
      expect(t.fetchPage).toHaveBeenLastCalledWith({
        filter: "all",
        eventId: "uuid-bml2026x09",
        before: null,
      }),
    );
    expect(screen.getByTestId("felt-reports-all-events")).toHaveTextContent(
      "All earthquakes",
    );
    await act(async () => {
      fireEvent.press(screen.getByTestId("felt-reports-all-events"));
    });
    expect(screen.queryByTestId("felt-reports-event")).toBeNull();
    expect(screen.getByTestId("felt-reports-one-event")).toBeTruthy();
  });

  it("gives every control a touch target of at least 44 pt", async () => {
    await render(
      ["felt.review"],
      transport({
        all: one([
          report("r1", {
            comment: "x",
            photo: { photoId: "p", storagePath: "a.jpg", status: "approved" },
          }),
        ]),
      }),
    );
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId("felt-report-exclude-r1", {}, FIRST_PAINT),
      );
    });
    for (const id of [
      "felt-reports-filter-all",
      "felt-reports-filter-warned",
      "felt-reports-filter-excluded",
      "felt-report-comment-toggle-r1",
      "felt-report-photo-toggle-r1",
      "felt-report-exclude-r1",
      "exclude-reason-joke_spam",
      "exclude-reason-other",
    ]) {
      const style = StyleSheet.flatten(screen.getByTestId(id).props.style) as {
        minHeight?: number;
      };
      expect(style.minHeight).toBeGreaterThanOrEqual(44);
    }
  });

  it("shows the phone only as its short code: never an id, a storage path or a coordinate", async () => {
    const REPORT_ID = "3f9a1c2e-1111-2222-3333-444455556666";
    const EVENT_ID = "7d0b2a4c-aaaa-bbbb-cccc-ddddeeeeffff";
    const PATH = "acc-5e6f7a8b-1234-4321-9999-000011112222/3f9a1c2e/photo.jpg";
    await render(
      ["felt.review"],
      transport({
        all: one([
          report(REPORT_ID, {
            event: quake({ eventId: EVENT_ID }),
            comment: "The windows rattled",
            photo: {
              photoId: "9b8c7d6e-0000-1111-2222-333344445555",
              storagePath: PATH,
              status: "approved",
            },
          }),
        ]),
      }),
    );
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId(
          `felt-report-comment-toggle-${REPORT_ID}`,
          {},
          FIRST_PAINT,
        ),
      );
      fireEvent.press(screen.getByTestId(`felt-report-photo-toggle-${REPORT_ID}`));
    });
    expect(screen.getByTestId(`felt-report-comment-${REPORT_ID}`)).toHaveTextContent(
      "The windows rattled",
    );
    const seen: string[] = [];
    const walk = (node: unknown) => {
      if (typeof node === "string") seen.push(node);
      else if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === "object") {
        const n = node as { props?: Record<string, unknown>; children?: unknown };
        const label = n.props?.accessibilityLabel ?? n.props?.["aria-label"];
        if (typeof label === "string") seen.push(label);
        walk(n.children);
      }
    };
    walk(screen.toJSON());
    const all = seen.join(" | ");
    expect(screen.getByTestId(`felt-report-where-${REPORT_ID}`)).toHaveTextContent(
      /Phone \u2066A1B2C3D4\u2069/,
    );
    for (const secret of [
      REPORT_ID,
      EVENT_ID,
      PATH,
      "acc-5e6f7a8b",
      "3f9a1c2e",
      "photo.jpg",
    ]) {
      expect(all).not.toContain(secret);
    }
    expect(all).not.toMatch(/\d+\.\d{3,}/);
    expect(all).toContain("The windows rattled");
  });

  it("shows the distance as whole kilometres, grouped like other counts", async () => {
    await render(
      ["felt.review"],
      transport({
        all: one([report("r1", { distanceKm: 6 }), report("r2", { distanceKm: 1234 })]),
      }),
    );
    expect(
      await screen.findByTestId("felt-report-where-r1", {}, FIRST_PAINT),
    ).toHaveTextContent(new RegExp("\u20666\u2069 km from the earthquake"));
    expect(screen.getByTestId("felt-report-where-r2")).toHaveTextContent(
      new RegExp("\u20661,234\u2069 km from the earthquake"),
    );
    await cleanup();
    await i18n.changeLanguage("ckb");
    await render(
      ["felt.review"],
      transport({
        all: one([report("r1", { distanceKm: 6 }), report("r2", { distanceKm: 1234 })]),
      }),
    );
    expect(
      await screen.findByTestId("felt-report-where-r1", {}, FIRST_PAINT),
    ).toHaveTextContent(new RegExp("\u2066٦\u2069 کم"));
    expect(screen.getByTestId("felt-report-where-r2")).toHaveTextContent(
      new RegExp("\u2066١,٢٣٤\u2069 کم"),
    );
  });

  it("joins the admin earthquake line with an Arabic comma in Sorani, a dot in English", async () => {
    await render(["felt.review"], transport({ all: one([report("r1")]) }));
    expect(
      await screen.findByTestId("felt-report-event-r1", {}, FIRST_PAINT),
    ).toHaveTextContent(/M .*4\.6.* · Near Halabja · .*2026.* · .*bml2026x02/);
    await cleanup();
    await i18n.changeLanguage("ckb");
    await render(["felt.review"], transport({ all: one([report("r1")]) }));
    const line = await screen.findByTestId("felt-report-event-r1", {}, FIRST_PAINT);
    expect(line).toHaveTextContent(/Near Halabja، /);
    expect(line).not.toHaveTextContent(/·/);
  });

  it("names the town in the reader's language, and leaves out an unknown id", async () => {
    await render(
      ["felt.review"],
      transport({
        all: one([report("r1", { town: "erbil" }), report("r2", { town: "not-a-town" })]),
      }),
    );
    expect(
      await screen.findByTestId("felt-report-where-r1", {}, FIRST_PAINT),
    ).toHaveTextContent(/^Near Hawler · /);
    expect(screen.getByTestId("felt-report-where-r2")).toHaveTextContent(/^\u2066?14/);
    expect(screen.getByTestId("felt-report-where-r2")).not.toHaveTextContent(
      /not-a-town|Near/,
    );
    await cleanup();
    await i18n.changeLanguage("ckb");
    await render(
      ["felt.review"],
      transport({ all: one([report("r1", { town: "erbil" })]) }),
    );
    expect(
      await screen.findByTestId("felt-report-where-r1", {}, FIRST_PAINT),
    ).toHaveTextContent(/هەولێر/);
  });

  it("joins the row's parts with an Arabic comma in Sorani", async () => {
    await i18n.changeLanguage("ckb");
    await render(
      ["felt.review"],
      transport({
        all: one([
          report("r1", {
            state: "excluded",
            excluded: { at: SENT, reason: "test", note: null },
          }),
        ]),
      }),
    );
    const where = await screen.findByTestId("felt-report-where-r1", {}, FIRST_PAINT);
    expect(where).toHaveTextContent(/، /);
    expect(where).not.toHaveTextContent(/·/);
    expect(screen.getByTestId("felt-report-first-r1")).not.toHaveTextContent(/·/);
    expect(screen.getByTestId("felt-report-excluded-r1")).toHaveTextContent(
      `${i18n.t("admin.feltReports.filters.excluded")}، ${i18n.t("admin.feltReports.reasons.test")}`,
    );
  });

  it("draws the comment in its own direction, not the app's", async () => {
    await i18n.changeLanguage("ckb");
    await render(
      ["felt.review"],
      transport({
        all: one([
          report("r1", { comment: "It shook hard." }),
          report("r2", { comment: "زۆر لەرزی." }),
        ]),
      }),
    );
    await act(async () => {
      fireEvent.press(
        await screen.findByTestId("felt-report-comment-toggle-r1", {}, FIRST_PAINT),
      );
      fireEvent.press(screen.getByTestId("felt-report-comment-toggle-r2"));
    });
    const latin = StyleSheet.flatten(
      screen.getByTestId("felt-report-comment-r1").props.style,
    ) as {
      writingDirection?: string;
    };
    const sorani = StyleSheet.flatten(
      screen.getByTestId("felt-report-comment-r2").props.style,
    ) as { writingDirection?: string };
    expect(latin.writingDirection).toBe("ltr");
    expect(sorani.writingDirection).toBe("rtl");
  });

  it("reads in Sorani with Eastern Arabic-Indic digits and the phone code in Latin", async () => {
    await i18n.changeLanguage("ckb");
    await render(
      ["felt.review"],
      transport({ all: one([report("r1", { warnings: ["far"] })]) }),
    );
    const where = await screen.findByTestId("felt-report-where-r1", {}, FIRST_PAINT);
    expect(where).toHaveTextContent(/١٤/);
    expect(where).toHaveTextContent(/A1B2C3D4/);
    expect(screen.getByTestId("felt-report-first-r1")).toHaveTextContent(/٤/);
    expect(screen.getByTestId("felt-report-warning-far-r1")).toHaveTextContent(
      i18n.t("admin.feltReports.warnings.far"),
    );
    expect(screen.getByTestId("felt-reports-page-hint")).toHaveTextContent(
      i18n.t("admin.feltReports.hint"),
    );
  });
});
