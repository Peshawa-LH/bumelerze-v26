import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";

import type { AboutLoad } from "../about";
import { useProfileAbout } from "../use-profile-about";

jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  getSupabaseClient: () => null,
}));

const READY: AboutLoad = { status: "ready", about: null };

describe("useProfileAbout", () => {
  it("stays 'failed' while it is tried again, so the open form and what was typed stay (review PS-6)", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retryDelay: 0, gcTime: 0 } },
    });
    let answer: (value: AboutLoad) => void = () => undefined;
    const load = jest
      .fn<Promise<AboutLoad>, []>()
      .mockRejectedValueOnce(new Error("network"))
      .mockRejectedValueOnce(new Error("network"))
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const seen: string[] = [];
    const { result } = await renderHook(
      () => {
        const about = useProfileAbout("u1", load);
        seen.push(about.status);
        return about;
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    await waitFor(() => expect(result.current.status).toBe("failed"));
    seen.length = 0;
    const failed = result.current;
    await act(async () => {
      if (failed.status === "failed") void failed.retry();
      await Promise.resolve();
    });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    await act(async () => answer(READY));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(seen).not.toContain("loading");
  });
});
