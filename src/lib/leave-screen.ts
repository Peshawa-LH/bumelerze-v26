import type { Href } from "expo-router";

interface LeavingRouter {
  canGoBack: () => boolean;
  back: () => void;
  replace: (href: Href) => void;
}

/**
 * Leaves a finished page ("Save", "Close", "Done"): back where the person
 * came from, or to `parent` when there is nothing to go back to. After a
 * reload or from a link `back()` alone does nothing at all (review PS-8).
 */
export function leaveScreen(router: LeavingRouter, parent: Href): void {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace(parent);
  }
}
