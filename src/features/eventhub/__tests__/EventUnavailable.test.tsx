import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import "@/i18n";
import { EventUnavailable } from "../components/EventUnavailable";

it("says the page could not load and offers a Retry of at least 44", async () => {
  const onRetry = jest.fn();
  await render(<EventUnavailable onRetry={onRetry} />);
  expect(screen.getByText("Couldn't load. Check your connection.")).toBeTruthy();
  const retry = screen.getByRole("button", { name: "Retry" });
  expect(StyleSheet.flatten(retry.props.style).minHeight).toBeGreaterThanOrEqual(44);
  await fireEvent.press(retry);
  expect(onRetry).toHaveBeenCalledTimes(1);
});
