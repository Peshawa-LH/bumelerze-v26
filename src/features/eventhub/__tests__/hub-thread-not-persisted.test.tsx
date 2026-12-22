import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { shouldPersistQuery } from "@/lib/persist-filter";

import { eventHubKeys, useHubThread } from "../queries";

/** App security read C-1: a moderator's copy of a hub thread holds comments
 * still waiting for review, so threads stay in memory and are never written
 * to the device with the rest of the query cache. */
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  getSupabaseClient: () => null,
}));
jest.mock("../service", () => ({
  ...jest.requireActual("../service"),
  loadHubThread: async () => ({ threads: [], pending: ["waiting for review"] }),
}));

it("a loaded hub thread is not chosen for saving on the device", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  await renderHook(
    () => useHubThread("e1", { viewerId: "u1", isAccount: true, focused: false }),
    { wrapper },
  );
  const query = client.getQueryCache().find({ queryKey: eventHubKeys.thread("e1", "u1:a") });
  await waitFor(() => expect(query?.state.status).toBe("success"));
  expect(query?.meta).toEqual({ persist: false });
  expect(shouldPersistQuery(query!)).toBe(false);
});
