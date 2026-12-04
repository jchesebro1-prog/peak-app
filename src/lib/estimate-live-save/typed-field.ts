/** Estimator live save — when a typed quantity or price is committed (pure, client-safe). #382. */

/** A pause this long in typing commits the value, so the live save sees it without the box being left. */
export const TYPING_PAUSE_MS = 700;

/** On a pause: only a changed value that already holds a digit. An emptied or half-typed box waits for Enter or leaving it. */
export function idleCommits(draft: string, shown: string): boolean {
  const v = draft.trim();
  return v !== shown.trim() && /\d/.test(v);
}

/** On Enter or leaving the box: what was typed, unless it is the value already shown or the one the pause just committed. */
export function blurCommits(draft: string | null, shown: string, lastCommitted: string | null): boolean {
  if (draft === null) return false;
  if (lastCommitted !== null && draft.trim() === lastCommitted.trim()) return false;
  return draft.trim() !== shown.trim();
}
