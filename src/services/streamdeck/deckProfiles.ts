/**
 * The ready profiles of the key editor: Notes, Music and Mixed, one table
 * per grid shape. The Notes profile is key 0 Note, the gallery shortcut
 * right of it (galleryKeyFor), then the three note-page keys; it is the
 * layout of a model with no stored one. Mixed starts with the same keys.
 *
 * Music and Mixed hold album slots. buildProfile fills them once, when the
 * profile is applied, with the albums it is given, in their order; the
 * layout then names those albums and a later rescan does not refill it.
 * Multi-page profiles end every page with page_next, which leads round
 * the pages back to page 0.
 */
import type { DeckInfo, DeckModel } from "../../plugins/streamDeckPlugin";
import type { MediaAlbum } from "../media/mediaLibraryStore";
import { cutMediaName } from "../media/mediaTag";
import { albumRefFits, type DeckActionId, type DeckAlbumRef, type DeckKey, type DeckLayout, type DeckPage } from "./deckLayout";
import { DECK_GRIDS } from "./deckModels";

export const PROFILE_IDS = ["notes", "music", "mixed"] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];

/** What a profile reads of an album, in MediaLibraryStore.listAlbums() order. */
export type AlbumSlotSource = Pick<MediaAlbum, "rootId" | "relPath" | "name">;

/** The note-page keys, shown while a note page is mounted, in their order. */
const NOTE_PAGE_ACTIONS = ["note_add_video", "note_add_audio", "note_add_location"] as const;

/** Key index of the persistent Gallery shortcut on `deck`, or null when
 *  the deck has none: key 1, right of Note on the first row of every
 *  model, the note-page keys after it. A deck of fewer than five keys,
 *  too small for Note, the shortcut and the three note-page keys, keeps
 *  the note keys and has no shortcut. Pressing it routes the mobile to
 *  /applications/gallery so the deck doubles as a remote thumbnail
 *  picker. */
export function galleryKeyFor(
    deck: Pick<DeckInfo, "rows" | "cols" | "keyCount">,
): number | null {
    return deck.keyCount >= 2 + NOTE_PAGE_ACTIONS.length ? 1 : null;
}

/**
 * The Notes page of a rows × cols grid, for any grid, the eight models'
 * and one a plugged deck reports outside the table alike: Note, the
 * gallery shortcut when the grid has one (galleryKeyFor), then the
 * note-page keys. Keys past the grid are left out.
 */
export function notesPages(rows: number, cols: number): DeckPage[] {
    const keyCount = Math.max(0, rows * cols);
    const keys: (DeckKey | null)[] = new Array<DeckKey | null>(keyCount).fill(null);
    const order: DeckActionId[] = galleryKeyFor({ rows, cols, keyCount }) === null
        ? ["note_new", ...NOTE_PAGE_ACTIONS]
        : ["note_new", "open_gallery", ...NOTE_PAGE_ACTIONS];
    order.forEach((action, k) => {
        if (k < keyCount) keys[k] = { action } as DeckKey;
    });
    return [{ keys }];
}

/** An action, "A" for the next album slot, or null for an empty key. */
type Slot = Exclude<DeckActionId, "media_album" | "page_go"> | "A" | null;
type ProfileTable = Readonly<Record<ProfileId, readonly (readonly Slot[])[]>>;

/** Note, the gallery right of it, then the note-page keys. */
const NOTES: readonly Slot[] = ["note_new", "open_gallery", "note_add_video", "note_add_audio", "note_add_location"];
const TRANSPORT: readonly Slot[] = ["media_previous", "media_toggle", "media_next"];

function repeat(slot: Slot, n: number): Slot[] {
    return new Array<Slot>(n).fill(slot);
}

/** One table per grid shape, keyed `<rows>x<cols>`; every page lists every key, row by row. */
const PROFILE_TABLES: Readonly<Record<string, ProfileTable>> = {
    "2x3": {
        notes: [[...NOTES, null]],
        music: [
            [...TRANSPORT, "media_volume_down", "media_volume_up", "page_next"],
            ["A", "A", "A", "media_shuffle", "media_repeat", "page_next"],
        ],
        mixed: [
            [...NOTES, "page_next"],
            [...TRANSPORT, "media_volume_down", "media_volume_up", "page_next"],
        ],
    },
    "2x4": {
        notes: [[...NOTES, null, null, null]],
        music: [
            [...TRANSPORT, "media_volume_up", "media_shuffle", "media_repeat", "media_volume_down", "page_next"],
            [...repeat("A", 7), "page_next"],
        ],
        // The first row holds Note, the gallery, Video and Audio, the
        // second the transport; Location opens the second page.
        mixed: [
            ["note_new", "open_gallery", "note_add_video", "note_add_audio", ...TRANSPORT, "page_next"],
            ["note_add_location", "media_volume_down", "media_volume_up", "media_shuffle", "media_repeat", "A", "A", "page_next"],
        ],
    },
    "3x5": {
        notes: [[...NOTES, ...repeat(null, 10)]],
        music: [[
            ...TRANSPORT, "media_volume_down", "media_volume_up",
            "media_shuffle", "media_repeat", "open_media", "A", "A",
            ...repeat("A", 5),
        ]],
        mixed: [[
            ...NOTES,
            "open_media", ...TRANSPORT, "media_shuffle",
            "media_volume_down", "media_volume_up", "media_repeat", "A", "A",
        ]],
    },
    "4x8": {
        notes: [[...NOTES, ...repeat(null, 27)]],
        music: [[
            ...TRANSPORT, "media_volume_down", "media_volume_up", "media_shuffle", "media_repeat", "open_media",
            ...repeat("A", 24),
        ]],
        mixed: [[
            ...NOTES, null, null, "open_media",
            ...TRANSPORT, "media_volume_down", "media_volume_up", "media_shuffle", "media_repeat", null,
            ...repeat("A", 16),
        ]],
    },
};

/**
 * The reference an album key stores for album: its root, its relative path
 * and its name cut by cutMediaName, as a media tag names it. Null when
 * albumRefFits refuses it (the media tag rules, or the 512-byte bound of
 * the tag text).
 */
export function albumRefOf(album: AlbumSlotSource): DeckAlbumRef | null {
    const ref: DeckAlbumRef = { rootId: album.rootId, relPath: album.relPath, name: cutMediaName(album.name) };
    return albumRefFits(ref) ? ref : null;
}

/**
 * The profile id on model's grid. Album slots take, in order, the albums
 * whose albumRefOf is not null; a slot left without an album is an empty
 * key. Every call builds new objects.
 */
export function buildProfile(id: ProfileId, model: DeckModel, albums: readonly AlbumSlotSource[]): DeckLayout {
    const grid = DECK_GRIDS[model];
    const table = PROFILE_TABLES[`${grid.rows}x${grid.cols}`];
    // Every grid of DECK_GRIDS has a table; a grid without one gets the Notes page.
    if (table === undefined) return { v: 1, model, pages: notesPages(grid.rows, grid.cols) };
    const refs = albums.map(albumRefOf).filter((r): r is DeckAlbumRef => r !== null);
    let next = 0;
    const keyOf = (slot: Slot): DeckKey | null => {
        if (slot === null) return null;
        if (slot !== "A") return { action: slot };
        const ref = refs[next++];
        return ref === undefined ? null : { action: "media_album", album: { ...ref } };
    };
    return { v: 1, model, pages: table[id].map((page) => ({ keys: page.map(keyOf) })) };
}

/** The layout of a model with no stored one: the Notes profile. */
export function defaultLayout(model: DeckModel): DeckLayout {
    return buildProfile("notes", model, []);
}
