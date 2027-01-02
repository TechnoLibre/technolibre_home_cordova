/**
 * What each Stream Deck shows, as the app last wrote it: the image of
 * each key, the LCD strip (Plus) and the info strip (Neo). The writers
 * (the controller's keys, the camera streamer, the now-playing screens,
 * the LCD text) record each image once its write went through, and the
 * key editor's live view reads it back and follows the change events.
 *
 * An image is kept as the data URL of the bytes sent, so a key image is
 * as the deck received it: pre-rotated on the models whose screen is
 * mounted upside down, the reader rotating it back. A key cleared reads
 * null (black); a key never written is absent.
 *
 * The record is in memory only, never stored, and bounded: per deck at
 * most MIRROR_MAX_KEYS keys, one LCD and MIRROR_MAX_INFO_BARS strips, each
 * image at most MIRROR_MAX_BYTES characters of base64, and at most
 * MIRROR_MAX_DECKS decks, the deck written longest ago dropped first. A
 * write out of these bounds is not recorded. forget releases a deck,
 * called when it disconnects.
 *
 * The images include the gallery remote's thumbnails while it owns the
 * deck: the live view reads them only inside the app, the phone unlocked,
 * and the controller writes neutral faces on a locked phone.
 */

export type MirrorImageFormat = "jpeg" | "png";

/** Keys kept per deck: above the largest grid the plugin drives (XL, 32). */
export const MIRROR_MAX_KEYS = 64;
/** Info strips kept per deck (the Neo has one). */
export const MIRROR_MAX_INFO_BARS = 4;
/** Base64 characters of one image kept: above the Plus's 800×100 LCD frame. */
export const MIRROR_MAX_BYTES = 2 * 1024 * 1024;
/** Decks kept at once. */
export const MIRROR_MAX_DECKS = 8;

/** A copy of what a deck shows, as DeckMirror.view gives it. */
export interface DeckMirrorView {
    deckId: string;
    /** Key index → data URL; null for a key cleared; absent for a key never written. */
    keys: ReadonlyMap<number, string | null>;
    /** The LCD strip's data URL, null until written. */
    lcd: string | null;
    /** Info strip index → data URL. */
    infoBars: ReadonlyMap<number, string>;
    /** Grows at each change of this deck. */
    version: number;
}

interface DeckRecord {
    keys: Map<number, string | null>;
    lcd: string | null;
    infoBars: Map<number, string>;
    version: number;
}

function dataUrl(format: MirrorImageFormat, bytes: string): string {
    return `data:image/${format};base64,${bytes}`;
}

function inRange(i: number, max: number): boolean {
    return Number.isInteger(i) && i >= 0 && i < max;
}

function fits(bytes: string): boolean {
    return typeof bytes === "string" && bytes.length > 0 && bytes.length <= MIRROR_MAX_BYTES;
}

export class DeckMirror {
    /** deckId → record, in the order of their last change, the oldest first. */
    private readonly records = new Map<string, DeckRecord>();
    private readonly listeners = new Set<(deckId: string) => void>();
    private version = 0;

    keyWritten(deckId: string, key: number, format: MirrorImageFormat, bytes: string): void {
        if (!inRange(key, MIRROR_MAX_KEYS) || !fits(bytes)) return;
        this.change(deckId, (r) => r.keys.set(key, dataUrl(format, bytes)));
    }

    /** Several keys written at once, as setKeyImagesBatch writes them: one change event. */
    keysWritten(deckId: string, format: MirrorImageFormat, entries: readonly { key: number; bytes: string }[]): void {
        const kept = entries.filter((e) => inRange(e.key, MIRROR_MAX_KEYS) && fits(e.bytes));
        if (kept.length === 0) return;
        this.change(deckId, (r) => {
            for (const e of kept) r.keys.set(e.key, dataUrl(format, e.bytes));
        });
    }

    keyCleared(deckId: string, key: number): void {
        if (!inRange(key, MIRROR_MAX_KEYS)) return;
        this.change(deckId, (r) => r.keys.set(key, null));
    }

    /** Every key of a deck of keyCount keys cleared. */
    allCleared(deckId: string, keyCount: number): void {
        const count = Math.min(Math.max(0, Math.trunc(keyCount)), MIRROR_MAX_KEYS);
        this.change(deckId, (r) => {
            r.keys.clear();
            for (let k = 0; k < count; k++) r.keys.set(k, null);
        });
    }

    /** The LCD's frame, JPEG as setLcdImage takes it. */
    lcdWritten(deckId: string, bytes: string): void {
        if (!fits(bytes)) return;
        this.change(deckId, (r) => { r.lcd = dataUrl("jpeg", bytes); });
    }

    /** An info strip's frame, JPEG as setInfoBar takes it. */
    infoBarWritten(deckId: string, index: number, bytes: string): void {
        if (!inRange(index, MIRROR_MAX_INFO_BARS) || !fits(bytes)) return;
        this.change(deckId, (r) => r.infoBars.set(index, dataUrl("jpeg", bytes)));
    }

    /** Releases everything kept of deckId. */
    forget(deckId: string): void {
        if (!this.records.delete(deckId)) return;
        this.emit(deckId);
    }

    /** A copy of what deckId shows, null for a deck nothing was recorded of. */
    view(deckId: string): DeckMirrorView | null {
        const r = this.records.get(deckId);
        if (!r) return null;
        return { deckId, keys: new Map(r.keys), lcd: r.lcd, infoBars: new Map(r.infoBars), version: r.version };
    }

    /** The decks kept, the one changed longest ago first. */
    decks(): string[] {
        return [...this.records.keys()];
    }

    /** Calls fn with the deckId of each change; the function returned unsubscribes. */
    subscribe(fn: (deckId: string) => void): () => void {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
    }

    private change(deckId: string, apply: (r: DeckRecord) => void): void {
        if (typeof deckId !== "string" || deckId === "") return;
        let r = this.records.get(deckId);
        if (r) {
            this.records.delete(deckId);
        } else {
            r = { keys: new Map(), lcd: null, infoBars: new Map(), version: 0 };
            while (this.records.size >= MIRROR_MAX_DECKS) {
                const oldest = this.records.keys().next().value;
                if (oldest === undefined) break;
                this.records.delete(oldest);
            }
        }
        apply(r);
        r.version = ++this.version;
        this.records.set(deckId, r);
        this.emit(deckId);
    }

    private emit(deckId: string): void {
        for (const fn of [...this.listeners]) {
            try {
                fn(deckId);
            } catch (e) {
                console.warn("[deck-mirror] listener:", e);
            }
        }
    }
}

/**
 * Awaits write and calls record once it went through: not for a write
 * that rejects (rethrown) nor for one the plugin answers dropped.
 */
export async function recordWrite<R extends { dropped?: boolean } | void>(write: Promise<R>, record: () => void): Promise<R> {
    const result = await write;
    if (!(result && typeof result === "object" && result.dropped)) record();
    return result;
}

/** The mirror the app's writers record into and the key editor reads. */
export const deckMirror = new DeckMirror();
