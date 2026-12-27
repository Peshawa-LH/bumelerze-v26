import { useQuery } from "@tanstack/react-query";

import { isSupabaseConfigured } from "@/lib/supabase";
import { loadProfileAbout, type AboutLoad } from "./about";

export const profileAboutKey = (userId: string) => ["account", "about", userId] as const;

/**
 * The owner's bio, city and name-change allowance for Edit profile. Never
 * written to the on-device cache (it changes with every save). `loading`
 * until the first answer. After a failure (`failed`) the form still opens; it
 * says the two fields could not be loaded and offers `retry` (review PS-6).
 */
export function useProfileAbout(
  userId: string | null,
  load: () => Promise<AboutLoad> = loadProfileAbout,
):
  | AboutLoad
  | { status: "loading" }
  | { status: "failed"; retry: () => Promise<unknown> } {
  const query = useQuery({
    queryKey: profileAboutKey(userId ?? "none"),
    queryFn: load,
    enabled: isSupabaseConfigured() && userId !== null,
    staleTime: 0,
    retry: 1,
    meta: { persist: false },
  });
  if (!isSupabaseConfigured() || userId === null) {
    return { status: "unavailable" };
  }
  // A repeat after a failure is not "loading": the form is open by then, and
  // taking it away would lose what was typed.
  if (query.isLoading && query.errorUpdateCount === 0) {
    return { status: "loading" };
  }
  return query.data ?? { status: "failed", retry: query.refetch };
}
