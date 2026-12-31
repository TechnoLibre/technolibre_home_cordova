/**
 * What a Stream Deck key shows: its face, computed from the key's layout
 * entry and the live context (a note page mounted or not, the current
 * page, the player's state, the album's state in the library). A face is
 * plain data; deckTileRenderer draws it, and faceKey tells whether two
 * faces draw alike, so the controller writes a key only when its face
 * changed.
 *
 * Defaults follow the action: each has an icon and a background, and a
 * key's own icon and label win over them. Every label is cut to the
 * key's size by shortLabel. An empty key is blank (black, no text), and
 * so are the note-page keys while no note page is mounted. While the
 * audio or video recording of a note runs, its key is a stop key (⏹️ on
 * red), whatever its own icon and label. Asleep (the screen off, the deck
 * lit for the music only), a key that needs the screen (needsScreen)
 * shows 🌙 on a dark grey with its label, since its press does nothing.
 *
 * Media keys follow the player: the toggle shows what a press does
 * (pause while playing, play otherwise), shuffle and repeat are lit while
 * their mode is on, and repeat shows 🔂 on « one ». An album key shows
 * the album's cover, else 💿 and the album's name; a missing or ambiguous
 * album shows ❓ on grey, which no icon of the key hides, since its press
 * plays nothing; the album of the live queue is framed.
 */
import type { PlayerPhase, PlayerSnapshot } from "../media/mediaPlayerService";
import type { RepeatMode } from "../../plugins/mediaPlayerPlugin";
import { needsScreen, type DeckAlbumState, type RecordingKind } from "./deckActions";
import { type DeckActionId, type DeckAlbumRef, type DeckIconId, type DeckKey, ICON_GLYPHS } from "./deckLayout";

export type Translate = (key: string, params?: Record<string, string | number>) => string;

/** The fields of a player snapshot that a key face reads. */
export interface PlayerFaceState {
    phase: PlayerPhase;
    playing: boolean;
    shuffle: boolean;
    repeat: RepeatMode;
    albumId: string | null;
}

/** A copy of the fields of s that key faces read. */
export function playerFaceState(s: PlayerSnapshot): PlayerFaceState {
    return {
        phase: s.phase,
        playing: s.playing,
        shuffle: s.shuffle,
        repeat: s.repeat,
        albumId: s.album?.albumId ?? null,
    };
}

export interface KeyFace {
    /** The glyph drawn in the top half; empty on a blank face. */
    icon: string;
    /** The text drawn below the icon, already cut by shortLabel. */
    label: string;
    bg: string;
    /** The URL of the album cover to draw instead of the icon, null for none. */
    cover: string | null;
    /** "on" for a shuffle or repeat key whose mode is on, "playing" for the album playing. */
    mark: "none" | "on" | "playing";
    /** The key names an album the library does not hold. */
    missing: boolean;
    /** Drawn black with no text. */
    blank: boolean;
}

export interface FaceContext {
    noteActive: boolean;
    /** The deck's current page, 0-based. */
    page: number;
    pageCount: number;
    /** The name of each page of the layout, undefined for a page without one. */
    pageNames: (string | undefined)[];
    /** Side of the key image, in pixels: it bounds the label's length. */
    keyPx: number;
    t: Translate;
    /** The player's state, null when there is no player. */
    player: PlayerFaceState | null;
    album: (ref: DeckAlbumRef) => DeckAlbumState;
    /** The note recording under way, absent or null when none runs. */
    recording?: RecordingKind | null;
    /** The screen is off and the deck lit for the music only. */
    asleep?: boolean;
}

/** The background of a key that needs the screen, asleep. */
const ASLEEP_BG = "#111827";

const BLANK: Readonly<KeyFace> = {
    icon: "", label: "", bg: "#000000", cover: null, mark: "none", missing: false, blank: true,
};

const NOTE_PAGE_ACTIONS: readonly DeckActionId[] = ["note_add_video", "note_add_audio", "note_add_location"];

