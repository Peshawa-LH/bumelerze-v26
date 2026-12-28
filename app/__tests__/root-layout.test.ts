/**
 * The root layout (`app/_layout.tsx`): how the root stack presents the
 * full-screen flows on iOS, and what it mounts for the native app. Read
 * from the source: the root layout itself needs the whole app (stores,
 * queues, fonts) to render.
 */
import fs from "node:fs";
import path from "node:path";

const source = fs.readFileSync(path.join(__dirname, "../_layout.tsx"), "utf8");

/** The options object literal of `<Stack.Screen name="…" options={…} />`. */
function screenOptions(name: string): string | null {
  const pattern = new RegExp(
    `<Stack\\.Screen\\s+name="${name.replace(/[/[\]]/g, "\\$&")}"\\s+options=\\{(\\{[^}]*\\})\\}`,
  );
  return pattern.exec(source)?.[1] ?? null;
}

it("presents the felt report full screen, never as a sheet a swipe can close mid-report", () => {
  expect(screenOptions("felt-report")).toMatch(/presentation:\s*"fullScreenModal"/);
});

it("keeps the edge swipe off on the swipeable tour", () => {
  expect(screenOptions("tour")).toMatch(/gestureEnabled:\s*false/);
});

it("mounts the notification hooks the native push work fills in", () => {
  expect(source).toMatch(/^installForegroundNotificationHandler\(\);$/m);
  expect(source).toMatch(/useNotificationRouting\(\{/);
});

it("mounts the two-step sign-in check and declares its two screens in the root stack", () => {
  expect(source).toMatch(/^\s*useTwoStepGate\(/m);
  expect(source).toContain('<Stack.Screen name="account/two-step" />');
  expect(source).toContain('<Stack.Screen name="account/two-step-code" />');
});

it("[APP-04] registers the query cache, its device copy and the provider's save settings for the sign-out clean-up", () => {
  expect(source).toMatch(
    /^registerSessionQueryCache\(eventsQueryClient, eventsPersister, \{\n\s+buster: PERSISTED_CACHE_BUSTER,\n\s+shouldDehydrateQuery: shouldPersistQuery,\n\s+saveNow: saveEventsCacheNow,\n\}\);$/m,
  );
  // The clean-up's save must match the provider's, or the restore drops it.
  expect(source).toMatch(/buster: PERSISTED_CACHE_BUSTER,/);
  expect(source).toMatch(
    /dehydrateOptions: \{ shouldDehydrateQuery: shouldPersistQuery \}/,
  );
});

it("[A2-7] mounts the Android Back fallback: nothing beneath the screen -> Home", () => {
  expect(source).toMatch(/^\s+useHardwareBackGoesHome\(\);$/m);
});

it("[FR-6] sends what waits when the connection returns, on the web too, and keeps trying while open", () => {
  expect(source).toMatch(
    /useEffect\(\(\) => onConnectionRegained\(drainOfflineQueues\), \[\]\);/,
  );
  expect(source).toMatch(/useEffect\(\(\) => keepRetrying\(sendWaiting\), \[\]\);/);
});
