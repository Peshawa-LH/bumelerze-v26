import type { FeltLocation, Tier2Answers } from "../types";

/**
 * Offline queue (the v1 spec §4.6 states; brief scope item 6: "queue
 * (persist -> retry -> survives restart via mocked AsyncStorage)"). Same
 * fresh-require-per-test discipline as `features/onboarding/__tests__/
 * store.test.ts` — `jest.resetModules()` clears both the module cache AND
 * the AsyncStorage mock's in-memory backing store, so "survives restart" is
 * only provable by capturing the persisted JSON from session 1 and manually
 * re-seeding a FRESH (session 2) AsyncStorage mock with it, exactly like
 * that file's "gates on hasHydrated" test does for the prefs store.
 */

jest.mock("expo-crypto", () => ({
  randomUUID: () => {
    const g = globalThis as { __feltQueueTestUuidCounter?: number };
    g.__feltQueueTestUuidCounter = (g.__feltQueueTestUuidCounter ?? 0) + 1;
    return `test-report-uuid-${g.__feltQueueTestUuidCounter}`;
  },
}));

function loadQueue(): typeof import("../queue") {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- must be required fresh after resetModules, inside each test
  return require("../queue");
}

function loadAsyncStorage() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- see loadQueue
  return require("@react-native-async-storage/async-storage") as typeof import("@react-native-async-storage/async-storage").default;
}

const SAMPLE_LOCATION: FeltLocation = { quality: "gps", lat: 36.19, lon: 44.01 };

/**
 * `useQueueItemState` is a React hook (it calls the zustand store's own
 * hook form) — it cannot be invoked directly from test code outside a
 * render. Tests read queue state the same way any non-component caller
 * would: `store.getState()`, zustand's plain (non-hook) accessor.
 */
function itemState(
  store: ReturnType<typeof loadQueue>["useFeltQueueStore"],
  reportId: string,
) {
  return (
    store.getState().items.find((item) => item.tier1.reportId === reportId)?.state ?? null
  );
}

