import { Stack } from "expo-router";
import { View } from "react-native";
import { useTranslation } from "react-i18next";

import { HeaderBackButton } from "@/components/HeaderBackButton";
import { lazyScreenContent } from "@/components/LazyScreenContent";
import { loadAdminArea } from "@/features/admin/area-loader";
import { useTheme } from "@/theme";

// On the web, downloaded on first use (src/features/admin/area.ts).
const FeltReportsContent = lazyScreenContent(
  loadAdminArea,
  (area) => area.FeltReportsContent,
);

/** Admin > Felt reports: leave a bad felt report out of the maps and counts,
 * and count it again (`felt.review`, migration 0086). */
export default function AdminFeltReportsScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface.base }}>
      <Stack.Screen
        options={{
          title: t("admin.tools.feltReports"),
          headerShown: true,
          headerLeft: () => <HeaderBackButton />,
        }}
      />
      <FeltReportsContent />
    </View>
  );
}
