import { Platform } from "react-native";

/**
 * The `KeyboardAvoidingView` behaviour for a bottom sheet shown in a `Modal`
 * (the share sheet, the admin sheets): the sheet pads itself up by the part
 * of the screen the keyboard covers, so its text box and buttons stay above
 * the keyboard.
 *
 * iOS needed this from the start. Android draws the app edge to edge, so the
 * keyboard no longer shrinks the window either, and the keyboard covered the
 * share sheet's caption and all four buttons (A2-4, Android parity sweep
 * 2026-12-03). The web leaves it to the browser, which moves the page.
 */
export function sheetKeyboardBehavior(): "padding" | undefined {
  return Platform.OS === "web" ? undefined : "padding";
}
