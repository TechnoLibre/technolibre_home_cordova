/**
 * Whether the phone is locked, as one source reads it: the Stream Deck
 * controller, from its plugin (KeyguardManager.isDeviceLocked, the screen
 * off and a lock not read yet counting as locked). Without a source the phone counts as unlocked,
 * and a recording asked by the deck then checks the page's visibility
 * alone (deckRecordingMayStart).
 */
let source: (() => boolean) | null = null;

/** Sets the reader of the lock; null removes it. */
export function setPhoneLockSource(read: (() => boolean) | null): void {
    source = read;
}

/** The reader of the lock set now, null without one. */
export function phoneLockSource(): (() => boolean) | null {
    return source;
}

/** Whether the phone is locked now; false without a source. */
export function phoneLocked(): boolean {
    return source?.() ?? false;
}
