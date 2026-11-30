import { Image } from "expo-image";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useTranslation } from "react-i18next";

import { SNACKBAR_ADMIN_MS, useSnackbar } from "@/components/Snackbar";
import { UserText } from "@/components/UserText";
import { AccountButton } from "@/features/account/components/AccountButton";
import { communityErrorText } from "@/features/community/error-text";
import { ActionButton } from "@/features/eventhub/components/ActionButton";
import { areaTownName } from "@/features/eventhub/area";
import type { EventHubTransport } from "@/features/eventhub/transport";
import {
  formatAbsoluteDual,
  isolateLocalizedTime,
  isolateNumeric,
} from "@/features/events/format";
import { a11yState } from "@/lib/a11y-state";
import { confirmDialog } from "@/lib/dialogs";
import { formatIntegerLocalized, localizeDigits } from "@/lib/format-numbers";
import { useTheme } from "@/theme";
import { useEventLine } from "../hidden-events/event-line";
import { formatCount } from "../people/format";
import { useSignedPhotos } from "../photos/queries";
import type { PhotoQueueTransport } from "../photos/transport";
import { useAdminAccess } from "../queries";
import { ToolCard, ToolSectionTitle, ToolPage, useTextDir } from "../ui";
import { ExcludeSheet, feltReviewErrorText, needsRefetch } from "./ExcludeSheet";
import { useAdminFeltReports, useFeltFind, useFeltReportActions } from "./queries";
import {
  FELT_REPORT_FILTERS,
  type AdminFeltReport,
  type ExcludeInput,
  type FeltFoundEvent,
  type FeltReportEvent,
  type FeltReportFilter,
  type FeltReportsAdminTransport,
} from "./transport";

/**
 * Admin > Felt reports (B2.6 stage 3, migration 0086): the felt reports of
 * the last 30 days, newest first, for `felt.review` (admin, official,
 * moderator). "Don't count" leaves a bad report out of the felt maps and
 * every public count within about 5 minutes; "Count again" undoes it.
 * Nothing is deleted. No name, account, exact location or full device id
 * is ever shown: the phone is its 8-character short code. Every change goes
 * to the activity log.
 */
