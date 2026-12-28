/** What is typed on the feedback page and not sent yet. */
export interface FeedbackDraft {
  message: string;
  contact: string;
  badgeRequest: boolean;
  photos: { id: string; uri: string }[];
}

/**
 * Kept in memory only: a step back does not lose the text (review PS-15),
 * and nothing is left on the device once the app is closed. Cleared when the
 * message is sent and at sign-out.
 */
let draft: FeedbackDraft | null = null;

export function readFeedbackDraft(): FeedbackDraft | null {
  return draft;
}

export function keepFeedbackDraft(next: FeedbackDraft | null): void {
  draft = next;
}
