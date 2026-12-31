/**
 * The media keys the page hands to the plugin (setNativeMediaKeys). With
 * the screen off and the deck kept lit through the sleep, the plugin runs
 * the media keys itself, since the WebView suspends the page about a
 * minute after the screen goes off, and repaints them from the player's
 * state with the faces rendered here ahead, one per state a key can show
 * (faceVariants): play/pause playing and paused, shuffle on and off,
 * repeat off, all and one, a single default face for the others. The
 * album key stays with the page, which alone resolves its album.
 */
import type { PlayerFaceState } from "./deckKeyFaces";
import type { DeckActionId, DeckKey } from "./deckLayout";

/** The media actions the plugin runs itself; the same set as its NativeMediaRoute. */
export const NATIVE_MEDIA_ACTIONS: ReadonlySet<DeckActionId> = new Set<DeckActionId>([
    "media_toggle", "media_previous", "media_next", "media_volume_up",
    "media_volume_down", "media_shuffle", "media_repeat",
]);

/** One media key as the plugin takes it: its face image per state. */
export interface NativeKeyEntry {
    key: number;
    action: DeckActionId;
    faces: Record<string, string>;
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

/**
 * The entries of the media keys among keys (a page's, by index; null is
 * an empty key), each face drawn by render for the player of its state.
 */
export function nativeKeyEntries(
    keys: readonly (DeckKey | null)[], base: PlayerFaceState | null,
    render: (key: DeckKey, player: PlayerFaceState) => string,
): NativeKeyEntry[] {
    const out: NativeKeyEntry[] = [];
    keys.forEach((key, index) => {
        if (!key || !NATIVE_MEDIA_ACTIONS.has(key.action)) return;
        const faces: Record<string, string> = {};
        for (const v of faceVariants(key.action, base)) faces[v.state] = render(key, v.player);
        out.push({ key: index, action: key.action, faces });
    });
    return out;
}