export function FeltReportsContent({
  transport,
  hubTransport,
  photoTransport,
}: {
  transport?: FeltReportsAdminTransport;
  hubTransport?: EventHubTransport;
  /** Test seam for the signed photo links (`/admin/photos`' helper). */
  photoTransport?: PhotoQueueTransport;
}) {
  const { t, i18n } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const dir = useTextDir();
  const access = useAdminAccess(hubTransport);
  const allowed = access.has("felt.review");
  const snackbar = useSnackbar();
  const eventLine = useEventLine();

  const [filter, setFilter] = useState<FeltReportFilter>("all");
  const [event, setEvent] = useState<FeltReportEvent | null>(null);
  const [finding, setFinding] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [excludeFor, setExcludeFor] = useState<AdminFeltReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // A refusal shown after the rows, not inside one: the row it was about
  // may be gone once the list is read again (withdrawn, changed elsewhere).
  const [pageError, setPageError] = useState<string | null>(null);
  // One "Count again" at a time: native alerts can stack a second confirm.
  const including = useRef(false);
  // The report the sheet shows now (a slow change may finish after it closed).
  const sheetFor = useRef<string | null>(null);
  useEffect(() => {
    sheetFor.current = excludeFor?.reportId ?? null;
  }, [excludeFor]);

  const list = useAdminFeltReports(filter, event?.eventId ?? null, allowed, transport);
  const found = useFeltFind(query, allowed && finding, transport);
  const actions = useFeltReportActions(transport);
  const rows = useMemo(
    () => (list.data?.pages ?? []).flatMap((page) => page.rows),
    [list.data],
  );

  // Search as the person types, after a short pause.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), 350);
    return () => clearTimeout(timer);
  }, [search]);

  const meta = [typography.bodyMeta, dir, { color: colors.text.secondary }];
  const alert = [typography.bodyMeta, dir, { color: colors.status.danger }];

  if (!allowed) {
    return access.isLoading ? null : (
      <ToolPage testID="felt-reports-page">
        <Text style={meta} testID="felt-reports-no-access">
          {t("community.errors.forbidden")}
        </Text>
      </ToolPage>
    );
  }

  function firstLine(row: AdminFeltReport): string {
    return [
      t("admin.photos.intensity", {
        level: t("felt.numberedLabel", {
          number: localizeDigits(String(row.level), i18n.language),
          label: t(`felt.tier1.levels.${row.level}.label`),
        }),
      }),
      isolateLocalizedTime(formatAbsoluteDual(row.submittedAt, i18n.language, t).local),
    ].join(t("admin.joiner"));
  }

  function whereLine(row: AdminFeltReport): string {
    return [
      areaTownName(row.town, i18n.language)
        ? t("admin.feltReports.near", { town: areaTownName(row.town, i18n.language) })
        : null,
      row.distanceKm !== null
        ? t("admin.feltReports.distance", {
            number: isolateNumeric(formatIntegerLocalized(row.distanceKm, i18n.language)),
          })
        : null,
      t("admin.feltReports.phone", { code: isolateNumeric(row.phone) }),
    ]
      .filter(Boolean)
      .join(t("admin.joiner"));
  }

  function notCountedLine(row: AdminFeltReport): string | null {
    if (!row.excluded) {
      return null;
    }
    // For "Other" the note says why.
    const reason =
      row.excluded.reason === "other" && row.excluded.note
        ? row.excluded.note
        : t(`admin.feltReports.reasons.${row.excluded.reason}`);
    return t("admin.feltReports.notCounted", { reason, sep: t("admin.joiner") });
  }

  /** A refusal is seen wherever the list is scrolled: in the snackbar (an
   * alert for screen readers, long enough to read) and at the top of the
   * list until the next action or filter change. */
  function showRefusal(text: string) {
    setPageError(text);
    snackbar.show({ message: text, durationMs: SNACKBAR_ADMIN_MS });
  }

  async function include(row: AdminFeltReport) {
    if (including.current) {
      return;
    }
    including.current = true;
    setBusy(row.reportId);
    setPageError(null);
    try {
      await actions.include(row.reportId);
      snackbar.show({ message: t("admin.feltReports.includedDone") });
    } catch (error) {
      showRefusal(feltReviewErrorText(t, error));
      if (needsRefetch(error)) {
        actions.refresh();
      }
    } finally {
      including.current = false;
      setBusy(null);
    }
  }

  /** "Don't count" from the sheet. A refusal shows in the sheet while it is
   * open for that report; when it was closed meanwhile, after the rows. */
  async function exclude(input: ExcludeInput) {
    setPageError(null);
    try {
      await actions.exclude(input);
    } catch (error) {
      if (sheetFor.current !== input.reportId) {
        showRefusal(feltReviewErrorText(t, error));
        if (needsRefetch(error)) {
          actions.refresh();
        }
      }
      throw error;
    }
  }

  function askInclude(row: AdminFeltReport) {
    confirmDialog({
      title: t("admin.feltReports.includeTitle"),
      message: "",
      confirmLabel: t("admin.feltReports.include"),
      cancelLabel: t("eventHub.thread.cancel"),
      onConfirm: () => {
        if (!including.current) {
          void include(row);
        }
      },
    });
  }

  function choose(next: FeltFoundEvent) {
    setEvent(next);
    setPageError(null);
    setFinding(false);
    setSearch("");
  }

  const input = {
    ...typography.bodyDefault,
    color: colors.text.primary,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.raised,
    paddingHorizontal: spacing[3],
  };

  return (
    <ToolPage testID="felt-reports-page" hint={t("admin.feltReports.hint")}>
      <View
        accessibilityRole="radiogroup"
        style={[styles.wrapRow, { gap: spacing[2] }]}
        testID="felt-reports-filter"
      >
        {FELT_REPORT_FILTERS.map((value) => {
          const selected = filter === value;
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityLabel={t(`admin.feltReports.filters.${value}`)}
              {...a11yState({ checked: selected, selected })}
              onPress={() => {
                setFilter(value);
                setPageError(null);
              }}
              testID={`felt-reports-filter-${value}`}
              style={[
                styles.chip,
                {
                  paddingHorizontal: spacing[3],
                  backgroundColor: selected ? colors.text.primary : "transparent",
                  borderColor: selected ? colors.text.primary : colors.border.default,
                },
              ]}
            >
              <Text
                style={[
                  typography.labelButton,
                  { color: selected ? colors.surface.base : colors.text.primary },
                ]}
              >
                {t(`admin.feltReports.filters.${value}`)}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {event ? (
        <ToolCard testID="felt-reports-event">
          <Text style={[typography.bodyDefault, dir, { color: colors.text.primary }]}>
            {eventLine(event)}
          </Text>
          <View style={styles.wrapRow}>
            <ActionButton
              label={t("admin.feltReports.allEvents")}
              onPress={() => {
                setEvent(null);
                setPageError(null);
              }}
              testID="felt-reports-all-events"
            />
          </View>
        </ToolCard>
      ) : finding ? (
        <View style={{ gap: spacing[3] }} testID="felt-reports-finder">
          <ToolSectionTitle title={t("admin.hubs.findTitle")} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder={t("admin.hubs.searchPlaceholder")}
            placeholderTextColor={colors.text.tertiary}
            accessibilityLabel={t("admin.hubs.searchLabel")}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.search, input, { textAlign: "auto" }]}
            testID="felt-reports-search"
          />
          {found.isLoading ? (
            <Text style={meta}>{t("eventDetail.loading")}</Text>
          ) : found.isError ? (
            <Text
              accessibilityRole="alert"
              style={alert}
              testID="felt-reports-find-error"
            >
              {communityErrorText(t, found.error)}
            </Text>
          ) : found.data && found.data.length === 0 ? (
            <Text style={meta} testID="felt-reports-found-empty">
              {query.trim() === ""
                ? t("admin.hubs.recentEmpty")
                : t("admin.hubs.noMatch")}
            </Text>
          ) : null}
          {found.data?.map((candidate) => (
            <Pressable
              key={candidate.eventId}
              accessibilityRole="button"
              onPress={() => choose(candidate)}
              testID={`felt-reports-found-${candidate.eventId}`}
              style={[
                styles.found,
                {
                  backgroundColor: colors.surface.raised,
                  borderColor: colors.border.default,
                  padding: spacing[3],
                  gap: spacing[1],
                },
              ]}
            >
              <Text style={[typography.bodyDefault, dir, { color: colors.text.primary }]}>
                {eventLine(candidate)}
              </Text>
              <Text style={meta}>
                {t("admin.hiddenEvents.impact.feltReports", {
                  count: candidate.reports,
                  number: formatCount(candidate.reports, i18n.language),
                })}
              </Text>
            </Pressable>
          ))}
          <View style={styles.wrapRow}>
            <ActionButton
              label={t("admin.feltReports.allEvents")}
              onPress={() => {
                setFinding(false);
                setSearch("");
              }}
              testID="felt-reports-finder-close"
            />
          </View>
        </View>
      ) : (
        <View style={styles.wrapRow}>
          <ActionButton
            label={t("admin.feltReports.oneEvent")}
            onPress={() => setFinding(true)}
            testID="felt-reports-one-event"
          />
        </View>
      )}

      {pageError ? (
        <Text accessibilityRole="alert" style={alert} testID="felt-reports-action-error">
          {pageError}
        </Text>
      ) : null}

      {list.isError ? (
        <View style={{ gap: spacing[1] }}>
          <Text accessibilityRole="alert" style={alert} testID="felt-reports-list-error">
            {communityErrorText(t, list.error)}
          </Text>
          <View style={styles.wrapRow}>
            <ActionButton
              label={t("events.retry")}
              onPress={() => void list.refetch()}
              testID="felt-reports-retry"
            />
          </View>
        </View>
      ) : !list.isSuccess ? (
        // Never read yet (or waiting): no "empty" sentence stated as fact.
        <Text style={meta} testID="felt-reports-loading">
          {t("eventDetail.loading")}
        </Text>
      ) : rows.length === 0 ? (
        <Text style={meta} testID="felt-reports-empty">
          {t(`admin.feltReports.empty.${filter}`)}
        </Text>
      ) : null}

      {rows.map((row) => (
        <ReportCard
          key={row.reportId}
          row={row}
          firstLine={firstLine(row)}
          eventText={row.event ? eventLine(row.event) : t("admin.photos.noEvent")}
          whereText={whereLine(row)}
          notCountedText={notCountedLine(row)}
          busy={busy !== null}
          onExclude={() => {
            setPageError(null);
            setExcludeFor(row);
          }}
          onInclude={() => askInclude(row)}
          photoTransport={photoTransport}
        />
      ))}

      {list.hasNextPage ? (
        <AccountButton
          label={
            list.isFetchingNextPage
              ? t("eventDetail.loading")
              : t("admin.feltReports.showMore")
          }
          // Not while the list is read again after a change: the next page
          // would cancel that read and leave a stale row.
          disabled={list.isFetching || busy !== null}
          onPress={() => void list.fetchNextPage()}
          testID="felt-reports-more"
        />
      ) : null}

      {excludeFor ? (
        <ExcludeSheet
          key={excludeFor.reportId}
          report={excludeFor}
          line={firstLine(excludeFor)}
          onClose={() => {
            // Only the sheet of this report: a slow change on report A must
            // not close the sheet opened meanwhile for report B.
            const closing = excludeFor.reportId;
            setExcludeFor((current) => (current?.reportId === closing ? null : current));
          }}
          onExclude={exclude}
          onStale={actions.refresh}
        />
      ) : null}
    </ToolPage>
  );
}

