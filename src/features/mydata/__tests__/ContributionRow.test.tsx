import { cleanup, render, screen } from "@testing-library/react-native";

import i18n from "@/i18n";

import { ContributionRow } from "../components/ContributionRow";
import type { ContributionRowViewModel } from "../format";

const BASE_ROW: ContributionRowViewModel = {
  reportId: "report-1",
  dateText: "12 Aug 2026, 3:12 pm",
  eventLabel: null,
  level: 4,
  levelLabel: "4 - Felt by many",
  damage: null,
  syncStatus: "on-device",
  syncStatusText: "On this device",
  hasPhoto: false,
  canWithdraw: true,
  notCounted: false,
};

describe("ContributionRow", () => {
  const originalLanguage = i18n.language;

  beforeEach(async () => {
    if (i18n.language !== "en") {
      await i18n.changeLanguage("en");
    }
  });

  afterEach(async () => {
    await cleanup();
    await i18n.changeLanguage(originalLanguage);
  });

  it("renders the level artwork thumbnail, level label, date, and sync status", async () => {
    await render(<ContributionRow row={BASE_ROW} />);

    expect(screen.getByText("4 - Felt by many")).toBeTruthy();
    expect(screen.getByText("12 Aug 2026, 3:12 pm")).toBeTruthy();
    expect(screen.getByText("On this device")).toBeTruthy();
    expect(
      screen.getByTestId("mydata-level-artwork", { includeHiddenElements: true }),
    ).toBeTruthy();
    // No damage was recorded — no damage thumbnail should render.
    expect(screen.queryByTestId("mydata-damage-artwork", { includeHiddenElements: true })).toBeNull();
  });

  it("shows the unassigned-event fallback text when the report has no eventLabel", async () => {
    await render(<ContributionRow row={BASE_ROW} />);

    expect(screen.getByText("Not linked to a specific event")).toBeTruthy();
  });

  it("shows the event place name instead of the fallback when eventLabel is set", async () => {
    await render(<ContributionRow row={{ ...BASE_ROW, eventLabel: "32 km SE of Halabja, Iraq" }} />);

    expect(screen.getByText("32 km SE of Halabja, Iraq")).toBeTruthy();
    expect(screen.queryByText("Not linked to a specific event")).toBeNull();
  });

  it("renders the damage thumbnail and line when a damage grade is present", async () => {
    await render(
      <ContributionRow
        row={{
          ...BASE_ROW,
          damage: {
            typology: "lowrise",
            grade: 2,
            label: "Large wall cracks, some fallen plaster or masonry",
            typologyLabel: "Single-storey or low-rise building (Iraqi-typical)",
          },
        }}
      />,
    );

    expect(
      screen.getByTestId("mydata-damage-artwork", { includeHiddenElements: true }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Single-storey or low-rise building (Iraqi-typical): Large wall cracks, some fallen plaster or masonry",
      ),
    ).toBeTruthy();
  });

  it("shows a distinct color/label for a submitted report", async () => {
    await render(
      <ContributionRow row={{ ...BASE_ROW, syncStatus: "submitted", syncStatusText: "Submitted" }} />,
    );

    expect(screen.getByText("Submitted")).toBeTruthy();
  });

  it("shows the photo-attached indicator when hasPhoto is true, and hides it otherwise", async () => {
    await render(<ContributionRow row={{ ...BASE_ROW, hasPhoto: true }} />);
    expect(screen.getByText("Photo attached")).toBeTruthy();

    await cleanup();
    await render(<ContributionRow row={BASE_ROW} />);
    expect(screen.queryByText("Photo attached")).toBeNull();
  });

  it("shows \"Not counted\" and the line under it for a report a reviewer left out (3.22, 3.23)", async () => {
    const onWithdraw = jest.fn();
    const view = await render(
      <ContributionRow
        row={{
          ...BASE_ROW,
          syncStatus: "submitted",
          syncStatusText: "Not counted",
          notCounted: true,
        }}
        onWithdraw={onWithdraw}
      />,
    );
    expect(view.getByTestId("mydata-status-report-1")).toHaveTextContent("Not counted");
    expect(view.getByTestId("mydata-not-counted-report-1")).toHaveTextContent(
      "Bumelerze left this report out of the maps and counts. It stays in your list.",
    );
    // Withdraw is still offered.
    expect(view.getByTestId("withdraw-report-1")).toBeTruthy();
  });

  it("has no not-counted line for a counted report", async () => {
    const view = await render(
      <ContributionRow row={{ ...BASE_ROW, syncStatus: "submitted", syncStatusText: "Submitted" }} />,
    );
    expect(view.queryByTestId("mydata-not-counted-report-1")).toBeNull();
  });

  it("reads \"Not counted\" in Sorani", async () => {
    await i18n.changeLanguage("ckb");
    const view = await render(
      <ContributionRow
        row={{ ...BASE_ROW, syncStatus: "submitted", syncStatusText: "x", notCounted: true }}
      />,
    );
    expect(view.getByTestId("mydata-not-counted-report-1")).toHaveTextContent(
      i18n.t("myData.notCountedLine"),
    );
    expect(i18n.t("myData.notCountedLine")).not.toMatch(/[A-Za-z]/);
  });
});
