import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import type { Event } from "@/features/events";
import { useEventUuid } from "@/features/feltmap/use-event-uuid";
import type { ReportReason } from "@/features/reporting/reasons";
import { isSupabaseConfigured } from "@/lib/supabase";
import { RECENTLY_DELETED_KEY } from "@/features/undo/keys";
import { legacyPermissions, loadHubThread } from "./service";
import { SupabaseEventHubTransport, type EventHubTransport } from "./transport";
import type { HubSummary, HubThreadData, ModerationAction, Permission } from "./types";

/** The hub re-reads this often while its screen is in front. Not a
 * background poll: it stops when the screen loses focus or the app leaves the
 * foreground (React Query's `refetchIntervalInBackground: false`). */
export const HUB_REFETCH_INTERVAL_MS = 30_000;
export const HUB_STALE_TIME_MS = 15_000;

export const eventHubKeys = {
  all: ["eventhub"] as const,
  summary: (eventUuid: string) => ["eventhub", "summary", eventUuid] as const,
  thread: (eventUuid: string, viewer: string) =>
    ["eventhub", "thread", eventUuid, viewer] as const,
  threadsOf: (eventUuid: string) => ["eventhub", "thread", eventUuid] as const,
  roles: (userId: string) => ["eventhub", "roles", userId] as const,
  permissions: (userId: string) => ["eventhub", "permissions", userId] as const,
  /** Every account's permissions: re-read after sign-in, sign-out or a
   * two-step code, which change what `my_permissions()` answers (0076). */
  permissionsAll: ["eventhub", "permissions"] as const,
};

export interface UseEventHubSummaryResult {
  eventUuid: string | null;
  summary: HubSummary | null;
  isLoading: boolean;
  isError: boolean;
  dataUpdatedAt: number;
  refetch: () => Promise<unknown>;
}

/**
 * The felt summary for an event (aggregates only). Resolves the registry uuid
 * the same way the felt map does; idle (null summary) when there is no
 * Supabase project, no registry entry, or the read failed.
 */
export function useEventHubSummary(
  event: Event,
  options: { polling?: boolean; transport?: EventHubTransport } = {},
): UseEventHubSummaryResult {
  const transport = options.transport ?? SupabaseEventHubTransport;
  const eventUuid = useEventUuid(event);
  const query = useQuery({
    queryKey: eventHubKeys.summary(eventUuid ?? ""),
    queryFn: () => transport.fetchSummary(eventUuid as string),
    enabled: isSupabaseConfigured() && eventUuid !== null,
    staleTime: HUB_STALE_TIME_MS,
    refetchInterval: options.polling ? HUB_REFETCH_INTERVAL_MS : false,
    refetchIntervalInBackground: false,
  });
  return {
    eventUuid,
    summary: query.data ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
    dataUpdatedAt: query.dataUpdatedAt,
    refetch: query.refetch,
  };
}

export interface UseHubThreadResult {
  data: HubThreadData | null;
  isLoading: boolean;
  isError: boolean;
  isRefetching: boolean;
  /** Query clock (UTC ms) for relative times; 0 before the first load. */
  dataUpdatedAt: number;
  refetch: () => Promise<unknown>;
}

/**
 * The comment thread of one event. Refetches every 30 s while `focused`;
 * keyed by viewer so a sign-in or sign-out never shows the other identity's
 * own-pending comments or helpful marks.
 */
export function useHubThread(
  eventUuid: string | null,
  options: {
    viewerId: string | null;
    isAccount: boolean;
    focused: boolean;
    transport?: EventHubTransport;
  },
): UseHubThreadResult {
  const transport = options.transport ?? SupabaseEventHubTransport;
  const viewerKey = `${options.viewerId ?? "none"}:${options.isAccount ? "a" : "x"}`;
  const query = useQuery({
    queryKey: eventHubKeys.thread(eventUuid ?? "", viewerKey),
    queryFn: () =>
      loadHubThread(transport, eventUuid as string, {
        isAccount: options.isAccount,
        signedIn: options.viewerId !== null,
      }),
    enabled: isSupabaseConfigured() && eventUuid !== null,
    staleTime: HUB_STALE_TIME_MS,
    refetchInterval: options.focused ? HUB_REFETCH_INTERVAL_MS : false,
    refetchIntervalInBackground: false,
    // Kept in memory only (app security read C-1): a moderator's copy holds
    // comments still waiting for review, and the viewer's own pending ones.
    meta: { persist: false },
  });
  return {
    data: query.data ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
    isRefetching: query.isRefetching,
    dataUpdatedAt: query.dataUpdatedAt,
    refetch: query.refetch,
  };
}

export interface MyPermissions {
  /** What the viewer's ranks allow. Empty while loading or without a rank. */
  permissions: readonly Permission[];
  has: (permission: Permission) => boolean;
  /** True when the server has no `my_permissions()` yet and the answer was
   * derived from the roles; admin tools stay hidden in that case. */
  legacy: boolean;
  /** The first answer has not arrived yet. */
  isLoading: boolean;
  /** No answer, and none on its way (an error, or the phone is offline):
   * nothing is known, which is not the same as "not allowed". */
  isFailed: boolean;
  refetch: () => Promise<unknown>;
}

const NO_PERMISSIONS: readonly Permission[] = [];

/**
 * The signed-in viewer's permissions (`my_permissions()`, migration 0043).
 * One cheap call, cached for ten minutes. Before the migration is applied the
 * function is missing; the hook then falls back to the old role check, so
 * moderators keep approve/hide and nobody gets admin tools by accident.
 * Anonymous or unknown viewers have none.
 */
