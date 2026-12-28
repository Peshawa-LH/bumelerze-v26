import type { HubRoleKind } from "@/features/eventhub/types";

/** The rank the activity log records for the person who acted: a public rank,
 * or the private "admin" rank (migration 0060), which is never shown on a
 * profile or next to a name, only here and on the admin person page. */
export type ActorRank = HubRoleKind | "admin";
export const ACTOR_RANKS: readonly ActorRank[] = [
  "official",
  "admin",
  "moderator",
  "authority",
  "seismologist",
  "professor",
  "researcher",
  "engineer",
  "partner",
];

/** Ranks an admin can give or take away in the app, in the order the Give
 * badge sheet lists them. The official rank is deliberately missing: it stays
 * a database-only operation. "authority" (Government official) since 0066;
 * since 0082 only the official account gives it, with two-step sign-in, a
 * reason and an end date at most 12 months away. */
export const GRANTABLE_RANKS = [
  "authority",
  "moderator",
  "seismologist",
  "professor",
  "researcher",
  "engineer",
  "partner",
] as const satisfies readonly HubRoleKind[];
export type GrantableRank = (typeof GRANTABLE_RANKS)[number];

export interface QueueComment {
  id: string;
  eventId: string;
  /** Event hub route id (`bml…`), or null. */
  hubId: string | null;
  authorId: string | null;
  authorName: string | null;
  body: string;
  status: "pending" | "visible";
  flagCount: number;
  /** The reason and note of the latest open report (migration 0056), if any. */
  lastReason: string | null;
  lastNote: string | null;
  /** UTC ms. */
  createdAt: number;
}

export interface RoleHolder {
  userId: string;
  username: string | null;
  displayName: string | null;
  role: HubRoleKind;
  orgName: string | null;
  /** UTC ms. */
  grantedAt: number;
  grantedByName: string | null;
  note: string | null;
  /** UTC ms when the rank ends (Government official only, migration 0082). */
  expiresAt: number | null;
}

export interface ReportedProfile {
  userId: string;
  username: string | null;
  displayName: string | null;
  reportCount: number;
  lastReason: string | null;
  /** The note that came with the latest report (migration 0056). */
  lastNote: string | null;
}

/** A visible profile post with open reports (`post_queue()`, migration 0050). */
export interface ReportedPost {
  postId: string;
  authorId: string;
  username: string | null;
  displayName: string | null;
  body: string;
  reportCount: number;
  lastReason: string | null;
  lastNote: string | null;
  /** "pending": held by the word filter or busy-time review and waiting for
   * approval (migration 0059); "visible": a published post with reports. */
  status: "visible" | "pending";
}

/** Every action the activity log (`moderation_log`, migrations 0043-0052) can
 * hold. `content` actions are the ones a moderator may read; the rest are for
 * `audit.read_all` (the official rank). */
export const ACTIVITY_ACTIONS = [
  { action: "comment_approve", content: true },
  { action: "comment_hide", content: true },
  { action: "comment_remove", content: true },
  { action: "comment_restore", content: true },
  { action: "post_remove", content: true },
  { action: "post_restore", content: true },
  { action: "post_reports_dismiss", content: true },
  { action: "profile_reports_resolve", content: true },
  { action: "report_reopen", content: true },
  { action: "role_grant", content: false },
  { action: "role_revoke", content: false },
  { action: "role_restore", content: false },
  { action: "password_reset", content: false },
  // Migration 0055: a moderator may reset a copied name or photo, so these
  // rows are readable with `audit.read` too.
  { action: "profile_reset", content: true },
  { action: "profile_restore", content: true },
  // Migration 0054: a moderator may restrict, so these rows are readable with
  // `audit.read` too.
  { action: "restrict", content: true },
  { action: "suspend", content: true },
  { action: "lift", content: true },
  { action: "person_view", content: false },
  { action: "email_reveal", content: false },
  { action: "purge", content: false },
  // Migration 0060: feedback triage is for audit.read_all; felt photo
  // decisions are content (the report_ prefix), so moderators read them.
  { action: "feedback_status", content: false },
  { action: "report_photo_approve", content: true },
  { action: "report_photo_reject", content: true },
  // Migration 0059: approving a held post and pinning are content actions;
  // the word filter list and the busy-time switch are the official's.
  { action: "post_approve", content: true },
  { action: "comment_pin", content: true },
  { action: "comment_unpin", content: true },
  { action: "filter_term_add", content: false },
  { action: "filter_term_update", content: false },
  { action: "surge_set", content: false },
  // Migration 0062: the alert rollout and its testers (official, admin).
  { action: "alerts_mode", content: false },
  { action: "alert_tester_add", content: false },
  { action: "alert_tester_remove", content: false },
  // Migration 0063: comments under profile posts.
  { action: "post_comment_approve", content: true },
  { action: "post_comment_hide", content: true },
  { action: "post_comment_remove", content: true },
  { action: "post_comment_restore", content: true },
  // Migration 0066: opening a hub and its pinned note (official, admin), and
  // every look a Government official takes at the Officials page.
  { action: "hub_open", content: false },
  { action: "hub_close", content: false },
  { action: "hub_note", content: false },
  { action: "authority_view", content: false },
  { action: "authority_people_view", content: false },
  // Migration 0084: Admin > Home screen (admin).
  { action: "home_notice_post", content: false },
  { action: "home_notice_remove", content: false },
  { action: "home_pin", content: false },
  { action: "home_unpin", content: false },
  // Migration 0085: Admin > Hidden earthquakes (admin).
  { action: "event_hide", content: false },
  { action: "event_unhide", content: false },
  // Migration 0086: Admin > Felt reports (admin, official, moderator).
  { action: "felt_report_exclude", content: true },
  { action: "felt_report_include", content: true },
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number]["action"];

