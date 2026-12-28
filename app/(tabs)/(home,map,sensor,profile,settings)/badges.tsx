import { Stack } from "expo-router";
import { ScrollView, StyleSheet, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { HeaderBackButton } from "@/components/HeaderBackButton";
import { LoadFailedNote } from "@/components/LoadFailedNote";
import { useMySummary } from "@/features/account/use-my-summary";
import { useTheme } from "@/theme";
import { useTabBarScroll } from "@/features/tab-bar";
import { lazyScreenContent } from "@/components/LazyScreenContent";
import { loadProfileArea } from "@/features/profile/area-loader";

// On the web, downloaded on first use (src/features/profile/area.ts).
const BadgesSection = lazyScreenContent(loadProfileArea, (area) => area.BadgesSection);

/**
 * "All badges": the owner's full collection (earned, locked, and the ranks
 * that can be requested), opened from "See all (N)" on the Profile tab. The
 * public profile only ever shows earned badges; this page is the one place
 * the locked ones and "Request this badge" live. It reads only the person's
 * own numbers, so it has nothing to show or ask about anyone else.
 */
export default function BadgesScreen() {
  const tabBarScroll = useTabBarScroll();
  const { t } = useTranslation();
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const summary = useMySummary();

  return (
    <View style={[styles.flex, { backgroundColor: colors.surface.base }]}>
      <Stack.Screen
        options={{
          title: t("myData.badges.title"),
          // The section below carries its own "Badges n/N" heading; the
          // header keeps the title for the back label and the browser tab
          // but does not draw it twice (review B-27).
          headerTitle: "",
          headerShown: true,
          headerLeft: () => <HeaderBackButton />,
        }}
      />
      <ScrollView
        {...tabBarScroll}
        contentContainerStyle={[
          styles.content,
          {
            padding: spacing[4],
            paddingBottom: insets.bottom + spacing[6],
          },
        ]}
      >
        {summary.statsFailed ? (
          <LoadFailedNote onRetry={summary.refetchStats} testID="badges-failed" />
        ) : (
          <BadgesSection
            entries={summary.badges}
            earned={summary.badgesEarned}
            total={summary.badgesTotal}
            full
          />
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { width: "100%", maxWidth: 560, alignSelf: "center" },
});
