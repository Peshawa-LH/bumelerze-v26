import { useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import { useTranslation } from "react-i18next";

import {
  EventListScreen,
  PossibleEventCard,
  selectHomeFeedEvents,
  useNotableTailEvents,
  useRegionEvents,
  usePossibleEvents,
} from "@/features/events";
import {
  FELT_PILL_CLEARANCE,
  FeltReportPill,
  resolveHomeFeltAssociation,
} from "@/features/felt";
import {
  applyHomePins,
  HomeNoticeBanner,
  useHiddenIndex,
  useHomeExtras,
  useHomeNoticeStore,
  visibleNotice,
  withoutHidden,
  withoutHiddenPossible,
} from "@/features/home-extras";
import { HomeSafeBanner, useSafePrompt } from "@/features/safe";
import { BeReadyCard } from "@/features/safety";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";

/**
 * Home / region-first feed (the v1 spec §4.1) — the default landing screen,
 * cached-first. Header row links to World, Significant, and Historical
 * (pushed routes, not tabs — D11 region-first inversion); Catalog was a
 * fourth header link until owner feedback (2026-08-21: "we don't remove the
 * catalog, instead in order to access catalog you go through Historical")
 * — a direct Home link made the header crowded on a phone, so Catalog is
 * now reachable only one tap further in, from Historical's own footer link
 * (`app/(tabs)/(home,map,sensor,profile,settings)/historical.tsx`). Also hosts the
 * persistent felt-report pill (D8, brief point 4) — association is
 * resolved HERE (most recent regional event within the last hour, else
 * unassociated) using the already-loaded region feed, not inside the pill
 * itself, so the pill component stays a dumb navigation trigger reusable on
 * Event Detail too. The displayed list itself is picked by the adaptive
 * Home-feed policy (`selectHomeFeedEvents`, `features/events/
 * home-feed-policy.ts`, the August 2026 update plan §1.1) — this screen stays
 * "dumb": it feeds the policy the region + notable-tail pools and renders
 * whatever it decides, all window/floor/notable-carve-out logic lives in
 * that one pure, unit-tested module. The title row and its three links are
 * the only fixed chrome; the "Be ready" card (or the "Are you safe?" banner
 * in its place) and the possible-event cards scroll away with the feed
 * (review A-19: fixed, they held about a quarter of a phone's height).
 */
export default function HomeScreen() {
  const { t } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const router = useRouter();
  // The header links once they wrapped beside the title: they then take a
  // line of their own under it (A2-3). At Android's 130 % text in Sorani the
  // group squeezed in beside the title and dropped one word to a line of its
  // own; React Native's layout keeps a wrapping row on the title's line.
  const [linksStacked, setLinksStacked] = useState(false);
  const handleLinksLayout = useCallback((event: LayoutChangeEvent) => {
    if (event.nativeEvent.layout.height > HEADER_LINK_ROW_HEIGHT * 1.5) {
      setLinksStacked(true);
    }
  }, []);

  const {
    events: regionEvents,
    isInitialLoading,
    isOfflineIsh,
    isHardError,
    isRefreshing,
    dataUpdatedAt,
    reserveSince,
    refetch,
  } = useRegionEvents();

  // Admin > Home screen (migration 0084): the message from Bumelerze and up
  // to three earthquakes chosen by hand; and the earthquakes Bumelerze hid
  // for everyone (migration 0085: a second card for one earthquake, or not a
  // real one). A hidden one is taken out of everything below, by its ids
  // only (`features/home-extras/hidden.ts`), so the card that stays is kept.
  const extras = useHomeExtras();
  const hidden = useHiddenIndex(extras);
  const events = useMemo(
    () => withoutHidden(regionEvents, hidden),
    [regionEvents, hidden],
  );

  // Felt-pill association deliberately uses the feed BEFORE the Home
  // display policy: a person can feel an event the Home display floor hides.
  // Never a hidden one, though: the report would go to a card nobody sees.
  const associatedEventId = resolveHomeFeltAssociation(events);
  // The matched Event itself (not just its id) — passed to FeltReportPill
  // so it can build the registration snapshot the report resolves against
  // a canonical server uuid with (migration 0011). Same array `events`
  // already holds, no extra fetch.
  const associatedEvent = associatedEventId
    ? (events.find((event) => event.id === associatedEventId) ?? null)
    : null;

  // Adaptive Home-feed policy (the August 2026 update plan §1.1) — a pure
  // function over the region feed pool (already up to
  // REGION_FEED_WINDOW_DAYS, config.ts) UNION the rare M>=6/12-month
  // notable-tail pool, which reaches further back than the region pool
  // alone does. `selectHomeFeedEvents` handles its own dedup across the
  // two pools — see its own doc comment.
  const { events: notableTailFeed } = useNotableTailEvents();
  const notableTailEvents = useMemo(
    () => withoutHidden(notableTailFeed, hidden),
    [notableTailFeed, hidden],
  );
  const { events: policyEvents, notableIds } = useMemo(
    () => selectHomeFeedEvents([...events, ...notableTailEvents]),
    [events, notableTailEvents],
  );

  // The chosen earthquakes lead the list, whatever the policy above would
  // show (older, smaller or farther away), and are not repeated lower down.
  // The message and the chosen ones end by the phone's clock, so an offline
  // phone also stops showing them.
  const hiddenNoticeId = useHomeNoticeStore((state) => state.hiddenNoticeId);
  const hideNotice = useHomeNoticeStore((state) => state.hide);
  // A roughly-current instant, as in EventListScreen (re-renders on every
  // fetch keep it fresh), to the minute so the list below is not rebuilt on
  // every render.
  // eslint-disable-next-line react-hooks/purity -- see comment above
  const nowMs = Date.now();
  const minute = Math.floor(nowMs / 60_000);
  const notice = visibleNotice(extras, nowMs, hiddenNoticeId);
  const { shownEvents, chosenIds } = useMemo(() => {
    const { chosen, rest } = applyHomePins(
      [...events, ...notableTailEvents],
      policyEvents,
      extras,
      minute * 60_000,
    );
    return {
      shownEvents: [...chosen, ...rest],
      chosenIds: new Set(chosen.map((event) => event.id)),
    };
  }, [events, notableTailEvents, policyEvents, extras, minute]);

  // D26 item 3: crowd-detected possible events, shown above the list —
  // exempt from the adaptive policy's magnitude floor (they have no
  // magnitude to compare against it in the first place). Empty/unconfigured
  // resolves to an empty array, so this renders nothing extra when there's
  // nothing to show.
  const { events: possibleFeed } = usePossibleEvents();
  const possibleEvents = useMemo(
    () => withoutHiddenPossible(possibleFeed, hidden),
    [possibleFeed, hidden],
  );

  // "Are you safe?" (I'm safe v1, entry T2): a strong earthquake that probably
  // shook this phone's position at intensity V or more. Decided on the
  // phone; its position is never sent. Takes the "Be ready" card's place.
  const safePrompt = useSafePrompt(events);

  return (
    <View style={styles.flex}>
      <EventListScreen
        events={shownEvents}
        isInitialLoading={isInitialLoading}
        isOfflineIsh={isOfflineIsh}
        isHardError={isHardError}
        isRefreshing={isRefreshing}
        dataUpdatedAt={dataUpdatedAt}
        reserveSince={reserveSince}
        emptyMessage={t("home.emptyState")}
        onRefetch={() => void refetch()}
        applyTopInset
        notableEventIds={notableIds}
        chosenEventIds={chosenIds}
        bottomClearance={FELT_PILL_CLEARANCE}
        headerContent={
          <>
            <View
              style={[
                styles.header,
                { paddingHorizontal: spacing[4], paddingBottom: spacing[3] },
              ]}
            >
              <Text
                accessibilityRole="header"
                style={{
                  color: colors.text.primary,
                  fontSize: typography.h1.fontSize,
                  fontFamily: nativeFontFamily(typography.h1),
                  ...READING_START,
                  lineHeight: typography.h1.lineHeight,
                  fontWeight: typography.h1.fontWeight,
                }}
              >
                {t("home.title")}
              </Text>
              <View
                testID="home-header-links"
                onLayout={handleLinksLayout}
                style={[
                  styles.links,
                  { gap: spacing[3] },
                  linksStacked && styles.linksStacked,
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  onPress={() => router.push("/world")}
                  // A real 44 pt row (review A-9: the text alone measured
                  // 18 px and a vertical hitSlop only reached 38 px). No
                  // horizontal hitSlop: the three links sit only spacing[3]
                  // (12 px) apart, so grown-sideways hit areas would overlap
                  // and mis-target taps.
                  style={styles.headerLink}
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
                    {t("events.viewWorld")}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => router.push("/significant")}
                  style={styles.headerLink}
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
                    {t("events.viewSignificant")}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => router.push("/historical")}
                  style={styles.headerLink}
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
                    {t("events.viewHistorical")}
                  </Text>
                </Pressable>
              </View>
            </View>
          </>
        }
        listHeaderContent={
          <>
            {notice ? (
              <HomeNoticeBanner notice={notice} onHide={() => hideNotice(notice.id)} />
            ) : null}
            {safePrompt.event ? (
              <HomeSafeBanner event={safePrompt.event} onDismiss={safePrompt.dismiss} />
            ) : (
              /* New readers: one calm pointer to the Safety guide (D79). */
              <BeReadyCard />
            )}
            {possibleEvents.length > 0 ? (
              <View
                style={[
                  styles.possibleEvents,
                  {
                    paddingHorizontal: spacing[4],
                    paddingBottom: spacing[3],
                    gap: spacing[3],
                  },
                ]}
              >
                {possibleEvents.map((possibleEvent) => (
                  <PossibleEventCard key={possibleEvent.id} event={possibleEvent} />
                ))}
              </View>
            ) : null}
          </>
        }
      />
      <FeltReportPill eventId={associatedEventId} event={associatedEvent} />
    </View>
  );
}

/** One row of header links: each link is a 44 pt row (`headerLink`). */
const HEADER_LINK_ROW_HEIGHT = 44;

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    // At iOS's largest text sizes the title and the three links no longer
    // fit one line: the links then move under the title instead of running
    // off the screen ("World Sig…", parity review S5, GAP 3). At ordinary
    // sizes, and always on the web, they stay beside it.
    flexWrap: "wrap",
  },
  headerLink: {
    minHeight: HEADER_LINK_ROW_HEIGHT,
    // Short words ("جیهان", "گرنگ" in Sorani) measured 32-40 px wide on the
    // web (first-visitor walk F-3): at least 44, the word in the middle.
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  links: {
    flexDirection: "row",
    // Never wider than the header: React Native does not shrink a box by
    // default, so the links kept their one-line width and were cut at the
    // screen edge instead of wrapping (parity review S5, GAP 3).
    // When the links still wrap beside the title, they take a line of their
    // own under it (`linksStacked`, A2-3).
    flexShrink: 1,
    // Three links share this row (World/Significant/Historical, Catalog
    // dropped 2026-08-21 — see this file's own top-of-file doc comment) —
    // flexWrap is still the "small overflow pattern" the brief allows
    // for a crowded header row, letting the row grow to a second line on
    // narrow devices or longer-translation locales (e.g. Sorani) instead
    // of clipping or squeezing hit targets below the 44dp minimum.
    flexWrap: "wrap",
  },
  linksStacked: {
    // A full line of its own. Not `flexBasis: "100%"`: React Native's
    // layout kept that on the title's line and shrank it again.
    width: "100%",
    flexShrink: 0,
  },
  possibleEvents: {
    // Own block, distinct from `header`'s row layout — one card per line.
  },
});
