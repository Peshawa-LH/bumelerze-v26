import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { AuthField } from "../components/AuthField";

/** [PS-13] The text sits on the physical left in every language, so in Sorani
 * and Arabic the space at the reading start left it on the edge of the box. */
it("[PS-13] keeps the e-mail address clear of both edges of its box", async () => {
  await render(
    <AuthField
      kind="email"
      label="Email"
      value=""
      onChangeText={() => {}}
      testID="mail"
    />,
  );
  const box = StyleSheet.flatten(screen.getByTestId("mail-box").props.style);
  expect(box.paddingHorizontal).toBe(12);
});
