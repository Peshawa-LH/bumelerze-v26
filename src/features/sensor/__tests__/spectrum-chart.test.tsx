import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { Dimensions } from "react-native";

import i18n from "@/i18n";
import { SpectrumChart } from "../components/SpectrumChart";
import { ViewSwitch } from "../components/ViewSwitch";

type Node = { props?: Record<string, unknown>; children?: unknown[] } | string | null;
function texts(node: Node | Node[], out: Record<string, unknown>[] = []) {
  if (Array.isArray(node)) node.forEach((child) => texts(child, out));
  else if (node && typeof node === "object") {
    if (node.props && "y" in node.props) {
      out.push({ ...node.props, words: JSON.stringify(node) });
    }
    texts((node.children ?? []) as Node[], out);
  }
  return out;
}

describe("Sensor charts on a narrow screen", () => {
  afterEach(async () => {
    await cleanup();
    jest.restoreAllMocks();
  });

  it("[SE-13] keeps the period label clear of the edge and of the numbers", async () => {
    await render(
      <SpectrumChart
        spectrum={null}
        periodAxisLabel="Period (s)"
        saAxisLabel="g"
        accessibilityLabel="Spectrum"
      />,
    );
    await act(async () => {
      fireEvent(screen.getByLabelText("Spectrum"), "layout", {
        nativeEvent: { layout: { width: 320, height: 240, x: 0, y: 0 } },
      });
    });
    const yOf = (word: string) => {
      const hit = texts(screen.toJSON() as Node).filter((n) =>
        String(n.words).includes(`"${word}"`),
      );
      return Number([hit[0]?.y].flat()[0]);
    };
    // Room for the letters that reach below the line, inside the border.
    expect(yOf("Period (s)")).toBeLessThanOrEqual(240 - 2 - 5);
    expect(yOf("Period (s)") - yOf("0.5")).toBeGreaterThanOrEqual(13);
  });

  it.each([
    [320, 0],
    [390, 3],
  ])(
    "[SE-13] at %i px the switch shows %i pictures beside its names",
    async (width, n) => {
      jest
        .spyOn(Dimensions, "get")
        .mockReturnValue({ width, height: 640, scale: 2, fontScale: 1 });
      await render(<ViewSwitch value="traces" onChange={jest.fn()} />);
      expect(screen.queryAllByTestId("view-switch-icon")).toHaveLength(n);
      expect(screen.getByText(i18n.t("sensor.view.spectrum"))).toBeTruthy();
    },
  );
});
