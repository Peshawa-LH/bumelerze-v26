import { Stack } from "expo-router";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { HeaderBackButton } from "@/components/HeaderBackButton";
import {
  EventListScreen,
  isRegionSignificant,
  isWorldSignificant,
  useRegionEvents,
  useWorldEvents,
  type Event,
} from "@/features/events";
import { useHiddenEarthquakes, withoutHidden } from "@/features/home-extras";

/**
 * Significant Events (the v1 spec §4.3): region-significant ∪ world-
 * significant, ranked by `sig`, per the event-pipeline design §3.
 *
 * The union here is a client-side id-set merge over the two feeds we
 * already have cached — NOT the full cross-provider dedup/merge algorithm
 * from the event-pipeline design §2 (spatial-temporal matching across
 * providers). That's backend/Postgres work for when a second provider
 * (EMSC) joins; with USGS as the only source when this was written, an event can only
 * ever appear once per feed, so a Map keyed by id is sufficient and exact.
 */
export default function SignificantScreen() {
  const { t } = useTranslation();
  const region = useRegionEvents();
  const world = useWorldEvents();
  // Earthquakes Bumelerze hid for everyone (migration 0085) never count.
  const hidden = useHiddenEarthquakes();

  const events = useMemo(() => {
    const byId = new Map<string, Event>();

    for (const event of withoutHidden(region.events, hidden)) {
      if (isRegionSignificant(event)) {
        byId.set(event.id, event);
      }
    }
    for (const event of withoutHidden(world.events, hidden)) {
      if (isWorldSignificant(event)) {
        byId.set(event.id, event);
      }
    }

    return Array.from(byId.values()).sort((a, b) => b.sig - a.sig);
  }, [region.events, world.events, hidden]);

  const isInitialLoading = region.isInitialLoading || world.isInitialLoading;
  // Only a genuine "nothing to show" state when BOTH feeds have failed with
  // no cache — one feed surviving still gives a useful (partial) list.
  const isHardError = region.isHardError && world.isHardError;
  const isOfflineIsh = (region.isOfflineIsh || world.isOfflineIsh) && !isHardError;
  // Older ("more stale") of the two feeds' last-successful-fetch times —
  // 0 (no data at all) is excluded from the comparison via `|| Infinity`,
  // then converted back to 0 below if neither feed has data yet.
  const rawDataUpdatedAt = Math.min(
    region.dataUpdatedAt || Infinity,
    world.dataUpdatedAt || Infinity,
  );
  const dataUpdatedAt = rawDataUpdatedAt === Infinity ? 0 : rawDataUpdatedAt;
  const isRefreshing = region.isRefreshing || world.isRefreshing;

  function handleRefetch() {
    void region.refetch();
    void world.refetch();
  }

  return (
    <>
      <Stack.Screen
        options={{
          title: t("significant.title"),
          headerShown: true,
          headerLeft: () => <HeaderBackButton />,
        }}
      />
      <EventListScreen
        events={events}
        isInitialLoading={isInitialLoading}
        isOfflineIsh={isOfflineIsh}
        isHardError={isHardError}
        isRefreshing={isRefreshing}
        dataUpdatedAt={dataUpdatedAt}
        reserveSince={region.reserveSince}
        emptyMessage={t("significant.emptyState")}
        onRefetch={handleRefetch}
      />
    </>
  );
}
