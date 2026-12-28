/** A row or a function answers within a second or two; 30 s is a connection
 * that will not deliver any more. A photo on a slow line needs longer. */
export const REQUEST_TIME_LIMIT_MS = 30_000;
export const UPLOAD_TIME_LIMIT_MS = 120_000;

const UPLOAD_PATH = "/storage/v1/object/";

/**
 * Stops a request to our server that never answers. A browser has no limit of
 * its own, so a dead connection left the app waiting for ever: "Checking…",
 * and every later report behind the one being sent (review FR-7, PS-7).
 */
export function createTimeLimitedFetch(baseFetch: typeof fetch): typeof fetch {
  return (input, init) => {
    const controller = new AbortController();
    const own = init?.signal;
    if (own?.aborted) {
      controller.abort();
    } else {
      own?.addEventListener("abort", () => controller.abort(), { once: true });
    }
    const upload =
      String(input).includes(UPLOAD_PATH) &&
      init?.method !== undefined &&
      init.method.toUpperCase() !== "GET";
    const timer = setTimeout(
      () => controller.abort(),
      upload ? UPLOAD_TIME_LIMIT_MS : REQUEST_TIME_LIMIT_MS,
    );
    return baseFetch(input, { ...init, signal: controller.signal }).finally(() =>
      clearTimeout(timer),
    );
  };
}
