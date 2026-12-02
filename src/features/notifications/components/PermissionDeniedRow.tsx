import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

import { useTheme, nativeFontFamily, READING_START } from "@/theme";

import { openNotificationSettings } from "../open-notification-settings";

/**
 * Settings-link row shown only while notification permission is denied —
 * same pattern as `app/(tabs)/(settings)/settings.tsx`'s `LocationPermissionSection`
 * (status text + "Open Settings" deep link into the OS settings app — on
 * Android the app's own Notifications page, `open-notification-settings.ts` —
 * since neither platform lets an app re-prompt after an explicit denial).
 */
export function PermissionDeniedRow() {
  const { t } = useTranslation();
  const { colors, typography, spacing } = useTheme();

  return (
    <View
      style={[
        styles.row,
        { borderColor: colors.status.warning, gap: spacing[2], padding: spacing[3] },
      ]}
    >
      <Text
        style={{
          color: colors.text.primary,
          fontSize: typography.bodyMeta.fontSize,
          fontFamily: nativeFontFamily(typography.bodyMeta),
          ...READING_START,
          lineHeight: typography.bodyMeta.lineHeight,
          flex: 1,
        }}
      >
        {t("notificationSettings.permission.deniedStatus")}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => void openNotificationSettings()}
        hitSlop={12}
        style={styles.target}
        testID="notification-permission-open-settings"
      >
        <Text
          style={{
            color: colors.text.link,
            fontSize: typography.labelButton.fontSize,
            fontFamily: nativeFontFamily(typography.labelButton),
            ...READING_START,
            fontWeight: typography.labelButton.fontWeight,
          }}
        >
          {t("notificationSettings.permission.openSettings")}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    borderWidth: 1,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
  },
  // 44 pt in the real layout, not only through hitSlop.
  target: { minHeight: 44, minWidth: 44, justifyContent: "center" },
});
