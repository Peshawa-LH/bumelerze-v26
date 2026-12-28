import { useEffect } from "react";
import { create } from "zustand";

import { enqueueTier2Report, SENT_PHOTO_URI, useFeltQueueStore } from "./queue";
import { EMPTY_TIER2_ANSWERS, type Tier2Answers } from "./types";

/**
 * In-memory (NOT persisted) draft for the post-tier-1 flow: windows 2/3
 * (damage, comment/photo) and the optional "add more detail" questionnaire
 * all read/write this SAME draft (2026-08-15 flow restructure, owner
 * directive) — each screen is its own route
 * (`app/felt-report/damage.tsx`, `details.tsx`, `step/[step].tsx`), so the
 * in-progress answers need to live somewhere that survives navigating
 * between those screens without surviving an app restart — this is form
 * state, not the durable queued-report state `queue.ts` owns. A restart
 * mid-flow simply loses the in-progress draft; the already-submitted tier-1
 * pick is unaffected (it was queued the moment tier 1 was tapped, window 1).
 */
interface Tier2DraftState {
  feltReportId: string | null;
  eventId: string | null;
  answers: Tier2Answers;
  /** Window 3's optional photo attachment — see `Tier2Report.photoUri`'s
   * own doc for why this lives outside `answers`. */
  photoUri: string | null;
  /** Starts (or resumes) a draft for a given tier-1 report. Re-entering
   * with the SAME `feltReportId` (e.g. the user pressed back mid-flow and
   * came forward again) keeps whatever answers are already collected; a
   * different id starts from what that report already sent (the browser's
   * Back after "Thank you" and a reload), else empty: sending again replaces
   * the answers on the server, so an empty start wiped them (FR-5). */
  initDraft: (feltReportId: string, eventId: string | null) => void;
  setAnswer: <K extends keyof Tier2Answers>(field: K, value: Tier2Answers[K]) => void;
  setPhotoUri: (photoUri: string | null) => void;
  reset: () => void;
}

export const useTier2DraftStore = create<Tier2DraftState>((set, get) => ({
  feltReportId: null,
  eventId: null,
  answers: EMPTY_TIER2_ANSWERS,
  photoUri: null,
  initDraft: (feltReportId, eventId) => {
    if (get().feltReportId === feltReportId) {
      return;
    }
    const sent = useFeltQueueStore
      .getState()
      .items.find((item) => item.tier1.reportId === feltReportId)?.tier2;
    set({
      feltReportId,
      eventId,
      answers: sent?.answers ?? EMPTY_TIER2_ANSWERS,
      photoUri: sent && sent.photoUri !== SENT_PHOTO_URI ? sent.photoUri : null,
    });
  },
  setAnswer: (field, value) =>
    set((state) => ({ answers: { ...state.answers, [field]: value } })),
  setPhotoUri: (photoUri) => set({ photoUri }),
  reset: () =>
    set({
      feltReportId: null,
      eventId: null,
      answers: EMPTY_TIER2_ANSWERS,
      photoUri: null,
    }),
}));

/** The draft of the report a window belongs to, once the reports kept on the
 * device have been read (after a reload that takes a moment). */
export function useTier2Draft(
  feltReportId: string | undefined,
  eventId: string | undefined,
): void {
  const initDraft = useTier2DraftStore((state) => state.initDraft);
  const ready = useFeltQueueStore((state) => state.hasHydrated);
  useEffect(() => {
    if (ready && feltReportId) {
      initDraft(feltReportId, eventId || null);
    }
  }, [ready, feltReportId, eventId, initDraft]);
}

/**
 * "Close" after the damage was chosen: the choice goes with the report, as
 * the level already did (review finding FR-8, D-c). A comment or a photo goes
 * only with "Submit": others can read those. Nothing to do when nothing was
 * chosen, or when details were sent before (they would replace those).
 */
export async function sendChosenDamage(feltReportId: string | undefined): Promise<void> {
  const draft = useTier2DraftStore.getState();
  if (!feltReportId || draft.feltReportId !== feltReportId) {
    return;
  }
  const { buildingDamageLevel, damageTypology } = draft.answers;
  const item = useFeltQueueStore
    .getState()
    .items.find((entry) => entry.tier1.reportId === feltReportId);
  draft.reset();
  if (!item || item.tier2 || buildingDamageLevel === null) {
    return;
  }
  await enqueueTier2Report({
    feltReportId,
    answers: { ...EMPTY_TIER2_ANSWERS, buildingDamageLevel, damageTypology },
  });
}
