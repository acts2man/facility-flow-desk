/**
 * Scheduler (cron) token check for the hand-deployed, verify_jwt-OFF functions.
 *
 * Replaces `opts?.cron_token !== CRON_TOKEN` (a plain `!==` stops at the first differing character, so response time can leak
 * how much of a guess was right).
 *
 * Rules, all pinned by _shared/__tests__/cronToken.test.ts:
 *  - an unset or empty secret authorises NOTHING (the `undefined === undefined` trap);
 *  - the presented value must be a non-empty string (numbers, objects, arrays, null never match);
 *  - the compare looks at every position of the longer string and folds the length difference in, so there is no early exit on a
 *    mismatch and no separate "wrong length" fast path.
 * Never log either value.
 */
export function cronTokenMatches(presented: unknown, secret: string | undefined | null): boolean {
  if (typeof secret !== "string" || secret === "") return false;
  if (typeof presented !== "string" || presented === "") return false;
  const n = Math.max(presented.length, secret.length);
  let diff = presented.length ^ secret.length;
  for (let i = 0; i < n; i++) {
    diff |= (presented.charCodeAt(i) || 0) ^ (secret.charCodeAt(i) || 0);
  }
  return diff === 0;
}