/** A small mark ("Far from the earthquake", "Not counted · ..."): words,
 * never a colour alone. */
function Mark({
  text,
  tone,
  testID,
}: {
  text: string;
  tone: "warning" | "muted";
  testID?: string;
}) {
  const { colors, typography, spacing } = useTheme();
  const dir = useTextDir();
  const color = tone === "warning" ? colors.status.warning : colors.border.default;
  return (
    <View
      testID={testID}
      style={[styles.mark, { borderColor: color, paddingHorizontal: spacing[3] }]}
    >
      <Text style={[typography.labelCaption, dir, { color: colors.text.primary }]}>
        {text}
      </Text>
    </View>
  );
}

/** "Comment" / "Photo": tap to show it on the row (44 px tall in layout). */
function Toggle({
  label,
  open,
  onPress,
  testID,
}: {
  label: string;
  open: boolean;
  onPress: () => void;
  testID: string;
}) {
  const { colors, typography, spacing } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...a11yState({ expanded: open })}
      onPress={onPress}
      testID={testID}
      style={styles.toggle}
    >
      <View
        style={[
          styles.mark,
          {
            borderColor: open ? colors.text.primary : colors.border.default,
            paddingHorizontal: spacing[3],
          },
        ]}
      >
        <Text style={[typography.labelCaption, { color: colors.text.link }]}>
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

