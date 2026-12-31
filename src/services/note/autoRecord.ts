import { phoneLocked } from "../phoneLock";

/**
 * The audio entries that start recording as soon as they are shown: the
 * Stream Deck's audio key adds an entry to the open note and asks for
 * its recording here, before the entry's component exists. The component
 * takes the request once, when it mounts, so a later mount of the same
 * entry (the note opened again) records nothing by itself.
 */
const pending = new Set<string>();

/** The audio entry entryId records once its component mounts. */
export function requestAutoRecord(entryId: string): void {
    pending.add(entryId);
}

/** Whether entryId was asked to record; the request is used up. */
export function takeAutoRecord(entryId: string): boolean {
    return pending.delete(entryId);
}

/**
 * Whether a recording the Stream Deck asked for may start now: only while
 * the app's page is visible and the phone unlocked (phoneLocked). A deck
 * press is refused with the page hidden or the phone locked
 * (runDeckAction); this check, read again right before the recorder
 * starts, covers a page hidden or a phone locked between the press and
 * the start. Without a document nothing hides the page.
 */
export function deckRecordingMayStart(): boolean {
    if (phoneLocked()) return false;
    return typeof document === "undefined" || document.visibilityState === "visible";
}
