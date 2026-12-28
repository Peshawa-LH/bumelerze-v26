/**
 * The last read failed, or there is nothing yet and nothing is on its way
 * (React Query pauses a read while the phone is offline: that is neither
 * loading nor an error, and used to look like an empty list). For queries
 * that are switched on.
 */
export function loadFailed(query: {
  isError: boolean;
  isLoading: boolean;
  data: unknown;
}): boolean {
  return query.isError || (query.data === undefined && !query.isLoading);
}
