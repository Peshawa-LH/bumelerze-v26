import { StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

import { LoadFailedNote } from "@/components/LoadFailedNote";
import { useTheme } from "@/theme";
import type { AdminAccess } from "../queries";
import { useTextDir } from "./text-dir";

/**
 * What an admin page shows to a person who may not use it: "Loading…" while the
 * permissions are on their way, "couldn't load" with a new try when they did not arrive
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
  return (
    <View style={[styles.page, { padding: spacing[4] }]}>
      {access.isLoading ? (
        <Text
          style={[typography.bodyDefault, dir, { color: colors.text.secondary }]}
          testID="admin-access-loading"
        >
          {t("nav.loading")}
        </Text>
      ) : access.isFailed ? (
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
