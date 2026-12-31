/**
 * The age of a deck press when the page receives it. The plugin stamps
 * each keyChanged, and each dial, LCD and Neo touch event, with atMs, the
 * wall-clock time its reader saw it. A page the WebView suspends (the screen off for about a
 * minute) receives the presses of that time all at once when it resumes:
 * such a press, delivered more than STALE_PRESS_MS after it happened, is
 * stale, and the controller drops it rather than running it late. Two
 * kinds of press are never stale: one the plugin held on purpose until
 * the page listened (held, its own bound of 10 s), and one the plugin ran
 * itself (handledNatively), which the page never runs anyway.
 */
import type { KeyEvent } from "../../plugins/streamDeckPlugin";

/** A press delivered later than this after it happened is stale. */
export const STALE_PRESS_MS = 2_000;

/**
 * How late ev is at nowMs (Unix ms), in ms, when it is stale; null when
 * it is not, or carries no atMs. A press stamped ahead of the page's
 * clock is not stale.
 */
export function staleBy(
    ev: Partial<Pick<KeyEvent, "atMs" | "held" | "handledNatively">>, nowMs: number,
): number | null {
    if (ev.held || ev.handledNatively || typeof ev.atMs !== "number") return null;
    const late = nowMs - ev.atMs;
    return late > STALE_PRESS_MS ? late : null;
}
