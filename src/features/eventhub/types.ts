/** Ranks granted by the Bumelerze team (`public.user_roles`, migrations 0036,
 * 0043 and 0066). Highest first. Official and moderator carry staff powers;
 * "authority" (shown as "Government official", 0066) opens the Officials page
 * and nothing else; the rest are credential marks. */
export type HubRoleKind =
  | "official"
  | "moderator"
  | "authority"
  | "seismologist"
  | "professor"
  | "researcher"
  | "engineer"
  | "partner";

export const HUB_ROLE_KINDS: readonly HubRoleKind[] = [
  "official",
  "moderator",
  "authority",
  "seismologist",
  "professor",
  "researcher",
  "engineer",
  "partner",
];

/** Permissions a rank can hold (`public.role_permissions`, migration 0043). */
export const PERMISSIONS = [
  "comments.moderate",
  "comments.delete",
  "badges.grant",
  "hubs.feature",
  "posts.delete",
  "accounts.reset_password",
  // Migration 0052: the activity log. `audit.read` shows content actions
  // (moderators); `audit.read_all` shows everything (official).
  "audit.read",
  "audit.read_all",
  // Migration 0053: bring back what an admin removed (official only).
  "content.restore",
  // Migration 0054: limit an account. `accounts.restrict` (moderator,
  // official) warns or restricts; `accounts.suspend` (official) suspends.
  "accounts.restrict",
  "accounts.suspend",
  // Migration 0055: the People directory. `people.view` (moderator, official)
  // lists and opens accounts; `people.view_email` and `people.view_guests`
  // (official) add emails and the guest installs.
  "people.view",
  "people.view_email",
  "people.view_guests",
  // Migration 0060: the feedback inbox (official and the private admin rank)
  // and the felt photo queue (also moderators).
  "feedback.manage",
  "photos.moderate",
  // Migration 0059: the word filter list and the busy-time switch (official).
  "filter.manage",
  // Migration 0062: earthquake alerts behind the rollout switch. `alerts.test`
  // (official, admin) sees Admin > Alerts and the tester alert settings;
  // `alerts.manage` (the same ranks) changes who receives alerts.
  "alerts.test",
  "alerts.manage",
  // Migration 0066: Admin > Statistics and Admin > Open a hub (official and
  // the private admin rank), and the Officials page (the "authority" rank,
  // Government official, only).
  "stats.read",
  "hubs.open",
  "authority.view",
  // Migration 0084: Admin > Home screen, the message and the chosen
  // earthquakes at the top of Home (the private admin rank only).
  "home.manage",
  // Migration 0085: Admin > Hidden earthquakes, hide an earthquake for
  // everyone and show it again (the private admin rank only).
  "events.hide",
  // Migration 0086: Admin > Felt reports, leave a bad felt report out of the
  // maps and counts and count it again (admin, official, moderator).
  "felt.review",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export interface HubRole {
  role: HubRoleKind;
  /** Organisation name; only partners carry one. */
  orgName: string | null;
}

/** `removed` (migration 0044): an admin took the text down; the thread keeps
 * an empty "Comment removed" placeholder so replies stay readable. */
export type CommentStatus = "visible" | "pending" | "hidden" | "removed";

/** The reasons an ADMIN gives when removing a comment or post (the moderation
 * log keeps them). Readers report with the shared list in
 * `@/features/reporting` instead (migration 0056). */
export type FlagReason = "spam" | "abuse" | "false" | "private" | "other";

export const FLAG_REASONS: readonly FlagReason[] = [
  "spam",
  "abuse",
  "false",
  "private",
  "other",
];

export type ModerationAction = "approve" | "hide";

/** One `event_comments` row, camel-cased. */
export interface HubComment {
  id: string;
  eventId: string;
  parentId: string | null;
  userId: string | null;
  body: string;
  /** Geohash-5 cell (~5 km) of the commenter's own felt report, or null.
   * Only a server before migration 0077 sends it; since then the cell stays
   * on the server and `areaTown` carries the area. */
  areaGeohash: string | null;
  /** The gazetteer town (`GAZETTEER_CITIES` id) nearest the commenter's
   * report cell within 100 km, or null (migration 0077). */
  areaTown?: string | null;
  status: CommentStatus;
  helpfulCount: number;
  replyCount: number;
  /** UTC ms. */
  createdAt: number;
  /** When the Bumelerze team pinned it to the top of the hub (UTC ms), or
   * null (migration 0059; always null before it). One per hub. */
  pinnedAt?: number | null;
}

export interface HubAuthor {
  userId: string;
  displayName: string;
  avatarPath: string | null;
  /** Public @handle (migration 0045), lowercase; null until they pick one or
   * before that migration is applied. */
  username: string | null;
}

/** `event_hub_summary` result: aggregates only, never a person or a place. */
export interface HubSummary {
  reports: number;
  people: number;
  /** Reported shaking level (1..12 cartoon level) to number of reports. */
  levels: Record<number, number>;
  /** UTC ms of the earliest report, or null when there is none. */
  firstReportAt: number | null;
  /** Visible comments only. */
  comments: number;
  /** A featured hub (migration 0038) is always open — e.g. the 2017
   * Halabja–Sarpol-e Zahab earthquake, where people share memories. */
  featured?: boolean;
}

/** Everything one thread read returns, ready for `buildThreads`. */
export interface HubThreadData {
  comments: HubComment[];
  authors: Record<string, HubAuthor>;
  roles: Record<string, HubRole[]>;
  /** Comment ids the signed-in account has marked helpful. */
  helpedIds: string[];
  /** Ids of the people the signed-in account follows (accepted only). */
  followingIds: string[];
  /** Comment ids the signed-in identity reported and has not withdrawn
   * (migration 0052; empty before it is applied). */
  flaggedIds: string[];
}

export interface HubThread {
  root: HubComment;
  /** Oldest first. */
  replies: HubComment[];
}

export type HubErrorCode =
  | "rate_limited"
  /** 30 reports in 24 hours (migration 0052). */
  | "flag_limit"
  /** Too late to undo (migration 0053). */
  | "expired"
  /** Nothing to bring back any more (migration 0053). */
  | "not_restorable"
  /** The account is restricted or suspended (migration 0054). */
  | "restricted"
  /** The identity has not accepted the community guidelines yet (0056). */
  | "guidelines_required"
  | "network"
  | "not_signed_in"
  | "unknown";

export class HubError extends Error {
  readonly code: HubErrorCode;
  constructor(code: HubErrorCode, message?: string) {
    super(message ?? code);
    this.name = "HubError";
    this.code = code;
  }
}
