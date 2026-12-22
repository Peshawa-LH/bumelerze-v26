import { render, screen } from "@testing-library/react-native";

import { SettingsOptionList } from "../components/SettingsOptionList";

/** Settings → Language (first-visitor walk F-4): the language being loaded
 * shows a spinner on its own row and is announced as busy. */
const OPTIONS = [
  { value: "en", label: "English" },
  { value: "kmr", label: "Kurmancî" },
] as const;

it("shows a spinner on the busy option only, and marks it busy", async () => {
  await render(
    <SettingsOptionList
      options={OPTIONS}
      selected="en"
      onSelect={() => undefined}
      disabled
      busyValue="kmr"
      testIDPrefix="lang"
    />,
  );
  expect(screen.getByTestId("lang-kmr-busy", { includeHiddenElements: true })).toBeTruthy();
  expect(screen.queryByTestId("lang-en-busy", { includeHiddenElements: true })).toBeNull();
  expect(screen.getByTestId("lang-kmr").props.accessibilityState).toMatchObject({ busy: true });
  expect(screen.getByTestId("lang-en").props.accessibilityState).toMatchObject({ busy: false });
});

it("shows no spinner when nothing is busy", async () => {
  await render(
    <SettingsOptionList options={OPTIONS} selected="en" onSelect={() => undefined} testIDPrefix="lang" />,
  );
  expect(screen.queryByTestId("lang-kmr-busy", { includeHiddenElements: true })).toBeNull();
});
