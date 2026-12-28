import { StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

import { LoadFailedNote } from "@/components/LoadFailedNote";
import { useTheme } from "@/theme";
import type { AdminAccess } from "../queries";
import { useTextDir } from "./text-dir";

/**
 * What an admin page shows to a person who may not use it: nothing while the
 * permissions load, "couldn't load" with a new try when they did not arrive
 * (a lost connection is not a missing right), and otherwise "not allowed".
 */
export function NoAccess({
  access,
  testID,
}: {
  access: Pick<AdminAccess, "isLoading" | "isFailed" | "refetch">;
  testID: string;
}) {
  const { t } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const dir = useTextDir();
  if (access.isLoading) {
    return null;
  }
  return (
    <View style={[styles.page, { padding: spacing[4] }]}>
      {access.isFailed ? (
        <LoadFailedNote onRetry={access.refetch} testID="admin-access-failed" />
      ) : (
        <Text
          style={[typography.bodyDefault, dir, { color: colors.text.secondary }]}
          testID={testID}
        >
          {t("community.errors.forbidden")}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 560, alignSelf: "center" },
});
