import type { UseQueryResult } from "@tanstack/react-query";

import { EVENT_LOOKUP_TIMEOUT_MS } from "./config";

/** The lookup of one earthquake for a link: it was found, there is none
 * (`null`), or nobody answered, which is an error and never "not found". */
export class EventLookupTimeout extends Error {}

/** Runs one lookup and gives up after `EVENT_LOOKUP_TIMEOUT_MS`. */
export async function withLookupTimeout<T>(
  lookup: (signal: AbortSignal) => Promise<T>,
  limitMs: number = EVENT_LOOKUP_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new EventLookupTimeout("The lookup took too long"));
      controller.abort();
    }, limitMs);
  });
  try {
    return await Promise.race([lookup(controller.signal), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** One more try after a quick failure, none after a slow one: the reader is
 * waiting, and the page has a Retry button. */
export function retryLookup(failures: number, error: Error): boolean {
  return failures < 1 && !(error instanceof EventLookupTimeout);
}

export interface EventLookupState {
  isLoading: boolean;
  isError: boolean;
  retry: () => void;
}

export function lookupState(query: UseQueryResult, enabled: boolean): EventLookupState {
  // A saved "no such earthquake" is asked again before it is believed: it may
  // be new since, or saved by an older version when the connection failed.
  const isOpen = enabled && (query.data === undefined || query.data === null);
  // Offline, the request waits for the connection instead of failing.
  const isWaitingForConnection = isOpen && query.fetchStatus === "paused";
  const isLoading =
    isOpen && !isWaitingForConnection && (query.isPending || query.isFetching);
  return {
    isLoading,
    isError: !isLoading && (query.isError || isWaitingForConnection),
    retry: () => {
      if (enabled) void query.refetch();
    },
  };
}
