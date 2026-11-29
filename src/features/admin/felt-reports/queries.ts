import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { isSupabaseConfigured } from "@/lib/supabase";
import { toolCountKeys } from "../tools/queries";
import {
  SupabaseFeltReportsAdminTransport,
  type ExcludeInput,
  type FeltReportFilter,
  type FeltReportsAdminTransport,
} from "./transport";

/** Reports people sent: never written to the on-device cache. */
const NOT_PERSISTED = { persist: false } as const;

export const feltReportsKeys = {
  all: ["admin", "felt-reports"] as const,
  list: (filter: FeltReportFilter, eventId: string | null) =>
    ["admin", "felt-reports", "list", filter, eventId] as const,
  find: (query: string) => ["admin", "felt-reports", "find", query] as const,
};

/** One filter's list, 50 a page, newest first; "Show more" passes the
 * page's `next_before` (keyset paging). */
export function useAdminFeltReports(
  filter: FeltReportFilter,
  eventId: string | null,
  enabled: boolean,
  transport: FeltReportsAdminTransport = SupabaseFeltReportsAdminTransport,
) {
  return useInfiniteQuery({
    queryKey: feltReportsKeys.list(filter, eventId),
    queryFn: ({ pageParam }) =>
      transport.fetchPage({ filter, eventId, before: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextBefore ?? undefined,
    enabled: enabled && isSupabaseConfigured(),
    staleTime: 15_000,
    retry: 0,
    // Offline it fails at once ("No connection. Try again.") instead of
    // waiting, paused, with nothing on screen saying so.
    networkMode: "always",
    meta: NOT_PERSISTED,
  });
}

/** "One earthquake only": the earthquakes that have reports in 30 days. */
export function useFeltFind(
  query: string,
  enabled: boolean,
  transport: FeltReportsAdminTransport = SupabaseFeltReportsAdminTransport,
) {
  return useQuery({
    queryKey: feltReportsKeys.find(query.trim().toLowerCase()),
    queryFn: () => transport.findEvents(query),
    enabled: enabled && isSupabaseConfigured(),
    staleTime: 15_000,
    retry: 0,
    // Offline it fails at once ("No connection. Try again.") instead of
    // waiting, paused, with nothing on screen saying so.
    networkMode: "always",
    meta: NOT_PERSISTED,
  });
}

/** Each change (and each refusal that means someone else acted) reads the
 * list and the launcher's counts again. */
export function useFeltReportActions(
  transport: FeltReportsAdminTransport = SupabaseFeltReportsAdminTransport,
) {
  const queryClient = useQueryClient();
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: feltReportsKeys.all }),
      queryClient.invalidateQueries({ queryKey: toolCountKeys.all }),
    ]);
  const exclude = useMutation({
    mutationFn: (input: ExcludeInput) => transport.exclude(input),
    onSuccess: refresh,
    // Never queued for later: offline it fails at once, so a change the
    // reviewer gave up on is not sent on reconnect.
    networkMode: "always",
  });
  const include = useMutation({
    mutationFn: (reportId: string) => transport.include(reportId),
    onSuccess: refresh,
    networkMode: "always",
  });
  return {
    exclude: (input: ExcludeInput) => exclude.mutateAsync(input),
    include: (reportId: string) => include.mutateAsync(reportId),
    refresh: () => void refresh(),
  };
}
