/** What `withTimeLimit` throws. */
export class TimeLimitError extends Error {
  constructor(limitMs: number) {
    super(`No answer within ${limitMs} ms`);
    this.name = "TimeLimitError";
  }
}

/** The result of `work`, or a `TimeLimitError` when it takes longer than
 * `limitMs`. The work itself is not stopped: whoever uses this must be able
 * to do it again safely. */
export function withTimeLimit<T>(work: Promise<T>, limitMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TimeLimitError(limitMs)), limitMs);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
