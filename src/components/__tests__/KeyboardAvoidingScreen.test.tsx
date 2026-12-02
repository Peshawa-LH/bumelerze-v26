import { render, screen } from "@testing-library/react-native";
import { Platform, Text } from "react-native";

import { KeyboardAvoidingScreen } from "../KeyboardAvoidingScreen";

// React Native's avoiding view, shown as a plain view that carries the two
// settings this screen hands it.
jest.mock("react-native/Libraries/Components/Keyboard/KeyboardAvoidingView", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require inside a jest.mock factory
  const { View } = require("react-native");
  return {
    __esModule: true,
    default: ({
      behavior,
      keyboardVerticalOffset,
      children,
    }: {
      behavior?: string;
      keyboardVerticalOffset?: number;
      children?: unknown;
    }) => (
      <View testID="avoiding" behavior={behavior} offset={keyboardVerticalOffset}>
        {children}
      </View>
    ),
  };
});

const ORIGINAL_OS = Platform.OS;

afterEach(() => {
  Platform.OS = ORIGINAL_OS;
});

async function renderScreen() {
  await render(
    <KeyboardAvoidingScreen testID="screen" bottomInset={34} style={{ paddingBottom: 54 }}>
      <Text>Send feedback</Text>
    </KeyboardAvoidingScreen>,
  );
  return screen.getByTestId("avoiding");
}

describe("KeyboardAvoidingScreen (Android check A1-5)", () => {
  it.each(["ios", "android"] as const)(
    "%s: moves the docked bottom up with the keyboard",
    async (os) => {
      Platform.OS = os;
      const avoiding = await renderScreen();
      expect(avoiding.props.behavior).toBe("padding");
    },
  );

  it("leaves the home-bar strip out: the keyboard covers it", async () => {
    Platform.OS = "android";
    const avoiding = await renderScreen();
    // Before the screen is measured it starts at the top of the phone.
    expect(avoiding.props.offset).toBe(-34);
  });

  it("keeps the screen's own padding on the inner view", async () => {
    await renderScreen();
    expect(screen.getByTestId("screen")).toHaveStyle({ paddingBottom: 54 });
    expect(screen.getByText("Send feedback")).toBeTruthy();
  });

  it("web: a plain view, the browser moves the page itself", async () => {
    Platform.OS = "web";
    const avoiding = await renderScreen();
    expect(avoiding.props.behavior).toBeUndefined();
  });
});
