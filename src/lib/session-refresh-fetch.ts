/**
 * Keeps people signed in when the server refuses to refresh a session for a
 * reason that says nothing about the session itself.
 *
 * supabase-js treats 5xx answers as "try again later" and keeps the session,
 * but it reads every other refusal as "this sign-in is no longer valid" and
 * deletes an expired session. Two refusals do not mean that:
 *
 * - 429: too many refreshes from one internet address within five minutes.
 *   Many phones on one mobile network share an address, so this is likely
 *   right after a felt earthquake, and a guest who loses the session loses
 *   the link to their own reports for good.
 * - 402: the project's monthly limit is used up.
 *
 * For the refresh request only, these two are handed to supabase-js as a 503,
 * which it already retries a few times and then again in the background.
 * Every other request, and every other answer, passes through untouched: a
 * password sign-in still hears that there were too many tries, and a refresh
 * token the server really rejects (400, 401, 403) still ends the session.
 */

type FetchFn = typeof fetch;

const REFRESH_PATH = "/auth/v1/token?grant_type=refresh_token";
const NOT_ABOUT_THE_SESSION: ReadonlySet<number> = new Set([402, 429]);

export function createSessionRefreshFetch(baseFetch: FetchFn): FetchFn {
  return async (input, init) => {
    const response = await baseFetch(input, init);
    if (
      NOT_ABOUT_THE_SESSION.has(response.status) &&
      // supabase-js always passes the address as a string.
      String(input).includes(REFRESH_PATH)
    ) {
      return new Response(
        JSON.stringify({
          message: `Session refresh refused for now (${response.status})`,
        }),
        { status: 503, headers: { "content-type": "application/json" } },
      );
    }
    return response;
  };
}
