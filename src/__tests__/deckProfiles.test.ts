import { describe, expect, it } from "vitest";
import type { DeckModel } from "../plugins/streamDeckPlugin";
import { cutMediaName } from "../services/media/mediaTag";
import { galleryKeyFor as controllerGalleryKeyFor } from "../services/streamDeckController";
import { albumRefFits, type DeckKey, type DeckLayout, pageTargets, validateLayout } from "../services/streamdeck/deckLayout";
import { DECK_GRIDS, DECK_MODELS, keyCountOf } from "../services/streamdeck/deckModels";
import {
    albumRefOf,
    type AlbumSlotSource,
    buildProfile,
    defaultLayout,
    galleryKeyFor,
    notesPages,
    PROFILE_IDS,
    type ProfileId,
} from "../services/streamdeck/deckProfiles";

const ROOT_ID = "saf-0123456789abcdef";

/** Invented albums A1…An under one root, in library order. */
function albums(n: number): AlbumSlotSource[] {
    return Array.from({ length: n }, (_, i) => ({ rootId: ROOT_ID, relPath: `Musique/A${i + 1}`, name: `A${i + 1}` }));
}

/** A key written as its action, or `A<n>` for an album key on relPath Musique/A<n>, or null. */
type Slot = string | null;

function slotOf(key: DeckKey | null): Slot {
    if (key === null) return null;
    if (key.action === "media_album") return key.album.relPath.replace(/^Musique\//, "");
    return key.action;
}

function slots(layout: DeckLayout): Slot[][] {
    return layout.pages.map((p) => p.keys.map(slotOf));
}

/** n nulls. */
function empty(n: number): null[] {
    return new Array<null>(n).fill(null);
}

/** A1…An starting at from. */
function albumSlots(from: number, to: number): string[] {
    return Array.from({ length: to - from + 1 }, (_, i) => `A${from + i}`);
}

/** Note, the gallery right of it, then the three note-page keys. */
const NOTES_HEAD = ["note_new", "open_gallery", "note_add_video", "note_add_audio", "note_add_location"];
const TRANSPORT = ["media_previous", "media_toggle", "media_next"];

/** The tables of the plan, one per grid and profile, with 30 albums in the library. */
const EXPECTED: Record<string, Record<ProfileId, Slot[][]>> = {
    "2x3": {
        notes: [[...NOTES_HEAD, null]],
        music: [
            [...TRANSPORT, "media_volume_down", "media_volume_up", "page_next"],
            ["A1", "A2", "A3", "media_shuffle", "media_repeat", "page_next"],
        ],
        mixed: [
            [...NOTES_HEAD, "page_next"],
            [...TRANSPORT, "media_volume_down", "media_volume_up", "page_next"],
            ["media_shuffle", "media_repeat", "A1", "A2", "A3", "page_next"],
        ],
    },
    "2x4": {
        notes: [[...NOTES_HEAD, null, null, null]],
        music: [
            [...TRANSPORT, "media_volume_up", "media_shuffle", "media_repeat", "media_volume_down", "page_next"],
            [...albumSlots(1, 7), "page_next"],
        ],
        mixed: [
            [...NOTES_HEAD, null, null, "page_next"],
            [...TRANSPORT, "media_volume_down", "media_volume_up", "A1", "A2", "page_next"],
            ["media_shuffle", "media_repeat", ...albumSlots(3, 7), "page_next"],
        ],
    },
    "3x5": {
        notes: [[...NOTES_HEAD, ...empty(10)]],
        music: [[
            ...TRANSPORT, "media_volume_down", "media_volume_up",
            "media_shuffle", "media_repeat", "open_media", "A1", "A2",
            ...albumSlots(3, 7),
        ]],
        mixed: [[
            ...NOTES_HEAD,
            ...TRANSPORT, "media_volume_down", "media_volume_up",
            "media_shuffle", "media_repeat", "A1", "A2", "A3",
        ]],
    },
    "4x8": {
        notes: [[...NOTES_HEAD, ...empty(27)]],
        music: [[
            ...TRANSPORT, "media_volume_down", "media_volume_up", "media_shuffle", "media_repeat", "open_media",
            ...albumSlots(1, 24),
        ]],
        mixed: [[
            ...NOTES_HEAD, null, null, null,
            ...TRANSPORT, "media_volume_down", "media_volume_up", "A1", "A2", "open_media",
            "media_shuffle", "media_repeat", ...albumSlots(3, 8),
            ...albumSlots(9, 16),
        ]],
    },
};

function gridOf(model: DeckModel): string {
    return `${DECK_GRIDS[model].rows}x${DECK_GRIDS[model].cols}`;
}

/** A 280-unit path under the 300-unit bound whose tag text goes over 512 bytes, as in deckLayout.test.ts. */
const LONG_ACCENTED: AlbumSlotSource = { rootId: ROOT_ID, relPath: "Enfants/" + "é".repeat(272), name: "C".repeat(120) };

describe("deckProfiles", () => {
    it("the Notes profile puts the gallery right of Note on every model", () => {
        for (const model of DECK_MODELS) {
            const grid = DECK_GRIDS[model];
            const count = keyCountOf(model);
            const layout = buildProfile("notes", model, albums(30));
            expect(layout.v).toBe(1);
            expect(layout.model).toBe(model);
            expect(layout.pages).toHaveLength(1);
            expect(galleryKeyFor({ rows: grid.rows, cols: grid.cols, keyCount: count })).toBe(1);
            const expected: Slot[] = empty(count);
            NOTES_HEAD.forEach((a, i) => (expected[i] = a));
            expect(slots(layout)).toEqual([expected]);
            expect(defaultLayout(model)).toEqual(layout);
            expect(notesPages(grid.rows, grid.cols)).toEqual(layout.pages);
        }
    });

    it("notesPages builds the same page for a grid outside the table", () => {
        // A grid too small for the five keys keeps the note keys and leaves the gallery out.
        expect(notesPages(1, 3).map((p) => p.keys.map(slotOf))).toEqual([["note_new", "note_add_video", "note_add_audio"]]);
        expect(notesPages(2, 2).map((p) => p.keys.map(slotOf)))
            .toEqual([["note_new", "note_add_video", "note_add_audio", "note_add_location"]]);
        expect(notesPages(1, 5).map((p) => p.keys.map(slotOf))).toEqual([NOTES_HEAD]);
        expect(notesPages(3, 3).map((p) => p.keys.map(slotOf))).toEqual([[...NOTES_HEAD, null, null, null, null]]);
        expect(notesPages(0, 0)).toEqual([{ keys: [] }]);
    });

    it("galleryKeyFor is key 1, right of Note, on the first row", () => {
        for (const fn of [galleryKeyFor, controllerGalleryKeyFor]) {
            expect(fn({ rows: 3, cols: 5, keyCount: 15 })).toBe(1);
            expect(fn({ rows: 4, cols: 8, keyCount: 32 })).toBe(1);
            expect(fn({ rows: 2, cols: 4, keyCount: 8 })).toBe(1);
            expect(fn({ rows: 2, cols: 3, keyCount: 6 })).toBe(1);
            expect(fn({ rows: 1, cols: 5, keyCount: 5 })).toBe(1);
            expect(fn({ rows: 2, cols: 2, keyCount: 4 })).toBeNull();
            expect(fn({ rows: 1, cols: 3, keyCount: 3 })).toBeNull();
            expect(fn({ rows: 0, cols: 0, keyCount: 0 })).toBeNull();
        }
    });

    it("each profile matches its table", () => {
        for (const model of DECK_MODELS) {
            for (const id of PROFILE_IDS) {
                expect(slots(buildProfile(id, model, albums(30))), `${model} ${id}`).toEqual(EXPECTED[gridOf(model)][id]);
            }
        }
    });

    it("every profile of every model passes validateLayout", () => {
        for (const model of DECK_MODELS) {
            for (const id of PROFILE_IDS) {
                for (const n of [0, 3, 30]) {
                    const layout = buildProfile(id, model, albums(n));
                    expect(validateLayout(layout), `${model} ${id} ${n}`).toEqual({ ok: true, layout });
                }
            }
        }
    });

    it("album slots follow the library order and stay empty without albums", () => {
        const three = slots(buildProfile("music", "mk2", albums(3)))[0];
        expect(three.slice(8)).toEqual(["A1", "A2", "A3", null, null, null, null]);
        const none = slots(buildProfile("music", "mk2", []))[0];
        expect(none.slice(8)).toEqual(empty(7));
        const reversed = slots(buildProfile("music", "mk2", albums(3).reverse()))[0];
        expect(reversed.slice(8, 11)).toEqual(["A3", "A2", "A1"]);
    });

    it("an album key names its album as a media tag does", () => {
        const key = buildProfile("music", "mk2", albums(1)).pages[0].keys[8];
        expect(key).toEqual({ action: "media_album", album: { rootId: ROOT_ID, relPath: "Musique/A1", name: "A1" } });
    });

    it("an album the tag rules refuse gives its slot to the next", () => {
        const refused: AlbumSlotSource = { rootId: ROOT_ID, relPath: "M/" + "x".repeat(299), name: "Long" };
        expect(refused.relPath).toHaveLength(301);
        expect(albumRefOf(refused)).toBeNull();
        const page = slots(buildProfile("music", "mk2", [refused, ...albums(2)]))[0];
        expect(page.slice(8, 11)).toEqual(["A1", "A2", null]);
    });

    it("an album whose tag text exceeds 512 bytes gives its slot to the next album", () => {
        expect(LONG_ACCENTED.relPath).toHaveLength(280);
        expect(albumRefOf(LONG_ACCENTED)).toBeNull();
        const page = slots(buildProfile("music", "mk2", [...albums(1), LONG_ACCENTED, ...albums(2).slice(1)]))[0];
        expect(page.slice(8, 11)).toEqual(["A1", "A2", null]);
    });

    it("album names are cut as the tag writer cuts them", () => {
        const name = "N".repeat(130);
        const ref = albumRefOf({ rootId: ROOT_ID, relPath: "Musique/Long", name });
        expect(ref).toEqual({ rootId: ROOT_ID, relPath: "Musique/Long", name: cutMediaName(name) });
        expect(ref?.name).toHaveLength(120);
        if (ref) expect(albumRefFits(ref)).toBe(true);
        const key = buildProfile("music", "mk2", [{ rootId: ROOT_ID, relPath: "Musique/Long", name }]).pages[0].keys[8];
        expect(key).toEqual({ action: "media_album", album: ref });
    });

    it("multi-page profiles end every page with page_next", () => {
        let multi = 0;
        for (const model of DECK_MODELS) {
            for (const id of PROFILE_IDS) {
                const layout = buildProfile(id, model, albums(30));
                const pageKeys = layout.pages.flatMap((p) =>
                    p.keys.filter((k) => k !== null && (k.action === "page_next" || k.action === "page_previous" || k.action === "page_go")));
                if (layout.pages.length === 1) {
                    expect(pageKeys, `${model} ${id}`).toEqual([]);
                    continue;
                }
                multi++;
                for (const page of layout.pages) expect(page.keys[page.keys.length - 1]).toEqual({ action: "page_next" });
                expect(pageKeys).toHaveLength(layout.pages.length);
            }
        }
        expect(multi).toBe(6);
    });

    it("Mixed keeps the note keys off the music pages and its last page leads back to the first", () => {
        const notes = new Set<string | null>(NOTES_HEAD);
        for (const model of DECK_MODELS) {
            const layout = buildProfile("mixed", model, albums(30));
            const pages = slots(layout);
            expect(pages[0].slice(0, NOTES_HEAD.length), model).toEqual(NOTES_HEAD);
            if (pages.length === 1) continue;
            // Every page after the first holds music keys only.
            for (const page of pages.slice(1)) expect(page.some((s) => notes.has(s)), model).toBe(false);
            const last = layout.pages.length - 1;
            const exit = layout.pages[last].keys.findIndex((k) => k?.action === "page_next");
            expect(pageTargets(layout.pages[last].keys[exit], last, layout.pages.length), model).toBe(0);
        }
    });

    it("Mixed leaves no music key empty while albums remain", () => {
        for (const model of DECK_MODELS) {
            const { cols } = DECK_GRIDS[model];
            const pages = slots(buildProfile("mixed", model, albums(30)));
            // The groups after the notes: the pages after the first, or the
            // rows after the first on a one-page grid.
            const groups = pages.length > 1
                ? pages.slice(1)
                : Array.from({ length: pages[0].length / cols - 1 }, (_, r) => pages[0].slice((r + 1) * cols, (r + 2) * cols));
            for (const group of groups) expect(group.includes(null), model).toBe(false);
        }
    });

    it("each call builds a fresh layout", () => {
        const a = buildProfile("music", "mini", albums(3));
        const b = buildProfile("music", "mini", albums(3));
        expect(a).toEqual(b);
        expect(a.pages[0].keys[0]).not.toBe(b.pages[0].keys[0]);
        expect(a.pages[1].keys[0]).not.toBe(b.pages[1].keys[0]);
    });
});
