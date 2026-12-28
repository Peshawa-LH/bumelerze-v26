import { StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

import { ActionButton } from "@/features/eventhub/components/ActionButton";
import { useTheme } from "@/theme";
import { useTextDir } from "./text-dir";

/** Why a list is not there, and a button to try again. */
export function LoadError({
  text,
  onRetry,
  testID,
}: {
  text: string;
  onRetry: () => Promise<unknown>;
  testID: string;
}) {
  const { t } = useTranslation();
  const { colors, typography } = useTheme();
  const dir = useTextDir();
  return (
    <View style={styles.note}>
      <Text
        accessibilityRole="alert"
        style={[typography.bodyMeta, dir, { color: colors.status.danger }]}
        testID={testID}
      >
        {text}
      </Text>
      <ActionButton
        label={t("events.retry")}
        onPress={() => void onRetry()}
        testID={`${testID}-retry`}
      />
    </View>
  );
}

const styles = StyleSheet.create({ note: { alignItems: "flex-start" } });