function ReportCard({
  row,
  firstLine,
  eventText,
  whereText,
  notCountedText,
  busy,
  onExclude,
  onInclude,
  photoTransport,
}: {
  row: AdminFeltReport;
  firstLine: string;
  eventText: string;
  whereText: string;
  notCountedText: string | null;
  busy: boolean;
  onExclude: () => void;
  onInclude: () => void;
  photoTransport: PhotoQueueTransport | undefined;
}) {
  const { t, i18n } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const dir = useTextDir();
  const [showComment, setShowComment] = useState(false);
  const [showPhoto, setShowPhoto] = useState(false);
  const meta = [typography.bodyMeta, dir, { color: colors.text.secondary }];
  const id = row.reportId;

  return (
    <ToolCard testID={`felt-report-${id}`}>
      <Text
        style={[typography.labelButton, dir, { color: colors.text.primary }]}
        testID={`felt-report-first-${id}`}
      >
        {firstLine}
      </Text>
      <Text style={meta} testID={`felt-report-event-${id}`}>
        {eventText}
      </Text>
      <Text style={meta} testID={`felt-report-where-${id}`}>
        {whereText}
      </Text>
      {notCountedText || row.warnings.length > 0 || row.event?.hidden ? (
        <View style={[styles.wrapRow, { gap: spacing[2] }]}>
          {notCountedText ? (
            <Mark
              text={notCountedText}
              tone="muted"
              testID={`felt-report-excluded-${id}`}
            />
          ) : null}
          {row.event?.hidden ? (
            // The earthquake itself is hidden for everyone (Hidden earthquakes).
            <Mark
              text={t("admin.hiddenEvents.hiddenMark")}
              tone="muted"
              testID={`felt-report-hidden-event-${id}`}
            />
          ) : null}
          {row.warnings.map((warning) => (
            <Mark
              key={warning}
              text={t(`admin.feltReports.warnings.${warning}`)}
              tone="warning"
              testID={`felt-report-warning-${warning}-${id}`}
            />
          ))}
        </View>
      ) : null}
      {row.comment || row.photo ? (
        <View style={[styles.wrapRow, { gap: spacing[2] }]}>
          {row.photo ? (
            <Toggle
              label={t("admin.feltReports.marks.photo")}
              open={showPhoto}
              onPress={() => setShowPhoto((v) => !v)}
              testID={`felt-report-photo-toggle-${id}`}
            />
          ) : null}
          {row.comment ? (
            <Toggle
              label={t("admin.feltReports.marks.comment")}
              open={showComment}
              onPress={() => setShowComment((v) => !v)}
              testID={`felt-report-comment-toggle-${id}`}
            />
          ) : null}
        </View>
      ) : null}
      {showComment && row.comment ? (
        // What the sender wrote: its own direction, not the app's (an
        // English comment in a Sorani list keeps its full stop at the end).
        <UserText
          text={row.comment}
          locale={i18n.language}
          style={{
            ...typography.bodyDefault,
            color: colors.text.primary,
            textAlign: "auto",
          }}
          testID={`felt-report-comment-${id}`}
        />
      ) : null}
      {showPhoto && row.photo ? (
        <ReportPhoto
          path={row.photo.status === "rejected" ? null : row.photo.storagePath}
          testID={`felt-report-photo-${id}`}
          transport={photoTransport}
        />
      ) : null}
      <View style={styles.wrapRow}>
        {row.state === "excluded" ? (
          <ActionButton
            label={t("admin.feltReports.include")}
            disabled={busy}
            onPress={onInclude}
            testID={`felt-report-include-${id}`}
          />
        ) : (
          <ActionButton
            label={t("admin.feltReports.exclude")}
            danger
            disabled={busy}
            onPress={onExclude}
            testID={`felt-report-exclude-${id}`}
          />
        )}
      </View>
    </ToolCard>
  );
}

