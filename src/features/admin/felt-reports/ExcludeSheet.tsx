import type { TFunction } from "i18next";
import { useState } from "react";
import { StyleSheet, Text, TextInput } from "react-native";
import { useTranslation } from "react-i18next";

import { useSnackbar } from "@/components/Snackbar";
import { AccountButton } from "@/features/account/components/AccountButton";
import { communityErrorText } from "@/features/community/error-text";
import { useTheme } from "@/theme";
import { Group, RadioRow } from "../hidden-events/HideSheet";
import { Sheet } from "../people/components/Sheet";
import { useTextDir } from "../ui";
import {
  cleanExcludeNote,
  EXCLUDE_NOTE_MAX_LENGTH,
  EXCLUDE_REASONS,
  feltReviewErrorKind,
  type AdminFeltReport,
  type ExcludeInput,
  type ExcludeReason,
} from "./transport";

/** The words for a refusal (`feltReviewErrorKind`): 3.20, 3.21, the note
 * line, the generic "Couldn't do that. Try again.", else the shared words
 * ("Not allowed." for not_allowed). */
export function feltReviewErrorText(t: TFunction, error: unknown): string {
  switch (feltReviewErrorKind(error)) {
    case "changed":
      return t("admin.feltReports.errors.changed");
    case "withdrawn":
      return t("admin.feltReports.errors.withdrawn");
    case "note":
      return t("admin.hiddenEvents.errors.noteRequired");
    case "stale":
      return t("community.errors.unknown");
    default:
      return communityErrorText(t, error);
  }
}

/** True when a refusal means the row on screen is out of date: read the
 * list again. */
export function needsRefetch(error: unknown): boolean {
  const kind = feltReviewErrorKind(error);
  return kind === "changed" || kind === "withdrawn" || kind === "stale";
}

/**
 * "Don't count this report?" (wording 3.14-3.18): why, a short note (needed
 * for "Other"), what the sender sees (3.16), for a report in a possible
 * earthquake the note that the earthquake itself stays (3.17), and the
 * button. Checked here first, then on the server.
 */
export function ExcludeSheet({
  report,
  line,
  onClose,
  onExclude,
  onStale,
}: {
  report: AdminFeltReport;
  /** "Felt: ... · time", the row's first line. */
  line: string;
  onClose: () => void;
  onExclude: (input: ExcludeInput) => Promise<unknown>;
  /** The row was changed elsewhere or withdrawn: read the list again. */
  onStale: () => void;
}) {
  const { t } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const dir = useTextDir();
  const snackbar = useSnackbar();
  const [reason, setReason] = useState<ExcludeReason | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const meta = [typography.bodyMeta, dir, { color: colors.text.secondary }];

  async function exclude() {
    const cleanNote = cleanExcludeNote(note);
    if (reason === null) {
      // The button stays off until a reason is chosen.
      return;
    }
    if (reason === "other" && !cleanNote) {
      setErrorText(t("admin.hiddenEvents.errors.noteRequired"));
      return;
    }
    setBusy(true);
    setErrorText(null);
    try {
      await onExclude({ reportId: report.reportId, reason, note: cleanNote });
      snackbar.show({ message: t("admin.feltReports.excludedDone") });
      onClose();
    } catch (error) {
      setErrorText(feltReviewErrorText(t, error));
      if (needsRefetch(error)) {
        onStale();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={t("admin.feltReports.sheetTitle")}
      subtitle={line}
      onClose={onClose}
      testID={`exclude-sheet-${report.reportId}`}
    >
      <Text style={[typography.labelButton, dir, { color: colors.text.primary }]}>
        {t("admin.feltReports.why")}
      </Text>
      <Group label={t("admin.feltReports.why")} testID="exclude-reason">
        {EXCLUDE_REASONS.map((value) => (
          <RadioRow
            key={value}
            label={t(`admin.feltReports.reasons.${value}`)}
            selected={reason === value}
            onPress={() => {
              setReason(value);
              setErrorText(null);
            }}
            testID={`exclude-reason-${value}`}
          />
        ))}
      </Group>

      <Text style={meta}>{t("admin.hiddenEvents.noteLabel")}</Text>
      <TextInput
        value={note}
        onChangeText={(value) => {
          setNote(value);
          setErrorText(null);
        }}
        multiline
        maxLength={EXCLUDE_NOTE_MAX_LENGTH}
        accessibilityLabel={t("admin.hiddenEvents.noteLabel")}
        style={[
          styles.note,
          typography.bodyDefault,
          dir,
          {
            color: colors.text.primary,
            borderColor: colors.border.default,
            backgroundColor: colors.surface.base,
            paddingHorizontal: spacing[3],
            paddingVertical: spacing[2],
            textAlign: "auto",
          },
        ]}
        testID="exclude-note"
      />

      <Text style={meta} testID="exclude-sender-note">
        {t("admin.feltReports.sheetNote")}
      </Text>
      {report.event?.possible ? (
        <Text style={meta} testID="exclude-possible-hint">
          {t("admin.feltReports.possibleHint")}
        </Text>
      ) : null}

      {/* Above the button: below it, a long sheet would push it off a phone screen. */}
      {errorText ? (
        <Text
          accessibilityRole="alert"
          style={[meta, { color: colors.status.danger }]}
          testID="exclude-error"
        >
          {errorText}
        </Text>
      ) : null}
      <AccountButton
        label={t("admin.feltReports.exclude")}
        tone="destructiveSolid"
        disabled={busy || reason === null}
        onPress={() => void exclude()}
        testID="exclude-confirm"
      />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  note: { minHeight: 72, borderWidth: 1, borderRadius: 10, textAlignVertical: "top" },
});