export function useMyPermissions(
  userId: string | null,
  transport: EventHubTransport = SupabaseEventHubTransport,
): MyPermissions {
  const enabled = isSupabaseConfigured() && userId !== null;
  const query = useQuery({
    queryKey: eventHubKeys.permissions(userId ?? ""),
    queryFn: async (): Promise<{ permissions: Permission[]; legacy: boolean }> => {
      const permissions = await transport.fetchMyPermissions();
      if (permissions !== null) {
        return { permissions, legacy: false };
      }
      const roles = await transport.fetchRoles([userId as string]);
      return { permissions: legacyPermissions(roles[userId as string]), legacy: true };
    },
    enabled,
    staleTime: 10 * 60_000,
  });
  const permissions = query.data?.permissions ?? NO_PERMISSIONS;
  return {
    permissions,
    has: (permission) => permissions.includes(permission),
    legacy: query.data?.legacy ?? false,
    isLoading: query.isLoading,
    isFailed: enabled && query.data === undefined && !query.isLoading,
    refetch: query.refetch,
  };
}

/** Whether the viewer may approve or hide comments (`comments.moderate`). */
export function useIsModerator(
  userId: string | null,
  transport: EventHubTransport = SupabaseEventHubTransport,
): boolean {
  return useMyPermissions(userId, transport).has("comments.moderate");
}

function refresh(queryClient: QueryClient, eventUuid: string): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: eventHubKeys.threadsOf(eventUuid) }),
    queryClient.invalidateQueries({ queryKey: eventHubKeys.summary(eventUuid) }),
    // the "Recently deleted" list on the Profile page
    queryClient.invalidateQueries({ queryKey: RECENTLY_DELETED_KEY }),
    // the admin lists (queue, hidden and removed, activity)
    queryClient.invalidateQueries({ queryKey: ["admin"] }),
  ]);
}

export interface HubActions {
  post: (input: { parentId: string | null; body: string }) => Promise<void>;
  setHelpful: (commentId: string, helpful: boolean) => Promise<void>;
  flag: (commentId: string, reason: ReportReason, note?: string | null) => Promise<void>;
  /** Take back my report (migration 0052). */
  withdrawFlag: (commentId: string) => Promise<void>;
  remove: (commentId: string) => Promise<void>;
  moderate: (commentId: string, action: ModerationAction) => Promise<void>;
  /** Admin soft delete; `reason` is a short code such as "spam". */
  adminRemove: (commentId: string, reason: string) => Promise<void>;
  /** Take my deleted comment back (the Undo of a delete, 24 hours). */
  restore: (commentId: string) => Promise<void>;
  /** Bring back a comment an admin hid or removed (the Undo of Hide/Remove). */
  adminRestore: (commentId: string) => Promise<void>;
}

/** Write actions for one event's hub. Each refreshes the thread (and the
 * summary's comment count) on success; failures reject with a `HubError` for
 * the caller to word. */
export function useHubActions(
  eventUuid: string,
  transport: EventHubTransport = SupabaseEventHubTransport,
): HubActions {
  const queryClient = useQueryClient();

  const post = useMutation({
    mutationFn: (input: { parentId: string | null; body: string }) =>
      transport.postComment({ eventUuid, parentId: input.parentId, body: input.body }),
    onSuccess: () => refresh(queryClient, eventUuid),
  });
  const helpful = useMutation({
    mutationFn: (input: { commentId: string; helpful: boolean }) =>
      transport.setHelpful(input.commentId, input.helpful),
    onSuccess: () => refresh(queryClient, eventUuid),
  });
  const flag = useMutation({
    mutationFn: (input: {
      commentId: string;
      reason: ReportReason;
      note?: string | null | undefined;
    }) => transport.flagComment(input.commentId, input.reason, input.note),
    onSuccess: () => refresh(queryClient, eventUuid),
  });
  const withdrawFlag = useMutation({
    mutationFn: (commentId: string) => transport.withdrawFlag(commentId),
    onSuccess: () => refresh(queryClient, eventUuid),
  });
  const remove = useMutation({
    mutationFn: (commentId: string) => transport.deleteComment(commentId),
    onSuccess: () => refresh(queryClient, eventUuid),
  });
  const moderate = useMutation({
    mutationFn: (input: { commentId: string; action: ModerationAction }) =>
      transport.moderateComment(input.commentId, input.action),
    onSuccess: () => refresh(queryClient, eventUuid),
  });

  const adminRemove = useMutation({
    mutationFn: (input: { commentId: string; reason: string }) =>
      transport.adminDeleteComment(input.commentId, input.reason),
    onSuccess: () => refresh(queryClient, eventUuid),
  });
  const restore = useMutation({
    mutationFn: (commentId: string) => transport.restoreComment(commentId),
    onSuccess: () => refresh(queryClient, eventUuid),
  });
  const adminRestore = useMutation({
    mutationFn: (commentId: string) => transport.adminRestoreComment(commentId),
    onSuccess: () => refresh(queryClient, eventUuid),
  });

  return {
    post: (input) => post.mutateAsync(input),
    setHelpful: (commentId, value) => helpful.mutateAsync({ commentId, helpful: value }),
    flag: (commentId, reason, note) => flag.mutateAsync({ commentId, reason, note }),
    withdrawFlag: (commentId) => withdrawFlag.mutateAsync(commentId),
    remove: (commentId) => remove.mutateAsync(commentId),
    moderate: (commentId, action) => moderate.mutateAsync({ commentId, action }),
    adminRemove: (commentId, reason) => adminRemove.mutateAsync({ commentId, reason }),
    restore: (commentId) => restore.mutateAsync(commentId),
    adminRestore: (commentId) => adminRestore.mutateAsync(commentId),
  };
}
