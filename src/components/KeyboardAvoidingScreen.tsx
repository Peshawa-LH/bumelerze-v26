import { useCallback, useRef, useState, type ComponentRef, type ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";

/**
 * iOS/Android: a screen whose bottom (a docked Send button) moves up above
 * the keyboard instead of staying under it.
 *
 * Android draws the app edge to edge, so the keyboard no longer shrinks the
 * window and a button docked at the bottom stayed under it (Feedback's Send,
 * Android check A1-5, 2 Dec 2026). React Native's `KeyboardAvoidingView`
 * pads by the part the keyboard covers, but measures itself from its parent,
 * not from the top of the phone: below a stack header it pads too little by
 * the header's height. This wrapper measures where the screen starts on the
 * phone and hands that over as the offset. `style` (the screen's own
 * padding and background) goes on an inner view: the avoiding view sets its
 * own bottom padding. `bottomInset` is the safe-area strip the screen already
 * pads its bottom by (the home bar); the keyboard covers that strip, so it is
 * not added on top again and the docked button sits the screen's own gap
 * above the keyboard.
 *
 * The web keeps a plain view: the browser moves the page for its keyboard.
 */
export function KeyboardAvoidingScreen({
  style,
  bottomInset = 0,
  children,
  testID,
}: {
  style?: StyleProp<ViewStyle>;
  bottomInset?: number;
  children: ReactNode;
  testID?: string;
}) {
  const frame = useRef<ComponentRef<typeof View>>(null);
  const [top, setTop] = useState(0);
  const measure = useCallback(() => {
    frame.current?.measureInWindow((_x, y) => {
      if (Number.isFinite(y)) setTop(y);
    });
  }, []);

  return (
    <View ref={frame} style={styles.fill} onLayout={measure}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "web" ? undefined : "padding"}
        keyboardVerticalOffset={top - bottomInset}
        style={styles.fill}
      >
        <View testID={testID} style={[styles.fill, style]}>
          {children}
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
});
