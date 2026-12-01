/** The words for a 429 answer, and a note of when one last came, so a block that failed says why instead of "Something went wrong". */
export const TOO_MANY_REQUESTS = 'Too many requests. Wait a moment and try again.';

const RECENT_MS = 20_000;
let lastAt = 0;

export const markRateLimited = (): void => { lastAt = Date.now(); };
export const recentlyRateLimited = (): boolean => Date.now() - lastAt < RECENT_MS;
/** For tests. */
export const clearRateLimited = (): void => { lastAt = 0; };
