import { describe, expect, it } from "vitest";
import { DECK_ACTIONS, type DeckActionId, type DeckKey } from "../services/streamdeck/deckLayout";
import {
    faceKey,
    type FaceContext,
    keyFace,
    type KeyFace,
    shortLabel,
    tileLabel,
    type Translate,
} from "../services/streamdeck/deckKeyFaces";

/** Answers the key itself, with its parameters, so a test reads which text was asked for. */
const echo: Translate = (key, params) =>
    params ? `${key}${JSON.stringify(params)}` : key;

function ctx(over: Partial<FaceContext> = {}): FaceContext {
    return {
        noteActive: false,
        page: 0,
        pageCount: 1,
        pageNames: [undefined],
        keyPx: 96,
        t: echo,
        player: null,
        album: () => ({ kind: "unknown" }),
        ...over,
    };
}

const ALBUM = { rootId: "saf-0123456789abcdef", relPath: "Enfants/Comptines", name: "Comptines" };

function keyOf(action: DeckActionId): DeckKey {
    if (action === "media_album") return { action, album: { ...ALBUM } };
    if (action === "page_go") return { action, page: 0 };
    return { action };
}

describe("keyFace", () => {
    it("an empty key and an inactive note key are blank", () => {
        const blank: KeyFace = {
            icon: "", label: "", bg: "#000000", cover: null, mark: "none", missing: false, blank: true,
        };
        expect(keyFace(null, ctx())).toEqual(blank);
        expect(keyFace(null, ctx({ noteActive: true }))).toEqual(blank);
        for (const action of ["note_add_video", "note_add_audio", "note_add_location"] as const) {
            expect(keyFace({ action }, ctx())).toEqual(blank);
            expect(keyFace({ action, icon: "star", label: "Moi" }, ctx())).toEqual(blank);
        }
        // note_new is not a note-page key: it shows outside a note.
        expect(keyFace({ action: "note_new" }, ctx()).blank).toBe(false);
    });

    it("note keys show once a note page is mounted", () => {
        const on = ctx({ noteActive: true });
        expect(keyFace({ action: "note_add_video" }, on)).toMatchObject({ icon: "🎥", bg: "#7c3aed", blank: false });
        expect(keyFace({ action: "note_add_audio" }, on)).toMatchObject({ icon: "🎤", bg: "#16a34a", blank: false });
        expect(keyFace({ action: "note_add_location" }, on)).toMatchObject({ icon: "📍", bg: "#ea580c", blank: false });
    });

    it("each action has its default icon and background", () => {
        const on = ctx({ noteActive: true, pageCount: 2, pageNames: [undefined, undefined] });
        const expected: Partial<Record<DeckActionId, [string, string]>> = {
            note_new: ["📝", "#1e3a8a"],
            note_add_video: ["🎥", "#7c3aed"],
            note_add_audio: ["🎤", "#16a34a"],
            note_add_location: ["📍", "#ea580c"],
            open_gallery: ["🖼️", "#0e7490"],
            open_media: ["📚", "#9d2463"],
            page_next: ["➡️", "#475569"],
            page_previous: ["⬅️", "#475569"],
            page_go: ["📄", "#475569"],
        };
        for (const [action, [icon, bg]] of Object.entries(expected)) {
            const face = keyFace(keyOf(action as DeckActionId), on);
            expect([action, face.icon, face.bg]).toEqual([action, icon, bg]);
            expect(face).toMatchObject({ cover: null, mark: "none", missing: false, blank: false });
        }
        // Every action gives a face that is not blank in a note.
        for (const action of DECK_ACTIONS) {
            expect(keyFace(keyOf(action), on).blank).toBe(false);
        }
        expect(tileLabel("note_new", echo)).toBe("streamdeck.keys.tile.note_new");
        expect(tileLabel("open_gallery", echo)).toBe("streamdeck.keys.tile.open_gallery");
        expect(keyFace({ action: "open_media" }, ctx()).label).toBe(shortLabel("streamdeck.keys.tile.open_media", 96));
    });

    it("the key's own icon and label win", () => {
        const face = keyFace({ action: "note_new", icon: "bear", label: "Dodo" }, ctx());
        expect(face).toMatchObject({ icon: "🧸", label: "Dodo", bg: "#1e3a8a" });
        const page = keyFace({ action: "page_next", icon: "home", label: "Accueil" }, ctx({ pageCount: 2 }));
        expect(page).toMatchObject({ icon: "🏠", label: "Accueil" });
        const album = keyFace({ action: "media_album", album: { ...ALBUM }, icon: "moon", label: "Soir" }, ctx());
        expect(album).toMatchObject({ icon: "🌙", label: "Soir" });
    });

    it("shortLabel cuts by key size with an ellipsis", () => {
        expect(shortLabel("Bibliothèque", 72)).toBe("Biblioth…");
        expect(Array.from(shortLabel("Bibliothèque", 72))).toHaveLength(9);
        expect(shortLabel("Bibliothèque", 96)).toBe("Bibliothèque");
        expect(shortLabel("Bibliothèque", 80)).toBe("Bibliothè…");
        expect(shortLabel("Une bibliothèque", 120)).toBe("Une bibliothèque".slice(0, 14) + "…");
        // One code point per emoji: 8 letters and the note make 9, which fit on 72 px.
        expect(shortLabel("🎵Comptine", 72)).toBe("🎵Comptine");
        expect(shortLabel("🎵Comptines", 72)).toBe("🎵Comptin…");
        expect(shortLabel("", 72)).toBe("");
    });

    it("page keys show current/count and page_go the target's name", () => {
        const three = ctx({ page: 1, pageCount: 3, pageNames: ["Notes", undefined, "Comptines du soir"] });
        expect(keyFace({ action: "page_next" }, three).label).toBe("2/3");
        expect(keyFace({ action: "page_previous" }, three).label).toBe("2/3");
        expect(keyFace({ action: "page_go", page: 0 }, three).label).toBe("Notes");
        expect(keyFace({ action: "page_go", page: 1 }, three).label)
            .toBe(shortLabel('streamdeck.keys.tile.page_go{"page":2}', 96));
        expect(keyFace({ action: "page_go", page: 2 }, three).label).toBe("Comptines d…");
        expect(keyFace({ action: "page_go", page: 2 }, { ...three, keyPx: 120 }).label).toBe("Comptines du s…");
    });

    it("faceKey differs exactly when the drawing differs", () => {
        const base = keyFace({ action: "note_new" }, ctx());
        expect(faceKey(base)).toBe(faceKey(keyFace({ action: "note_new" }, ctx())));
        expect(faceKey(base)).toBe(faceKey({ ...base }));
        for (const change of [
            { icon: "🧸" }, { label: "Autre" }, { bg: "#000001" }, { cover: "https://localhost/c.jpg" }, { mark: "playing" as const },
        ]) {
            expect(faceKey({ ...base, ...change })).not.toBe(faceKey(base));
        }
        // Every blank face is drawn alike, whatever else it carries.
        const blank = keyFace(null, ctx());
        expect(faceKey(keyFace({ action: "note_add_video", label: "x" }, ctx()))).toBe(faceKey(blank));
        expect(faceKey(blank)).not.toBe(faceKey({ ...blank, blank: false }));
        // Notes on and off differ on the note keys only.
        expect(faceKey(keyFace({ action: "note_add_audio" }, ctx())))
            .not.toBe(faceKey(keyFace({ action: "note_add_audio" }, ctx({ noteActive: true }))));
        expect(faceKey(keyFace({ action: "open_gallery" }, ctx())))
            .toBe(faceKey(keyFace({ action: "open_gallery" }, ctx({ noteActive: true }))));
    });
});