/** The icon of each action whose default does not depend on the state. */
const DEFAULT_ICONS: Readonly<Record<Exclude<DeckActionId, "media_toggle">, DeckIconId>> = {
    note_new: "note",
    note_add_video: "video",
    note_add_audio: "audio",
    note_add_location: "place",
    open_gallery: "gallery",
    open_media: "library",
    media_next: "next",
    media_previous: "previous",
    media_volume_down: "volume_down",
    media_volume_up: "volume_up",
    media_shuffle: "shuffle",
    media_repeat: "repeat",
    media_album: "album",
    page_next: "page_next",
    page_previous: "page_previous",
    page_go: "page",
};

/** The background of the stop key of a recording under way. */
const STOP_BG = "#dc2626";

/** The background of a shuffle or repeat key whose mode is off, and of a missing album. */
const OFF_BG = "#374151";
/** The background of a shuffle or repeat key whose mode is on. */
const ON_BG = "#be185d";

/** The deck's own colours: they follow the action, not the app's theme. */
const BACKGROUNDS: Readonly<Record<DeckActionId, string>> = {
    note_new: "#1e3a8a",
    note_add_video: "#7c3aed",
    note_add_audio: "#16a34a",
    note_add_location: "#ea580c",
    open_gallery: "#0e7490",
    open_media: "#9d2463",
    media_toggle: "#be185d",
    media_next: "#be185d",
    media_previous: "#be185d",
    media_volume_down: "#be185d",
    media_volume_up: "#be185d",
    media_shuffle: OFF_BG,
    media_repeat: OFF_BG,
    media_album: "#1f2937",
    page_next: "#475569",
    page_previous: "#475569",
    page_go: "#475569",
};

/** The background of action's key at rest, "#rrggbb": the deck's own
 *  colour for that action. */
export function actionBackground(action: DeckActionId): string {
    return BACKGROUNDS[action];
}

/**
 * The short label of an action's tile, or "" for a page key, whose label
 * depends on its parameters. A state-dependent media key answers its
 * label at rest: play for the toggle, repeat off, and « Album » for an
 * album key, whose face shows the album's name instead. One literal key
 * per action, so the i18n check sees each of them.
 */
export function tileLabel(action: DeckActionId, t: Translate): string {
    switch (action) {
        case "note_new": return t("streamdeck.keys.tile.note_new");
        case "note_add_video": return t("streamdeck.keys.tile.note_add_video");
        case "note_add_audio": return t("streamdeck.keys.tile.note_add_audio");
        case "note_add_location": return t("streamdeck.keys.tile.note_add_location");
        case "open_gallery": return t("streamdeck.keys.tile.open_gallery");
        case "open_media": return t("streamdeck.keys.tile.open_media");
        case "media_toggle": return t("streamdeck.keys.tile.media_play");
        case "media_next": return t("streamdeck.keys.tile.media_next");
        case "media_previous": return t("streamdeck.keys.tile.media_previous");
        case "media_volume_down": return t("streamdeck.keys.tile.media_volume_down");
        case "media_volume_up": return t("streamdeck.keys.tile.media_volume_up");
        case "media_shuffle": return t("streamdeck.keys.tile.media_shuffle");
        case "media_repeat": return t("streamdeck.keys.tile.media_repeat_off");
        case "media_album": return t("streamdeck.keys.tile.album");
        default: return "";
    }
}

/** The label of the repeat key in mode m. */
function repeatLabel(m: PlayerFaceState["repeat"], t: Translate): string {
    switch (m) {
        case "all": return t("streamdeck.keys.tile.media_repeat_all");
        case "one": return t("streamdeck.keys.tile.media_repeat_one");
        default: return t("streamdeck.keys.tile.media_repeat_off");
    }
}

/**
 * text cut to what a key of keyPx pixels holds: at most ⌊keyPx / 8⌋ code
 * points, and when cut, the first max − 1 followed by « … ». Code points
 * rather than UTF-16 units, so an emoji outside the BMP counts as one.
 */
export function shortLabel(text: string, keyPx: number): string {
    const max = Math.max(1, Math.floor(keyPx / 8));
    const points = Array.from(text);
    if (points.length <= max) return text;
    return points.slice(0, max - 1).join("") + "…";
}

