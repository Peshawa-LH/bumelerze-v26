import { enqueueTier1Report, enqueueTier2Report, useFeltQueueStore } from "../queue";
import { useTier2DraftStore } from "../tier2-draft-store";
import { EMPTY_TIER2_ANSWERS, type FeltLocation } from "../types";

/** The browser's Back after "Thank you", then Submit once more (review
 * finding FR-5): the first answers were wiped, here and on the server. */
jest.mock("expo-crypto", () => {
  let n = 0;
  return { randomUUID: () => `again-${++n}` };
});

const LOCATION: FeltLocation = { quality: "gps", lat: 36.19, lon: 44.01 };
const item = () => useFeltQueueStore.getState().items[0]!;

async function reported(photoUri: string | null = null) {
  const { reportId } = await enqueueTier1Report({
    cartoonLevel: 6,
    location: LOCATION,
    eventId: "a",
  });
  await enqueueTier2Report({
    feltReportId: reportId,
    answers: { ...EMPTY_TIER2_ANSWERS, buildingDamageLevel: 3, comment: "Cracks" },
    photoUri,
  });
  return reportId;
}

beforeEach(() => {
  useFeltQueueStore.setState({ items: [] });
  useTier2DraftStore.getState().reset();
});

it("starts from the answers already sent", async () => {
  const reportId = await reported();
  useTier2DraftStore.getState().initDraft(reportId, "a");
  const draft = useTier2DraftStore.getState();
  expect(draft.answers.buildingDamageLevel).toBe(3);
  expect(draft.answers.comment).toBe("Cracks");
});

it("sends the same comment as the same comment, and a changed one as a new one", async () => {
  const reportId = await reported();
  const first = item().tier2!.detailId;
  const send = (comment: string) =>
    enqueueTier2Report({
      feltReportId: reportId,
      answers: { ...EMPTY_TIER2_ANSWERS, buildingDamageLevel: 4, comment },
    });
  await send("Cracks");
  expect(item().tier2!.detailId).toBe(first);
  expect(item().tier2!.answers.buildingDamageLevel).toBe(4);
  await send("Cracks in two walls");
  expect(item().tier2!.detailId).not.toBe(first);
});

it("does not upload the same photo twice", async () => {
  const reportId = await reported("data:image/jpeg;base64,AA");
  useFeltQueueStore.getState()._patchItem(reportId, { photoState: "uploaded" });
  await enqueueTier2Report({
    feltReportId: reportId,
    answers: EMPTY_TIER2_ANSWERS,
    photoUri: "data:image/jpeg;base64,AA",
  });
  expect(item().photoState).toBe("uploaded");
});
