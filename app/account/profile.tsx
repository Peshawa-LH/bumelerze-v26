import { useQueryClient } from "@tanstack/react-query";
import { Stack, useRouter } from "expo-router";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { HeaderBackButton } from "@/components/HeaderBackButton";
import { LoadFailedNote } from "@/components/LoadFailedNote";
import { AccountButton } from "@/features/account/components/AccountButton";
import { ProfileForm } from "@/features/account/components/ProfileForm";
import { useAccount } from "@/features/account/use-account";
import { useProfileAbout } from "@/features/account/use-profile-about";
import { KEYBOARD_AWARE_SCROLL } from "@/lib/keyboard-scroll";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";

/** Create / edit the account profile. Needs a signed-in account. */
export default function ProfileScreen() {
  const { t } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const account = useAccount();
  const queryClient = useQueryClient();
  // Bio, city and the name-change allowance (migration 0058).
  const about = useProfileAbout(account.status === "account" ? account.userId : null);

  const message = {
    color: colors.text.secondary,
    fontSize: typography.bodyDefault.fontSize,
    fontFamily: nativeFontFamily(typography.bodyDefault),
    ...READING_START,
    lineHeight: typography.bodyDefault.lineHeight,
  };

  let body;
  if (account.status === "account") {
    body =
      account.profileLoaded && about.status !== "loading" ? (
        // Keyed so the form re-initializes if the stored rows change under it.
        <ProfileForm
          key={account.userId ?? "account"}
          profile={account.profile}
          privateProfile={account.privateProfile}
          about={about.status === "ready" ? about.about : undefined}
          onRetryAbout={about.status === "failed" ? about.retry : undefined}
          onSaved={() => {
            // the public part of the Profile tab (bio, city) and the allowance
            void queryClient.invalidateQueries({ queryKey: ["community"] });
            void queryClient.invalidateQueries({ queryKey: ["account", "about"] });
          }}
        />
      ) : account.profileFailed && !account.profileLoaded ? (
        <LoadFailedNote onRetry={account.refreshProfile} testID="profile-failed" />
      ) : (
        <Text style={message}>{t("account.profile.loading")}</Text>
      );
  } else if (account.status === "loading") {
    body = <Text style={message}>{t("account.profile.loading")}</Text>;
  } else {
    body = (
      <View style={{ gap: spacing[3] }}>
        <Text style={message}>{t("account.profile.needsAccount")}</Text>
        <AccountButton
          tone="primary"
          label={t("account.signIn.title")}
          onPress={() => router.replace("/account/sign-in")}
          testID="profile-go-sign-in"
        />
      </View>
    );
  }

  return (
    <View style={[styles.flex, { backgroundColor: colors.surface.base }]}>
      <Stack.Screen
        options={{
          title: t("account.profile.title"),
          headerShown: true,
          headerLeft: () => <HeaderBackButton />,
        }}
      />
      <ScrollView
        {...KEYBOARD_AWARE_SCROLL}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          gap: spacing[4],
          padding: spacing[5],
          paddingBottom: insets.bottom + spacing[6],
        }}
      >
        {/* The title is the stack header's alone (review B-27). */}
        {body}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
});