/** The glyph an action shows when its key has no icon of its own. */
function defaultIcon(action: DeckActionId, player: PlayerFaceState | null): string {
    // The toggle shows what a press does: pause while playing, else play.
    if (action === "media_toggle") return player?.playing ? "⏸️" : "▶️";
    if (action === "media_repeat" && player?.repeat === "one") return "🔂";
    return ICON_GLYPHS[DEFAULT_ICONS[action]];
}

/** The label an action shows when its key has none of its own. */
function defaultLabel(key: DeckKey, ctx: FaceContext, album: DeckAlbumState | null): string {
    switch (key.action) {
        case "page_next":
        case "page_previous":
            return `${ctx.page + 1}/${ctx.pageCount}`;
        case "page_go":
            return ctx.pageNames[key.page] ?? ctx.t("streamdeck.keys.tile.page_go", { page: key.page + 1 });
        case "media_toggle":
            return ctx.player?.playing ? ctx.t("streamdeck.keys.tile.media_pause") : ctx.t("streamdeck.keys.tile.media_play");
        case "media_repeat":
            return repeatLabel(ctx.player?.repeat ?? "off", ctx.t);
        case "media_album":
            return album?.kind === "found" ? album.name : key.album.name;
        default:
            return tileLabel(key.action, ctx.t);
    }
}

/** Whether the mode a shuffle or repeat key shows is on. */
function modeOn(action: DeckActionId, player: PlayerFaceState | null): boolean {
    if (action === "media_shuffle") return player?.shuffle === true;
    if (action === "media_repeat") return (player?.repeat ?? "off") !== "off";
    return false;
}

/** The face of key in ctx; null is an empty key. */
export function keyFace(key: DeckKey | null, ctx: FaceContext): KeyFace {
    if (key === null) return { ...BLANK };
    if (NOTE_PAGE_ACTIONS.includes(key.action) && !ctx.noteActive) return { ...BLANK };
    const recording = ctx.recording ?? null;
    if (recording !== null && key.action === (recording === "audio" ? "note_add_audio" : "note_add_video")) {
        // A press stops the recording: the key says so, whatever its own icon and label.
        const label = shortLabel(ctx.t("streamdeck.keys.tile.recording_stop"), ctx.keyPx);
        return { icon: "⏹️", label, bg: STOP_BG, cover: null, mark: "none", missing: false, blank: false };
    }
    if (ctx.asleep && needsScreen(key, ctx)) {
        const label = shortLabel(key.label ?? tileLabel(key.action, ctx.t), ctx.keyPx);
        return { icon: "🌙", label, bg: ASLEEP_BG, cover: null, mark: "none", missing: false, blank: false };
    }
    const album = key.action === "media_album" ? ctx.album(key.album) : null;
    const label = shortLabel(key.label ?? defaultLabel(key, ctx, album), ctx.keyPx);
    if (album && (album.kind === "missing" || album.kind === "ambiguous")) {
        return { icon: "❓", label, bg: OFF_BG, cover: null, mark: "none", missing: true, blank: false };
    }
    const icon = key.icon === undefined ? defaultIcon(key.action, ctx.player) : ICON_GLYPHS[key.icon];
    const on = modeOn(key.action, ctx.player);
    let cover: string | null = null;
    let mark: KeyFace["mark"] = on ? "on" : "none";
    if (album?.kind === "found") {
        if (key.icon === undefined) cover = album.coverSrc;
        if (ctx.player?.phase === "live" && ctx.player.albumId === album.albumId) mark = "playing";
    }
    return {
        icon,
        label,
        bg: on ? ON_BG : BACKGROUNDS[key.action],
        cover,
        mark,
        missing: false,
        blank: false,
    };
}

/**
 * A string equal for two faces exactly when they draw alike: every blank
 * face draws the same black key, and "on" draws nothing of its own (its
 * background already tells it), while "playing" draws a border.
 */
export function faceKey(face: KeyFace): string {
    if (face.blank) return "blank";
    return JSON.stringify([face.icon, face.label, face.bg, face.cover, face.mark === "playing"]);
}
