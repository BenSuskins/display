/** Bound the entire response, including reading its body. A stalled feed must
 * not prevent the other sections of the next Frame from being rendered. */
export const fetchWithDeadline = (
  fetch: typeof globalThis.fetch,
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 5_000,
): Promise<Response> => {
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = init.signal === undefined || init.signal === null
    ? deadline
    : AbortSignal.any([init.signal, deadline]);
  return fetch(input, { ...init, signal });
};