async function waitFor(predicate: () => boolean, attempts = 100): Promise<void> {
  for (let attempt = 0; attempt < attempts && !predicate(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  if (!predicate()) {
    throw new Error("waitFor: condition never became true");
  }
}

/** Async-predicate variant (used to poll `AsyncStorage.getItem`, itself
 * async) — `waitFor` above deliberately stays synchronous-predicate-only so
 * a plain `() => boolean` callers can't accidentally pass an async function
 * whose truthy Promise would make the loop a no-op. */
async function waitForAsync(
  predicate: () => Promise<boolean>,
  attempts = 100,
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("waitForAsync: condition never became true");
}

beforeEach(() => {
  jest.resetModules();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("enqueueTier1Report + PendingTransport (no backend configured)", () => {
  it("durably queues the report locally BEFORE any transport attempt resolves", async () => {
    const { enqueueTier1Report, useFeltQueueStore } = loadQueue();

    const report = await enqueueTier1Report({
      cartoonLevel: 4,
      location: SAMPLE_LOCATION,
      eventId: "evt-1",
    });

    // The report object itself (and the store entry) exist synchronously
    // once `enqueueTier1Report` resolves — no report is ever lost even if
    // the fire-and-forget transport attempt below never completes.
    const stored = useFeltQueueStore
      .getState()
      .items.find((item) => item.tier1.reportId === report.reportId);
    expect(stored).toBeTruthy();
    expect(stored?.tier1.cartoonLevel).toBe(4);
    expect(stored?.tier1.eventId).toBe("evt-1");
    expect(stored?.tier1.location).toEqual(SAMPLE_LOCATION);
    expect(stored?.tier1.submittedAt).toBeNull();
  });

  it("persists the queued item to AsyncStorage and settles into 'awaiting-backend' (no Supabase project yet)", async () => {
    const queue = loadQueue();

    const report = await queue.enqueueTier1Report({
      cartoonLevel: 7,
      location: SAMPLE_LOCATION,
      eventId: null,
    });

    await waitFor(
      () => itemState(queue.useFeltQueueStore, report.reportId) === "awaiting-backend",
    );

    const AsyncStorage = loadAsyncStorage();
    let raw: string | null = null;
    await waitForAsync(async () => {
      raw = await AsyncStorage.getItem("bumelerze.felt.queue");
      return raw !== null && raw.includes(report.reportId);
    });
    expect(raw).toContain(report.reportId);
    expect(raw).toContain('"cartoonLevel":7');
  });
});

describe("processQueue retry/backoff", () => {
  it("retries a retryable failure and eventually reaches 'submitted' once the transport succeeds", async () => {
    const queue = loadQueue();
    const { enqueueTier1Report, processQueue } = queue;

    let attempt = 0;
    const dateSpy = jest.spyOn(Date, "now");
    let currentTime = 1_700_000_000_000;
    dateSpy.mockImplementation(() => currentTime);

    const flakyTransport = {
      submitTier1: jest.fn(async () => {
        attempt += 1;
        if (attempt === 1) {
          return { outcome: "failed" as const, retryable: true };
        }
        return { outcome: "submitted" as const, serverReportId: "server-1" };
      }),
      submitTier2: jest.fn(async () => ({ outcome: "awaiting-backend" as const })),
    };

    const report = await enqueueTier1Report(
      { cartoonLevel: 5, location: SAMPLE_LOCATION, eventId: "evt-2" },
      flakyTransport,
    );

    // First attempt fails and schedules a backoff retry.
    await waitFor(() => itemState(queue.useFeltQueueStore, report.reportId) === "failed");
    expect(flakyTransport.submitTier1).toHaveBeenCalledTimes(1);

    // Immediately re-processing before the backoff window elapses must NOT
    // re-attempt yet (this is what makes it "backoff", not a hot loop).
    await processQueue(flakyTransport);
    expect(flakyTransport.submitTier1).toHaveBeenCalledTimes(1);

    // Advance past the backoff window and re-trigger (simulates the next
    // app-foreground sync) — now it succeeds.
    currentTime += 10 * 60_000;
    await processQueue(flakyTransport);
    await waitFor(
      () => itemState(queue.useFeltQueueStore, report.reportId) === "submitted",
    );
    expect(flakyTransport.submitTier1).toHaveBeenCalledTimes(2);
  });

  it("never drops the report on a non-retryable failure — it stays visible as 'failed'", async () => {
    const { enqueueTier1Report, useFeltQueueStore } = loadQueue();

    const deadEndTransport = {
      submitTier1: jest.fn(async () => ({
        outcome: "failed" as const,
        retryable: false,
      })),
      submitTier2: jest.fn(async () => ({ outcome: "awaiting-backend" as const })),
    };

    const report = await enqueueTier1Report(
      { cartoonLevel: 2, location: SAMPLE_LOCATION, eventId: null },
      deadEndTransport,
    );

    await waitFor(() => itemState(useFeltQueueStore, report.reportId) === "failed");

    // Still present in the store — "no report is ever lost" (acceptance
    // criterion) means a terminal failure is a visible state, not a delete.
    const stillThere = useFeltQueueStore
      .getState()
      .items.find((item) => item.tier1.reportId === report.reportId);
    expect(stillThere).toBeTruthy();
  });
});

describe("processQueue drain-timing regression: item enqueued WHILE a prior submission is in-flight", () => {
  it("drains a SECOND item enqueued mid-pass without any further explicit processQueue() call", async () => {
    // Reproduces the bug this test guards against: enqueueTier1Report's own
    // fire-and-forget `void processQueue(transport)` call raced against an
    // ALREADY-RUNNING pass (e.g. the cold-start drain in app/_layout.tsx,
    // or — as here — a first report's own still-in-flight network call).
    // Before the fix, the re-entrancy guard silently dropped that second
    // call; the second item was left in "queued" state with nothing left
    // to trigger it short of the next app-foreground transition, which on
    // web (a tab that never loses focus) may never come — this is the
    // "newest report never appeared" symptom from the live-testing brief.
    const { enqueueTier1Report, useFeltQueueStore } = loadQueue();

    let firstCallHeld = false;
    // Definite-assignment idiom (assigned synchronously inside the
    // executor, which itself runs synchronously as part of `new Promise`)
    // rather than `let ... | null = null`, which TypeScript's control-flow
    // narrowing can't see through the executor closure.
    let releaseFirstSubmit!: () => void;
    const firstSubmitGate = new Promise<void>((resolve) => {
      releaseFirstSubmit = resolve;
    });

    const submitTier1 = jest.fn(async (report: { reportId: string }) => {
      if (!firstCallHeld) {
        // Only the very FIRST invocation (report A) is held open — this
        // deliberately doesn't key off a specific report id, since the
        // mock is invoked synchronously as part of enqueueTier1Report's
        // own fire-and-forget call, before the test can capture report A's
        // id from the awaited return value.
        firstCallHeld = true;
        await firstSubmitGate;
      }
      return { outcome: "submitted" as const, serverReportId: report.reportId };
    });
    const racingTransport = {
      submitTier1,
      submitTier2: jest.fn(async () => ({ outcome: "awaiting-backend" as const })),
    };

    const reportA = await enqueueTier1Report(
      { cartoonLevel: 3, location: SAMPLE_LOCATION, eventId: null },
      racingTransport,
    );

    // At this point report A's own processQueue() pass has already reached
    // (and is suspended inside) `transport.submitTier1(reportA)` — see the
    // synchronous-until-first-await analysis in the comment above.
    expect(submitTier1).toHaveBeenCalledTimes(1);
    expect(itemState(useFeltQueueStore, reportA.reportId)).toBe("syncing");

    // Enqueued WHILE the pass above is still in flight — its own
    // processQueue() call must be remembered as a rerun, not dropped.
    const reportB = await enqueueTier1Report(
      { cartoonLevel: 7, location: SAMPLE_LOCATION, eventId: null },
      racingTransport,
    );
    expect(itemState(useFeltQueueStore, reportB.reportId)).toBe("queued");

    // Release report A's held network call — the in-flight pass should now
    // finish A, notice the rerun was requested, and loop again to pick up
    // B, all without the test calling processQueue() itself again.
    releaseFirstSubmit();

    await waitFor(
      () =>
        itemState(useFeltQueueStore, reportA.reportId) === "submitted" &&
        itemState(useFeltQueueStore, reportB.reportId) === "submitted",
    );

    expect(submitTier1).toHaveBeenCalledTimes(2);
  });
});

describe("survives an app restart", () => {
  it("re-hydrates the same queued item from AsyncStorage after a simulated restart", async () => {
    const session1 = loadQueue();
    const report = await session1.enqueueTier1Report({
      cartoonLevel: 9,
      location: { quality: "manual", lat: 35.56, lon: 45.43, placeId: "halabja" },
      eventId: "evt-restart",
    });
    await session1.processQueue();

    const AsyncStorage1 = loadAsyncStorage();
    let persistedRaw: string | null = null;
    await waitForAsync(async () => {
      persistedRaw = await AsyncStorage1.getItem("bumelerze.felt.queue");
      return (
        persistedRaw !== null &&
        persistedRaw.includes(report.reportId) &&
        persistedRaw.includes("awaiting-backend")
      );
    });
    expect(persistedRaw).toBeTruthy();

    // Simulate the app process being killed and relaunched: clear the whole
    // module registry (including the AsyncStorage mock's backing store),
    // then re-seed a FRESH AsyncStorage with exactly what was on "disk".
    jest.resetModules();
    const AsyncStorage2 = loadAsyncStorage();
    await AsyncStorage2.setItem(
      "bumelerze.felt.queue",
      persistedRaw as unknown as string,
    );

    const session2 = loadQueue();
    await waitFor(() => session2.useFeltQueueStore.getState().hasHydrated);

    const restored = session2.useFeltQueueStore
      .getState()
      .items.find((item) => item.tier1.reportId === report.reportId);

    expect(restored).toBeTruthy();
    expect(restored?.tier1.cartoonLevel).toBe(9);
    expect(restored?.tier1.eventId).toBe("evt-restart");
    expect(restored?.tier1.location).toEqual({
      quality: "manual",
      lat: 35.56,
      lon: 45.43,
      placeId: "halabja",
    });
    // The record survived intact even though it was never actually sent
    // anywhere (PendingTransport) — this IS the "no report is ever lost"
    // acceptance criterion under test.
    expect(restored?.state).toBe("awaiting-backend");
  });
});

describe("enqueueTier2Report (D18 §3.2 supersede-in-place)", () => {
  it("attaches tier 2 to the SAME queue item rather than creating a second one", async () => {
    const { enqueueTier1Report, enqueueTier2Report, useFeltQueueStore } = loadQueue();

    const tier1 = await enqueueTier1Report({
      cartoonLevel: 6,
      location: SAMPLE_LOCATION,
      eventId: "evt-3",
    });

    const answers: Tier2Answers = {
      situation: "inside",
      felt: "yes",
      othersFelt: "most",
      motion: "strong",
      reaction: "somewhat_frightened",
      stand: "no",
      shelf: "few_fell",
      picture: "yes",
      furniture: "no",
      buildingDamageLevel: 1,
      damageTypology: "highrise",
      roadDamageLevel: 0,
      comment: "Books fell off the shelf.",
    };

    await enqueueTier2Report({
      feltReportId: tier1.reportId,
      answers,
      photoUri: "file:///tmp/damage.jpg",
    });

    const items = useFeltQueueStore.getState().items;
    expect(items).toHaveLength(1);
    expect(items[0]?.tier1.reportId).toBe(tier1.reportId);
    expect(items[0]?.tier2?.answers).toEqual(answers);
    expect(items[0]?.tier2?.photoUri).toBe("file:///tmp/damage.jpg");
    // 2026-08-16 storage wave: attaching a photo-carrying tier2 seeds
    // photoState as "pending-upload" — nothing has attempted the upload yet
    // (PendingTransport, this test's default, has no `uploadPhoto`).
    expect(items[0]?.photoState).toBe("pending-upload");
  });

  it("leaves photoState null when tier2 attaches with no photo", async () => {
    const { enqueueTier1Report, enqueueTier2Report, useFeltQueueStore } = loadQueue();

    const tier1 = await enqueueTier1Report({
      cartoonLevel: 6,
      location: SAMPLE_LOCATION,
      eventId: "evt-3b",
    });

    await enqueueTier2Report({
      feltReportId: tier1.reportId,
      answers: {
        situation: null,
        felt: null,
        othersFelt: null,
        motion: null,
        reaction: null,
        stand: null,
        shelf: null,
        picture: null,
        furniture: null,
        buildingDamageLevel: null,
        damageTypology: null,
        roadDamageLevel: null,
        comment: null,
      },
      photoUri: null,
    });

    const items = useFeltQueueStore.getState().items;
    expect(items[0]?.photoState).toBeNull();
  });

  it("throws rather than silently dropping an answer set for an unknown report id", async () => {
    const { enqueueTier2Report } = loadQueue();

    await expect(
      enqueueTier2Report({
        feltReportId: "does-not-exist",
        answers: {
          situation: null,
          felt: null,
          othersFelt: null,
          motion: null,
          reaction: null,
          stand: null,
          shelf: null,
          picture: null,
          furniture: null,
          buildingDamageLevel: null,
          damageTypology: null,
          roadDamageLevel: null,
          comment: null,
        },
      }),
    ).rejects.toThrow(/no queued tier-1 report/);
  });
});

const EMPTY_ANSWERS: Tier2Answers = {
  situation: null,
  felt: null,
  othersFelt: null,
  motion: null,
  reaction: null,
  stand: null,
  shelf: null,
  picture: null,
  furniture: null,
  buildingDamageLevel: null,
  damageTypology: null,
  roadDamageLevel: null,
  comment: null,
};

describe("processQueue photo-upload pass (2026-08-16 storage wave)", () => {
  /** A transport whose `submitTier2` always succeeds immediately — isolates
   * these tests to the PHOTO pass, which only ever runs once the
   * surrounding queue item's `state` is "submitted" (see `queue.ts`'s own
   * gating comment on why: `felt_photos.report_id`'s foreign key needs the
   * `felt_reports` row to exist first). */
  function makeTransport(uploadPhoto: jest.Mock | undefined) {
    return {
      submitTier1: jest.fn(async (report: { reportId: string }) => ({
        outcome: "submitted" as const,
        serverReportId: report.reportId,
      })),
      submitTier2: jest.fn(async (report: { detailId: string }) => ({
        outcome: "submitted" as const,
        serverReportId: report.detailId,
      })),
      ...(uploadPhoto ? { uploadPhoto } : {}),
    };
  }

  async function enqueuePhotoReport(
    transport: ReturnType<typeof makeTransport>,
    eventId: string,
  ) {
    const { enqueueTier1Report, enqueueTier2Report } = loadQueue();
    const tier1 = await enqueueTier1Report(
      { cartoonLevel: 6, location: SAMPLE_LOCATION, eventId },
      transport,
    );
    await waitFor(
      () => itemState(loadQueue().useFeltQueueStore, tier1.reportId) === "submitted",
    );
    return enqueueTier2Report(
      {
        feltReportId: tier1.reportId,
        answers: EMPTY_ANSWERS,
        photoUri: "file:///tmp/damage.jpg",
      },
      transport,
    );
  }

  function photoState(
    store: ReturnType<typeof loadQueue>["useFeltQueueStore"],
    reportId: string,
  ) {
    return (
      store.getState().items.find((item) => item.tier1.reportId === reportId)
        ?.photoState ?? null
    );
  }

  it("does NOT attempt a photo upload while the report is still queued/syncing (only once state is 'submitted')", async () => {
    const { useFeltQueueStore } = loadQueue();
    const uploadPhoto = jest.fn(async () => ({ outcome: "uploaded" as const }));

    let releaseTier1!: () => void;
    const tier1Gate = new Promise<void>((resolve) => {
      releaseTier1 = resolve;
    });
    const transport = makeTransport(uploadPhoto);
    transport.submitTier1 = jest.fn(async (report: { reportId: string }) => {
      await tier1Gate;
      return { outcome: "submitted" as const, serverReportId: report.reportId };
    });

    const { enqueueTier1Report, enqueueTier2Report } = loadQueue();
    const tier1 = await enqueueTier1Report(
      { cartoonLevel: 6, location: SAMPLE_LOCATION, eventId: "evt-photo-gate" },
      transport,
    );
    // submitTier1 is held open — the item is "syncing", not "submitted" yet.
    expect(itemState(useFeltQueueStore, tier1.reportId)).toBe("syncing");

    releaseTier1();
    await waitFor(() => itemState(useFeltQueueStore, tier1.reportId) === "submitted");
    expect(uploadPhoto).not.toHaveBeenCalled();

    await enqueueTier2Report(
      {
        feltReportId: tier1.reportId,
        answers: EMPTY_ANSWERS,
        photoUri: "file:///tmp/damage.jpg",
      },
      transport,
    );
    await waitFor(() => photoState(useFeltQueueStore, tier1.reportId) === "uploaded");
    expect(uploadPhoto).toHaveBeenCalledTimes(1);
  });

  it("uploads the photo once the report reaches 'submitted', in the SAME drain that submitted it", async () => {
    const { useFeltQueueStore } = loadQueue();
    const uploadPhoto = jest.fn(async () => ({ outcome: "uploaded" as const }));
    const transport = makeTransport(uploadPhoto);

    const tier2 = await enqueuePhotoReport(transport, "evt-photo-1");

    await waitFor(() => photoState(useFeltQueueStore, tier2.feltReportId) === "uploaded");
    expect(uploadPhoto).toHaveBeenCalledWith(tier2);
  });

  it("marks photoState 'failed' on an upload failure, without affecting the report's own 'submitted' state", async () => {
    const { useFeltQueueStore } = loadQueue();
    const uploadPhoto = jest.fn(async () => ({ outcome: "failed" as const }));
    const transport = makeTransport(uploadPhoto);

    const tier2 = await enqueuePhotoReport(transport, "evt-photo-2");

    await waitFor(() => photoState(useFeltQueueStore, tier2.feltReportId) === "failed");
    expect(itemState(useFeltQueueStore, tier2.feltReportId)).toBe("submitted");
  });

  it("retries a failed photo upload on the next drain (no separate backoff timer) — 'failed' then 'uploaded'", async () => {
    const { processQueue, useFeltQueueStore } = loadQueue();
    let attempt = 0;
    const uploadPhoto = jest.fn(async () => {
      attempt += 1;
      return attempt === 1
        ? { outcome: "failed" as const }
        : { outcome: "uploaded" as const };
    });
    const transport = makeTransport(uploadPhoto);

    const tier2 = await enqueuePhotoReport(transport, "evt-photo-3");
    await waitFor(() => photoState(useFeltQueueStore, tier2.feltReportId) === "failed");
    expect(uploadPhoto).toHaveBeenCalledTimes(1);

    // Simulates the next app-foreground drain — no explicit backoff wait
    // needed, unlike the report-submission retry path.
    await processQueue(transport);
    await waitFor(() => photoState(useFeltQueueStore, tier2.feltReportId) === "uploaded");
    expect(uploadPhoto).toHaveBeenCalledTimes(2);
  });

  it("never calls uploadPhoto (and never crashes) when the transport doesn't implement it", async () => {
    const transport = makeTransport(undefined);

    const tier2 = await enqueuePhotoReport(transport, "evt-photo-4");

    const { useFeltQueueStore } = loadQueue();
    await waitFor(() => itemState(useFeltQueueStore, tier2.feltReportId) === "submitted");
    // photoState stays "pending-upload" forever without a transport that
    // implements uploadPhoto — this is the PendingTransport/test-double
    // case (see FeltTransport.uploadPhoto's own "optional" doc), not a bug.
    expect(photoState(useFeltQueueStore, tier2.feltReportId)).toBe("pending-upload");
  });

  it("never attempts a photo upload when tier2 has no photoUri", async () => {
    const uploadPhoto = jest.fn(async () => ({ outcome: "uploaded" as const }));
    const transport = makeTransport(uploadPhoto);

    const { enqueueTier1Report, enqueueTier2Report, useFeltQueueStore } = loadQueue();
    const tier1 = await enqueueTier1Report(
      { cartoonLevel: 6, location: SAMPLE_LOCATION, eventId: "evt-photo-5" },
      transport,
    );
    await waitFor(() => itemState(useFeltQueueStore, tier1.reportId) === "submitted");
    await enqueueTier2Report(
      { feltReportId: tier1.reportId, answers: EMPTY_ANSWERS, photoUri: null },
      transport,
    );
    await waitFor(() => itemState(useFeltQueueStore, tier1.reportId) === "submitted");

    expect(uploadPhoto).not.toHaveBeenCalled();
    expect(photoState(useFeltQueueStore, tier1.reportId)).toBeNull();
  });
});

describe("reconcileSubmittedReports (reports removed on the server)", () => {
  function submittingTransport(existing: (ids: readonly string[]) => Set<string> | null) {
    return {
      submitTier1: jest.fn(async (report: { reportId: string }) => ({
        outcome: "submitted" as const,
        serverReportId: report.reportId,
      })),
      submitTier2: jest.fn(async () => ({ outcome: "awaiting-backend" as const })),
      existingReportIds: jest.fn(async (ids: readonly string[]) => existing(ids)),
    };
  }

  it("forgets sent reports the server no longer has and keeps the rest", async () => {
    const queue = loadQueue();
    let kept = "";
    const transport = submittingTransport(() => new Set([kept]));
    const a = await queue.enqueueTier1Report(
      { cartoonLevel: 3, location: SAMPLE_LOCATION, eventId: null },
      transport,
    );
    const b = await queue.enqueueTier1Report(
      { cartoonLevel: 4, location: SAMPLE_LOCATION, eventId: null },
      transport,
    );
    await waitFor(
      () =>
        itemState(queue.useFeltQueueStore, a.reportId) === "submitted" &&
        itemState(queue.useFeltQueueStore, b.reportId) === "submitted",
    );
    kept = b.reportId;

    await queue.reconcileSubmittedReports(transport);

    const ids = queue.useFeltQueueStore
      .getState()
      .items.map((item) => item.tier1.reportId);
    expect(ids).toEqual([b.reportId]);
  });

  it("removes nothing when the server can't answer", async () => {
    const queue = loadQueue();
    const transport = submittingTransport(() => null);
    const a = await queue.enqueueTier1Report(
      { cartoonLevel: 3, location: SAMPLE_LOCATION, eventId: null },
      transport,
    );
    await waitFor(() => itemState(queue.useFeltQueueStore, a.reportId) === "submitted");

    await queue.reconcileSubmittedReports(transport);

    expect(queue.useFeltQueueStore.getState().items).toHaveLength(1);
  });

  it("never checks or removes reports still waiting to be sent", async () => {
    const queue = loadQueue();
    const transport = {
      submitTier1: jest.fn(async () => ({ outcome: "awaiting-backend" as const })),
      submitTier2: jest.fn(async () => ({ outcome: "awaiting-backend" as const })),
      existingReportIds: jest.fn(async () => new Set<string>()),
    };
    const a = await queue.enqueueTier1Report(
      { cartoonLevel: 3, location: SAMPLE_LOCATION, eventId: null },
      transport,
    );
    await waitFor(
      () => itemState(queue.useFeltQueueStore, a.reportId) === "awaiting-backend",
    );

    await queue.reconcileSubmittedReports(transport);

    expect(transport.existingReportIds).not.toHaveBeenCalled();
    expect(queue.useFeltQueueStore.getState().items).toHaveLength(1);
  });
});

describe('reconcileSubmittedReports: "Not counted" (migration 0086)', () => {
  function transportWith(
    excluded: () => Promise<Set<string> | null>,
    existing: (ids: readonly string[]) => Set<string> | null = (ids) => new Set(ids),
  ) {
    return {
      submitTier1: jest.fn(async (report: { reportId: string }) => ({
        outcome: "submitted" as const,
        serverReportId: report.reportId,
      })),
      submitTier2: jest.fn(async () => ({ outcome: "awaiting-backend" as const })),
      existingReportIds: jest.fn(async (ids: readonly string[]) => existing(ids)),
      excludedReportIds: jest.fn(async (_ids: readonly string[], _device: string) =>
        excluded(),
      ),
    };
  }

  async function twoSent(
    queue: ReturnType<typeof loadQueue>,
    transport: Parameters<ReturnType<typeof loadQueue>["enqueueTier1Report"]>[1],
  ) {
    const a = await queue.enqueueTier1Report(
      { cartoonLevel: 3, location: SAMPLE_LOCATION, eventId: null },
      transport,
    );
    const b = await queue.enqueueTier1Report(
      { cartoonLevel: 4, location: SAMPLE_LOCATION, eventId: null },
      transport,
    );
    await waitFor(
      () =>
        itemState(queue.useFeltQueueStore, a.reportId) === "submitted" &&
        itemState(queue.useFeltQueueStore, b.reportId) === "submitted",
    );
    return [a.reportId, b.reportId] as const;
  }

  const flag = (queue: ReturnType<typeof loadQueue>, id: string) =>
    queue.useFeltQueueStore.getState().items.find((item) => item.tier1.reportId === id)
      ?.notCounted;

  it("sets the flag from the answer and clears it again when counted again", async () => {
    const queue = loadQueue();
    let answer: Set<string> | null = new Set();
    const transport = transportWith(async () => answer);
    const [a, b] = await twoSent(queue, transport);

    answer = new Set([a]);
    await queue.reconcileSubmittedReports(transport);
    expect(transport.excludedReportIds).toHaveBeenCalledWith(
      expect.arrayContaining([a, b]),
      expect.any(String),
    );
    expect(flag(queue, a)).toBe(true);
    expect(flag(queue, b)).toBeFalsy();
    // Still listed: a not-counted report stays with its sender.
    expect(queue.useFeltQueueStore.getState().items).toHaveLength(2);

    answer = new Set();
    await queue.reconcileSubmittedReports(transport);
    expect(flag(queue, a)).toBe(false);
  });

  it("changes nothing when the check fails, throws, or the server is older", async () => {
    const queue = loadQueue();
    let mode: "set" | "null" | "throw" = "set";
    const transport = transportWith(async () => {
      if (mode === "throw") throw new Error("offline");
      return mode === "null"
        ? null
        : new Set([queue.useFeltQueueStore.getState().items[0]!.tier1.reportId]);
    });
    const [a] = await twoSent(queue, transport);
    await queue.reconcileSubmittedReports(transport);
    expect(flag(queue, a)).toBe(true);

    mode = "null";
    await queue.reconcileSubmittedReports(transport);
    expect(flag(queue, a)).toBe(true);

    mode = "throw";
    await expect(queue.reconcileSubmittedReports(transport)).resolves.toBeUndefined();
    expect(flag(queue, a)).toBe(true);
    expect(queue.useFeltQueueStore.getState().items).toHaveLength(2);
  });

  function sentItem(reportId: string, deviceId: string) {
    return {
      tier1: {
        reportId,
        deviceId,
        eventId: null,
        eventRegistration: null,
        cartoonLevel: 4 as const,
        location: SAMPLE_LOCATION,
        feltAt: 1,
        createdAt: 1,
        submittedAt: 1,
      },
      tier2: null,
      state: "submitted" as const,
      attempts: 1,
      lastAttemptAt: 1,
      nextRetryAt: null,
      photoState: null,
    };
  }

  it("forgets server-deleted reports first: a stalled check never holds that up", async () => {
    const queue = loadQueue();
    queue.useFeltQueueStore.setState({
      items: [sentItem("gone-1", "device-a"), sentItem("kept-1", "device-a")],
    });
    const transport = {
      submitTier1: jest.fn(),
      submitTier2: jest.fn(),
      existingReportIds: jest.fn(async () => new Set(["kept-1"])),
      // Never answers.
      excludedReportIds: jest.fn(() => new Promise<Set<string> | null>(() => undefined)),
    };
    void queue.reconcileSubmittedReports(transport);
    await waitFor(() => transport.excludedReportIds.mock.calls.length > 0);
    expect(queue.useFeltQueueStore.getState().items.map((i) => i.tier1.reportId)).toEqual(
      ["kept-1"],
    );
    // The forgotten report is not asked about.
    expect(transport.excludedReportIds).toHaveBeenCalledWith(["kept-1"], "device-a");
  });

  it("keeps the flags of an answered batch when a later batch fails", async () => {
    const queue = loadQueue();
    queue.useFeltQueueStore.setState({
      items: [sentItem("a-1", "device-a"), sentItem("b-1", "device-b")],
    });
    const transport = {
      submitTier1: jest.fn(),
      submitTier2: jest.fn(),
      existingReportIds: jest.fn(async (ids: readonly string[]) => new Set(ids)),
      excludedReportIds: jest.fn(async (_ids: readonly string[], device: string) => {
        if (device === "device-b") throw new Error("offline");
        return new Set(["a-1"]);
      }),
    };
    await queue.reconcileSubmittedReports(transport);
    expect(transport.excludedReportIds).toHaveBeenCalledTimes(2);
    expect(flag(queue, "a-1")).toBe(true);
    expect(flag(queue, "b-1")).toBeUndefined();
  });

  it("works as before without the method (26.5.2 transports)", async () => {
    const queue = loadQueue();
    const { excludedReportIds: _unused, ...old } = transportWith(async () => new Set());
    const [a] = await twoSent(queue, old);
    await queue.reconcileSubmittedReports(old);
    expect(flag(queue, a)).toBeUndefined();
    expect(queue.useFeltQueueStore.getState().items).toHaveLength(2);
  });

  it("still forgets a report the server no longer has, and a not-counted one can be withdrawn", async () => {
    const queue = loadQueue();
    let existing: string[] = [];
    let excluded = new Set<string>();
    const transport = {
      ...transportWith(
        async () => excluded,
        () => new Set(existing),
      ),
      withdrawReport: jest.fn(async () => "withdrawn" as const),
    };
    const [a, b] = await twoSent(queue, transport);
    existing = [b];
    excluded = new Set([b]);
    await queue.reconcileSubmittedReports(transport);
    const items = queue.useFeltQueueStore.getState().items;
    expect(items.map((item) => item.tier1.reportId)).toEqual([b]);
    expect(flag(queue, b)).toBe(true);
    expect(a).not.toBe(b);

    await expect(queue.withdrawReport(b, transport)).resolves.toBe("withdrawn");
    expect(transport.withdrawReport).toHaveBeenCalledWith(b, expect.any(String));
    expect(queue.isWithdrawn(queue.useFeltQueueStore.getState().items[0]!)).toBe(true);
  });
});

describe("details added before the first part reached the server (review note 3.1)", () => {
  const REGISTRATION = {
    provider: "usgs" as const,
    providerId: "us7000urmia",
    originTime: Date.UTC(2026, 9, 13, 13, 50),
    lat: 37.5,
    lon: 45.1,
    depthKm: 10,
    magnitude: 4.6,
    magType: "mb",
    placeName: "Urmia",
  };

  it("sends the first part (with its event) before the details when the first try failed", async () => {
    const { enqueueTier1Report, enqueueTier2Report, processQueue, useFeltQueueStore } =
      loadQueue();
    const calls: string[] = [];
    let tier1Online = false;
    const transport = {
      submitTier1: jest.fn(
        async (report: { reportId: string; eventRegistration: unknown }) => {
          calls.push(`tier1:${JSON.stringify(report.eventRegistration)}`);
          return tier1Online
            ? { outcome: "submitted" as const, serverReportId: report.reportId }
            : { outcome: "failed" as const, retryable: true };
        },
      ),
      submitTier2: jest.fn(async (report: { detailId: string }) => {
        calls.push("tier2");
        return { outcome: "submitted" as const, serverReportId: report.detailId };
      }),
    };

    const tier1 = await enqueueTier1Report(
      {
        cartoonLevel: 5,
        location: SAMPLE_LOCATION,
        eventId: "us7000urmia",
        eventRegistration: REGISTRATION,
      },
      transport,
    );
    await waitFor(() => itemState(useFeltQueueStore, tier1.reportId) === "failed");

    tier1Online = true;
    await enqueueTier2Report(
      { feltReportId: tier1.reportId, answers: EMPTY_ANSWERS },
      transport,
    );
    await waitFor(() => itemState(useFeltQueueStore, tier1.reportId) === "submitted");
    await processQueue(transport);

    expect(calls).toEqual([
      `tier1:${JSON.stringify(REGISTRATION)}`,
      `tier1:${JSON.stringify(REGISTRATION)}`,
      "tier2",
    ]);
    const item = useFeltQueueStore.getState().items[0];
    expect(item?.tier1.submittedAt).not.toBeNull();
    expect(item?.tier1.eventRegistration).toEqual(REGISTRATION);
  });

  it("does not mark details as sent when they were attached while the first part was in flight", async () => {
    const { enqueueTier1Report, enqueueTier2Report, useFeltQueueStore } = loadQueue();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transport = {
      submitTier1: jest.fn(async (report: { reportId: string }) => {
        await gate;
        return { outcome: "submitted" as const, serverReportId: report.reportId };
      }),
      submitTier2: jest.fn(async (report: { detailId: string }) => ({
        outcome: "submitted" as const,
        serverReportId: report.detailId,
      })),
    };

    const tier1 = await enqueueTier1Report(
      {
        cartoonLevel: 5,
        location: SAMPLE_LOCATION,
        eventId: "us7000urmia",
        eventRegistration: REGISTRATION,
      },
      transport,
    );
    expect(itemState(useFeltQueueStore, tier1.reportId)).toBe("syncing");
    await enqueueTier2Report(
      {
        feltReportId: tier1.reportId,
        answers: { ...EMPTY_ANSWERS, comment: "Shook hard." },
      },
      transport,
    );

    release();
    await waitFor(() => transport.submitTier2.mock.calls.length === 1);
    await waitFor(() => itemState(useFeltQueueStore, tier1.reportId) === "submitted");
    expect(transport.submitTier1).toHaveBeenCalledTimes(1);
  });
});

describe("refusals for good stop the resending (26.5.7)", () => {
  it("details the server refuses for good are not sent again; the report itself stays sent", async () => {
    const {
      enqueueTier1Report,
      enqueueTier2Report,
      processQueue,
      useFeltQueueStore,
      isUnsentReport,
    } = loadQueue();
    const transport = {
      submitTier1: jest.fn(async (report: { reportId: string }) => ({
        outcome: "submitted" as const,
        serverReportId: report.reportId,
      })),
      submitTier2: jest.fn(async () => ({
        outcome: "failed" as const,
        retryable: false,
      })),
      uploadPhoto: jest.fn(async () => ({ outcome: "uploaded" as const })),
    };

    const tier1 = await enqueueTier1Report(
      { cartoonLevel: 5, location: SAMPLE_LOCATION, eventId: null },
      transport,
    );
    await waitFor(() => itemState(useFeltQueueStore, tier1.reportId) === "submitted");
    await enqueueTier2Report(
      {
        feltReportId: tier1.reportId,
        answers: { ...EMPTY_ANSWERS, comment: "Shook hard." },
        photoUri: "file:///kept/photo.jpg",
      },
      transport,
    );
    await waitFor(() => transport.submitTier2.mock.calls.length === 1);
    await waitFor(() => itemState(useFeltQueueStore, tier1.reportId) === "submitted");

    await processQueue(transport);
    await processQueue(transport);

    expect(transport.submitTier2).toHaveBeenCalledTimes(1);
    // The photo belongs to the refused details: never sent either.
    expect(transport.uploadPhoto).not.toHaveBeenCalled();
    const item = useFeltQueueStore.getState().items[0]!;
    expect(item.nextRetryAt).toBeNull();
    expect(item.photoState).toBeNull();
    expect(isUnsentReport(item)).toBe(false);
  });

  it("a first part refused for good is kept and tried again only after the longest wait", async () => {
    const { enqueueTier1Report, processQueue, useFeltQueueStore } = loadQueue();
    let currentTime = 1_700_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => currentTime);
    const transport = {
      submitTier1: jest.fn(async () => ({
        outcome: "failed" as const,
        retryable: false,
      })),
      submitTier2: jest.fn(async () => ({ outcome: "awaiting-backend" as const })),
    };

    const tier1 = await enqueueTier1Report(
      { cartoonLevel: 3, location: SAMPLE_LOCATION, eventId: null },
      transport,
    );
    await waitFor(() => itemState(useFeltQueueStore, tier1.reportId) === "failed");

    // Every app-foreground or new report triggers a pass: none of them may
    // send it again before the wait is over.
    await processQueue(transport);
    await processQueue(transport);
    expect(transport.submitTier1).toHaveBeenCalledTimes(1);
    expect(useFeltQueueStore.getState().items[0]?.nextRetryAt).toBe(
      currentTime + 10 * 60_000,
    );

    currentTime += 10 * 60_000;
    await processQueue(transport);
    expect(transport.submitTier1).toHaveBeenCalledTimes(2);
    expect(useFeltQueueStore.getState().items).toHaveLength(1);
  });

  it("details attached while refused details were in flight are still sent", async () => {
    const { enqueueTier1Report, enqueueTier2Report, useFeltQueueStore } = loadQueue();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let tier2Calls = 0;
    const transport = {
      submitTier1: jest.fn(async (report: { reportId: string }) => ({
        outcome: "submitted" as const,
        serverReportId: report.reportId,
      })),
      submitTier2: jest.fn(async (report: { detailId: string }) => {
        tier2Calls += 1;
        if (tier2Calls === 1) {
          await gate;
          return { outcome: "failed" as const, retryable: false };
        }
        return { outcome: "submitted" as const, serverReportId: report.detailId };
      }),
    };

    const tier1 = await enqueueTier1Report(
      { cartoonLevel: 5, location: SAMPLE_LOCATION, eventId: null },
      transport,
    );
    await waitFor(() => itemState(useFeltQueueStore, tier1.reportId) === "submitted");
    await enqueueTier2Report(
      { feltReportId: tier1.reportId, answers: EMPTY_ANSWERS },
      transport,
    );
    await waitFor(() => tier2Calls === 1);
    await enqueueTier2Report(
      {
        feltReportId: tier1.reportId,
        answers: { ...EMPTY_ANSWERS, felt: "yes" } as Tier2Answers,
      },
      transport,
    );

    release();
    await waitFor(() => transport.submitTier2.mock.calls.length === 2);
    await waitFor(() => itemState(useFeltQueueStore, tier1.reportId) === "submitted");
  });

  it("a report the server already has as withdrawn is marked withdrawn on the phone and not sent again", async () => {
    const {
      enqueueTier1Report,
      enqueueTier2Report,
      processQueue,
      useFeltQueueStore,
      isWithdrawn,
      countUnsentReports,
    } = loadQueue();
    const transport = {
      submitTier1: jest.fn(async (report: { reportId: string }) => ({
        outcome: "submitted" as const,
        serverReportId: report.reportId,
      })),
      submitTier2: jest.fn(async () => ({ outcome: "withdrawn-on-server" as const })),
    };

    const tier1 = await enqueueTier1Report(
      { cartoonLevel: 5, location: SAMPLE_LOCATION, eventId: null },
      transport,
    );
    await waitFor(() => itemState(useFeltQueueStore, tier1.reportId) === "submitted");
    await enqueueTier2Report(
      {
        feltReportId: tier1.reportId,
        answers: { ...EMPTY_ANSWERS, comment: "Shook hard." },
      },
      transport,
    );
    await waitFor(() => Boolean(useFeltQueueStore.getState().items[0]?.withdrawnAt));

    await processQueue(transport);

    const item = useFeltQueueStore.getState().items[0]!;
    expect(transport.submitTier2).toHaveBeenCalledTimes(1);
    expect(isWithdrawn(item)).toBe(true);
    expect(item.withdrawnOnServer).toBe(true);
    expect(countUnsentReports()).toBe(0);
  });

  it("a phone updated with details stuck in the old loop sends them once more, then stops", async () => {
    const { processQueue, useFeltQueueStore } = loadQueue();
    const transport = {
      submitTier1: jest.fn(async () => ({
        outcome: "submitted" as const,
        serverReportId: "x",
      })),
      submitTier2: jest.fn(async () => ({
        outcome: "failed" as const,
        retryable: false,
      })),
    };
    // What 26.5.6 and earlier saved after a refusal for good: "failed" with
    // no retry time, which those versions read as "due now".
    useFeltQueueStore.setState({
      items: [
        {
          tier1: {
            reportId: "stuck-report",
            deviceId: "device-1",
            eventId: null,
            eventRegistration: null,
            cartoonLevel: 5,
            location: SAMPLE_LOCATION,
            feltAt: 1_700_000_000_000,
            createdAt: 1_700_000_000_000,
            submittedAt: 1_700_000_000_500,
          },
          tier2: {
            detailId: "stuck-detail",
            feltReportId: "stuck-report",
            deviceId: "device-1",
            answers: EMPTY_ANSWERS,
            photoUri: null,
            createdAt: 1_700_000_001_000,
          },
          state: "failed",
          attempts: 40,
          lastAttemptAt: 1_700_000_002_000,
          nextRetryAt: null,
          photoState: null,
        },
      ],
    });

    await processQueue(transport);
    await processQueue(transport);

    expect(transport.submitTier1).not.toHaveBeenCalled();
    expect(transport.submitTier2).toHaveBeenCalledTimes(1);
    expect(itemState(useFeltQueueStore, "stuck-report")).toBe("submitted");
  });
});