/** The photo through the felt-photo queue's ten-minute signed link. A
 * rejected photo's file is deleted: no link is asked for. */
function ReportPhoto({
  path,
  testID,
  transport,
}: {
  path: string | null;
  testID: string;
  transport: PhotoQueueTransport | undefined;
}) {
  const { t } = useTranslation();
  const { colors, typography } = useTheme();
  const dir = useTextDir();
  const paths = useMemo(() => (path ? [path] : []), [path]);
  const signed = useSignedPhotos(paths, transport);
  const url = path ? (signed.data?.get(path) ?? null) : null;
  const meta = [typography.bodyMeta, dir, { color: colors.text.secondary }];
  if (path === null) {
    return (
      <Text style={meta} testID={`${testID}-removed`}>
        {t("admin.photos.fileRemoved")}
      </Text>
    );
  }
  if (url) {
    return (
      <Image
        source={{ uri: url }}
        contentFit="contain"
        accessibilityLabel={t("admin.photos.photoLabel")}
        style={[styles.photo, { backgroundColor: colors.surface.sunken }]}
        testID={testID}
      />
    );
  }
  return (
    <Text style={meta} testID={`${testID}-wait`}>
      {signed.isLoading ? t("eventDetail.loading") : t("admin.photos.noImage")}
    </Text>
  );
}

const styles = StyleSheet.create({
  wrapRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center" },
  chip: {
    minHeight: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  search: { minHeight: 48, borderWidth: 1, borderRadius: 10 },
  found: { borderWidth: 1, borderRadius: 12, minHeight: 48 },
  mark: {
    alignSelf: "flex-start",
    minHeight: 32,
    borderWidth: 1,
    borderRadius: 16,
    justifyContent: "center",
  },
  toggle: { minHeight: 44, minWidth: 44, justifyContent: "center" },
  photo: { width: "100%", aspectRatio: 4 / 3, borderRadius: 8 },
});
