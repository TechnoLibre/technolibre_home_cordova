import { describe, expect, it } from "vitest";
import { DECK_ACTIONS, type DeckActionId, type DeckKey } from "../services/streamdeck/deckLayout";
import {
    faceKey,
    type FaceContext,
    keyFace,
    type KeyFace,
    type PlayerFaceState,
    shortLabel,
    tileLabel,
    type Translate,
} from "../services/streamdeck/deckKeyFaces";
import type { DeckAlbumState } from "../services/streamdeck/deckActions";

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
    it("asleep, the keys that need the screen show 🌙 on grey with their label", () => {
        const asleep = ctx({ noteActive: true, asleep: true, keyPx: 4000 });
        for (const action of ["note_new", "note_add_video", "note_add_audio", "note_add_location", "open_gallery", "open_media"] as const) {
            expect(keyFace({ action }, asleep), action)
                .toMatchObject({ icon: "🌙", label: tileLabel(action, echo), bg: "#111827", cover: null, mark: "none", blank: false });
        }
        expect(keyFace({ action: "open_gallery", icon: "star", label: "Photos" }, asleep))
            .toMatchObject({ icon: "🌙", label: "Photos" });
        // Outside a note the note-page keys stay blank.
        expect(keyFace({ action: "note_add_audio" }, ctx({ asleep: true })).blank).toBe(true);
        // The stop key of a recording under way stays one.
        expect(keyFace({ action: "note_add_audio" }, { ...asleep, recording: "audio" })).toMatchObject({ icon: "⏹️" });
        // Music and page keys keep their faces.
        expect(keyFace({ action: "media_next" }, asleep)).toEqual(keyFace({ action: "media_next" }, ctx({ noteActive: true, keyPx: 4000 })));
        expect(keyFace({ action: "page_next" }, asleep).icon).not.toBe("🌙");
        expect(faceKey(keyFace({ action: "note_new" }, asleep)))
            .not.toBe(faceKey(keyFace({ action: "note_new" }, ctx({ noteActive: true, keyPx: 4000 }))));
    });

    it("the audio or video key shows a stop key while its recording runs", () => {
        // Wide keys: the label is not cut.
        const audio = ctx({ noteActive: true, recording: "audio", keyPx: 4000 });
        expect(keyFace({ action: "note_add_audio" }, audio))
            .toMatchObject({ icon: "⏹️", label: "streamdeck.keys.tile.recording_stop", bg: "#dc2626", blank: false });
        expect(keyFace({ action: "note_add_video" }, audio)).toMatchObject({ icon: "🎥", bg: "#7c3aed" });
        const video = ctx({ noteActive: true, recording: "video", keyPx: 4000 });
        expect(keyFace({ action: "note_add_video" }, video))
            .toMatchObject({ icon: "⏹️", label: "streamdeck.keys.tile.recording_stop", bg: "#dc2626" });
        expect(keyFace({ action: "note_add_audio" }, video)).toMatchObject({ icon: "🎤", bg: "#16a34a" });
        // A key's own icon and label give way: the stop is what a press does.
        expect(keyFace({ action: "note_add_audio", icon: "star", label: "Dicter" }, audio))
            .toMatchObject({ icon: "⏹️", label: "streamdeck.keys.tile.recording_stop" });
        expect(faceKey(keyFace({ action: "note_add_audio" }, audio)))
            .not.toBe(faceKey(keyFace({ action: "note_add_audio" }, ctx({ noteActive: true, keyPx: 4000 }))));
        // Outside a note the key stays blank, recording or not.
        expect(keyFace({ action: "note_add_audio" }, ctx({ recording: "audio" })).blank).toBe(true);
    });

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

    describe("media keys", () => {
        function player(over: Partial<PlayerFaceState> = {}): PlayerFaceState {
            return { phase: "live", playing: false, shuffle: false, repeat: "off", albumId: null, ...over };
        }
        const found = (over: Partial<Extract<DeckAlbumState, { kind: "found" }>> = {}): DeckAlbumState =>
            ({ kind: "found", albumId: "alb1", name: "Comptines du soir", coverSrc: null, ...over });
        const albumKey: DeckKey = { action: "media_album", album: { ...ALBUM } };
        /** A key wide enough for the echoed i18n keys to stay whole. */
        const wide = (over: Partial<FaceContext> = {}) => ctx({ keyPx: 1000, ...over });

        it("toggle shows pause while playing and play otherwise", () => {
            const playing = keyFace({ action: "media_toggle" }, wide({ player: player({ playing: true }) }));
            expect(playing).toMatchObject({ icon: "⏸️", label: "streamdeck.keys.tile.media_pause", bg: "#be185d" });
            for (const p of [player(), player({ phase: "restored" }), player({ phase: "empty" }), null]) {
                const paused = keyFace({ action: "media_toggle" }, wide({ player: p }));
                expect(paused).toMatchObject({ icon: "▶️", label: "streamdeck.keys.tile.media_play", bg: "#be185d" });
            }
            // The key's own icon wins over the state's.
            expect(keyFace({ action: "media_toggle", icon: "star" }, wide({ player: player({ playing: true }) })).icon).toBe("⭐");
            // The other media keys: their icon, background and tile label.
            const fixed = [
                ["media_next", "⏭️", "media_next"],
                ["media_previous", "⏮️", "media_previous"],
                ["media_volume_down", "🔉", "media_volume_down"],
                ["media_volume_up", "🔊", "media_volume_up"],
            ] as const;
            for (const [action, icon, tile] of fixed) {
                expect(keyFace({ action }, wide({ player: player() })))
                    .toMatchObject({ icon, bg: "#be185d", label: `streamdeck.keys.tile.${tile}`, mark: "none" });
                expect(tileLabel(action, echo)).toBe(`streamdeck.keys.tile.${tile}`);
            }
        });

        it("shuffle and repeat show their state", () => {
            const off = wide({ player: player() });
            expect(keyFace({ action: "media_shuffle" }, off))
                .toMatchObject({ icon: "🔀", bg: "#374151", mark: "none", label: "streamdeck.keys.tile.media_shuffle" });
            expect(keyFace({ action: "media_shuffle" }, wide({ player: player({ shuffle: true }) })))
                .toMatchObject({ icon: "🔀", bg: "#be185d", mark: "on" });
            expect(keyFace({ action: "media_repeat" }, off))
                .toMatchObject({ icon: "🔁", bg: "#374151", mark: "none", label: "streamdeck.keys.tile.media_repeat_off" });
            expect(keyFace({ action: "media_repeat" }, wide({ player: player({ repeat: "all" }) })))
                .toMatchObject({ icon: "🔁", bg: "#be185d", mark: "on", label: "streamdeck.keys.tile.media_repeat_all" });
            expect(keyFace({ action: "media_repeat" }, wide({ player: player({ repeat: "one" }) })))
                .toMatchObject({ icon: "🔂", bg: "#be185d", mark: "on", label: "streamdeck.keys.tile.media_repeat_one" });
            expect(keyFace({ action: "media_repeat", icon: "heart" }, wide({ player: player({ repeat: "one" }) })).icon).toBe("❤️");
            // Without a player, both are off.
            expect(keyFace({ action: "media_shuffle" }, wide()).mark).toBe("none");
            // Each state draws differently, so a change of mode repaints the key.
            const keys = ["off", "all", "one"].map((repeat) =>
                faceKey(keyFace({ action: "media_repeat" }, wide({ player: player({ repeat: repeat as PlayerFaceState["repeat"] }) }))));
            expect(new Set(keys).size).toBe(3);
        });

        it("an album key shows its cover, else the album icon and its name", () => {
            const withCover = keyFace(albumKey, ctx({ album: () => found({ coverSrc: "https://localhost/c/alb1.jpg" }) }));
            expect(withCover).toMatchObject({
                icon: "💿", cover: "https://localhost/c/alb1.jpg", label: "Comptines d…", bg: "#1f2937", missing: false,
            });
            const noCover = keyFace(albumKey, ctx({ album: () => found() }));
            expect(noCover).toMatchObject({ icon: "💿", cover: null, label: "Comptines d…", bg: "#1f2937" });
            // The key's own icon wins over the cover, and its label over the name.
            const own = keyFace({ ...albumKey, icon: "moon", label: "Soir" }, ctx({ album: () => found({ coverSrc: "https://localhost/c.jpg" }) }));
            expect(own).toMatchObject({ icon: "🌙", cover: null, label: "Soir" });
            expect(faceKey(withCover)).not.toBe(faceKey(noCover));
            expect(tileLabel("media_album", echo)).toBe("streamdeck.keys.tile.album");
        });

        it("a missing or ambiguous album shows the question mark on grey", () => {
            for (const state of [{ kind: "missing" }, { kind: "ambiguous" }] as const) {
                const face = keyFace(albumKey, ctx({ album: () => state }));
                expect(face).toMatchObject({ icon: "❓", bg: "#374151", cover: null, missing: true, label: "Comptines", mark: "none" });
                expect(keyFace({ ...albumKey, icon: "star", label: "Moi" }, ctx({ album: () => state })))
                    .toMatchObject({ icon: "❓", label: "Moi", missing: true });
            }
            expect(faceKey(keyFace(albumKey, ctx({ album: () => ({ kind: "missing" }) }))))
                .not.toBe(faceKey(keyFace(albumKey, ctx({ album: () => found() }))));
        });

        it("the album playing is marked", () => {
            const live = ctx({ album: () => found(), player: player({ albumId: "alb1", playing: true }) });
            expect(keyFace(albumKey, live).mark).toBe("playing");
            // Paused, the album of a live queue stays the album playing.
            expect(keyFace(albumKey, { ...live, player: player({ albumId: "alb1" }) }).mark).toBe("playing");
            expect(keyFace(albumKey, { ...live, player: player({ albumId: "alb2" }) }).mark).toBe("none");
            expect(keyFace(albumKey, { ...live, player: player({ phase: "restored", albumId: "alb1" }) }).mark).toBe("none");
            expect(keyFace(albumKey, { ...live, player: null }).mark).toBe("none");
            expect(faceKey(keyFace(albumKey, live))).not.toBe(faceKey(keyFace(albumKey, { ...live, player: null })));
        });

        it("an album not read yet shows its stored name", () => {
            const face = keyFace(albumKey, ctx({ album: () => ({ kind: "unknown" }) }));
            expect(face).toMatchObject({ icon: "💿", label: "Comptines", cover: null, missing: false, bg: "#1f2937" });
        });
    });
});
