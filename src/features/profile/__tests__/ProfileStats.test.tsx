import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { ProfileStats } from "../components/ProfileStats";

/** [PS-14] Three equal columns cut the long Sorani words for followers and
 * following to the same "شوێنکەوت…" at 320 px, beside a half-empty "posts". */
it("[PS-14] gives each word the width it needs", async () => {
  await render(<ProfileStats posts={1} followers={2} following={3} />);
  const cell = StyleSheet.flatten(screen.getByTestId("count-followers").props.style);
  expect(cell).toMatchObject({ flexGrow: 1, flexShrink: 1, flexBasis: "auto" });
});