/** The actions the filter chips offer today: those the app's own tools write. */
export const ACTIVITY_FILTER_ACTIONS: readonly ActivityAction[] = [
  "comment_approve",
  "comment_hide",
  "comment_remove",
  "post_remove",
  "post_reports_dismiss",
  "profile_reports_resolve",
  "role_grant",
  "role_revoke",
  "restrict",
  "suspend",
  "lift",
  "password_reset",
  "profile_reset",
  "purge",
  "feedback_status",
  "report_photo_approve",
  "report_photo_reject",
  "post_comment_hide",
  "post_comment_remove",
  "hub_open",
  "hub_note",
  "authority_view",
  "authority_people_view",
  "home_notice_post",
  "home_pin",
  "event_hide",
  "felt_report_exclude",
];

/** One row of `admin_activity()` (migration 0052). */
export interface ActivityEntry {
  id: string;
  /** Raw server timestamp: the cursor for the next page (milliseconds would
   * drop rows that share the same millisecond). */
  cursor: string;
  /** UTC ms. */
  createdAt: number;
  /** One of `ACTIVITY_ACTIONS`, or an action a newer server adds. */
  action: string;
  /** Null for the system (the nightly clean-up). */
  actorId: string | null;
  actorName: string | null;
  actorUsername: string | null;
  actorRank: ActorRank | null;
  targetType: string | null;
  targetId: string | null;
  targetUserId: string | null;
  targetName: string | null;
  targetUsername: string | null;
  /** A short, non-private hint: the hub id of a comment, the rank of a grant. */
  targetSummary: string | null;
  reason: string | null;
  note: string | null;
  /** The log row that undid this one, if any (set from the next batch on). */
  revertedBy: string | null;
}

/** The actions the Activity screen can undo (migration 0053), and the
 * permission each needs. The server decides in the end (window, state); this
 * only decides whether to offer the button. */
export const UNDOABLE_ACTIONS = {
  comment_hide: "comments.moderate",
  comment_remove: "content.restore",
  post_remove: "content.restore",
  profile_reports_resolve: "comments.moderate",
  post_reports_dismiss: "comments.moderate",
  role_revoke: "badges.grant",
  // Migration 0054: the Undo of a restriction lifts it.
  restrict: "accounts.restrict",
  suspend: "accounts.suspend",
  // Migration 0055: the Undo of a name / photo reset.
  profile_reset: "accounts.restrict",
  // Migration 0063: comments under posts, as hub comments.
  post_comment_hide: "comments.moderate",
  post_comment_remove: "content.restore",
} as const;
export type UndoableAction = keyof typeof UNDOABLE_ACTIONS;

/** One row of `admin_hidden_removed()` (migration 0053): a comment a moderator
 * hid, or a comment or post an admin removed, in the last 30 days. */
export interface HiddenRemovedItem {
  /** A hub comment, a post, or a comment under a post (migration 0063). */
  kind: "comment" | "post" | "post_comment";
  id: string;
  status: "hidden" | "removed";
  /** When it was hidden or removed, UTC ms. */
  actedAt: number;
  /** Raw server timestamp: the cursor for the next page. */
  cursor: string;
  actorName: string | null;
  reason: string | null;
  authorId: string | null;
  authorName: string | null;
  authorUsername: string | null;
  /** Event hub route id (`bml...`) of a comment, or null. */
  hubId: string | null;
  place: string | null;
  /** The live text of a hidden comment, or the evidence copy of a removed
   * item (official only). Null when the viewer may not read it. */
  body: string | null;
  /** The server's answer for this viewer: Restore will work. */
  canRestore: boolean;
}

export interface ActivityFilters {
  action: string | null;
  /** The person the action was done to. */
  targetUserId: string | null;
}

export const ACTIVITY_PAGE_SIZE = 50;
export const HIDDEN_PAGE_SIZE = 50;
