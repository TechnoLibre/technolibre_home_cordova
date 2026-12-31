/**
 * The keys of a page the page hands to the plugin (setNativeMediaKeys,
 * every page of the deck's layout). With the screen off and the deck
 * kept lit through the sleep, the plugin runs the media keys and turns
 * the pages itself, since the WebView suspends the page about a minute
 * after the screen goes off, and writes the keys from the faces rendered
 * here ahead: a media key one per state it can show (faceVariants:
 * play/pause playing and paused, shuffle on and off, repeat off, all and
 * one, a single default face for the others), any other key its one
 * face. A go key carries its page; a shuffle or repeat key the state the
 * player shows now (nowState), which the plugin shows while no player is
 * connected to it; an album key the media tag text that starts its album,
 * which the plugin sends as the page's runDeckAction does, absent for an
 * album the library reports missing or ambiguous.
 */
import type { PlayerFaceState } from "./deckKeyFaces";
import type { DeckActionId, DeckKey } from "./deckLayout";

/** The media actions the plugin runs itself; the same set as its NativeMediaRoute. */
export const NATIVE_MEDIA_ACTIONS: ReadonlySet<DeckActionId> = new Set<DeckActionId>([
    "media_toggle", "media_previous", "media_next", "media_volume_up",
    "media_volume_down", "media_shuffle", "media_repeat",
]);

/** The page keys the plugin turns itself; the same set as its NativeMediaRoute. */
export const NATIVE_PAGE_ACTIONS: ReadonlySet<DeckActionId> = new Set<DeckActionId>([
    "page_next", "page_previous", "page_go",
]);

/** One key as the plugin takes it: its face per state (an image, or
 *  what stands for one), a go key's page, a shuffle or repeat key's
 *  state, an album key's media tag. */
export interface NativeKeyEntry<T = string> {
    key: number;
    action: DeckActionId;
    faces: Record<string, T>;
    page?: number;
    now?: string;
    tag?: string;
}

/** The player read by the faces when there is none: stopped. */
const NO_PLAYER: PlayerFaceState = { phase: "empty", playing: false, shuffle: false, repeat: "off", albumId: null };

/**
 * Each state the key of action can show, under the name the plugin gives
 * it (NativeMediaKeys.faceState), with the player that shows it: base
 * with that one field changed. base null is a stopped player.
 */
export function faceVariants(
    action: DeckActionId, base: PlayerFaceState | null,
): { state: string; player: PlayerFaceState }[] {
    const p = base ?? NO_PLAYER;
    switch (action) {
        case "media_toggle":
            return [{ state: "paused", player: { ...p, playing: false } }, { state: "playing", player: { ...p, playing: true } }];
        case "media_shuffle":
            return [{ state: "off", player: { ...p, shuffle: false } }, { state: "on", player: { ...p, shuffle: true } }];
        case "media_repeat":
            return (["off", "all", "one"] as const).map((repeat) => ({ state: repeat, player: { ...p, repeat } }));
        default:
            return [{ state: "default", player: p }];
    }
}

/** The state a shuffle or repeat key shows for base (null is stopped);
 *  undefined for any other key. */
export function nowState(action: DeckActionId, base: PlayerFaceState | null): string | undefined {
    const p = base ?? NO_PLAYER;
    if (action === "media_shuffle") return p.shuffle ? "on" : "off";
    if (action === "media_repeat") return p.repeat;
    return undefined;
}

/**
 * The entries of keys (a page's, by index; null is an empty key, left
 * out), each face drawn by render for the player of its state, an album
 * key's tag given by tagOf (null for none).
 */
export function nativeKeyEntries<T = string>(
    keys: readonly (DeckKey | null)[], base: PlayerFaceState | null,
    render: (key: DeckKey, player: PlayerFaceState) => T,
    tagOf: (key: DeckKey) => string | null = () => null,
): NativeKeyEntry<T>[] {
    const out: NativeKeyEntry<T>[] = [];
    keys.forEach((key, index) => {
        if (!key) return;
        const faces: Record<string, T> = {};
        for (const v of faceVariants(key.action, base)) faces[v.state] = render(key, v.player);
        const entry: NativeKeyEntry<T> = { key: index, action: key.action, faces };
        if (key.action === "page_go") entry.page = key.page;
        const now = nowState(key.action, base);
        if (now !== undefined) entry.now = now;
        if (key.action === "media_album") {
            const tag = tagOf(key);
            if (tag !== null) entry.tag = tag;
        }
        out.push(entry);
    });
    return out;
}
