import { describe, expect, it, vi } from "vitest";
import { Events } from "../constants/events";
import {
    type DeckActionContext,
    type DeckActionDeps,
    runDeckAction,
} from "../services/streamdeck/deckActions";

function deps(over: Partial<DeckActionDeps> = {}) {
    const trigger = vi.fn<(name: string, payload: Record<string, unknown>) => void>();
    const log = vi.fn<(text: string) => void>();
    const d: DeckActionDeps = {
        trigger,
        newNoteId: () => "note-1",
        media: null,
        album: () => ({ kind: "unknown" }),
        log,
        ...over,
    };
    return { d, trigger, log };
}

function ctx(over: Partial<DeckActionContext> = {}): DeckActionContext {
    return { deckId: "D1", keyIndex: 0, page: 0, pageCount: 1, noteActive: false, ...over };
}

describe("runDeckAction", () => {
    it("note_new navigates to a new note synchronously", () => {
        const { d, trigger } = deps();
        const r = runDeckAction({ action: "note_new" }, ctx(), d);
        // Already triggered when runDeckAction returns, with no await in between.
        expect(trigger).toHaveBeenCalledWith(Events.ROUTER_NAVIGATION, { url: "/note/note-1" });
        expect(r).toEqual({ kind: "done" });
    });

    it("note keys fire their event only in a note", () => {
        const cases = [
            ["note_add_video", Events.STREAMDECK_ADD_VIDEO],
            ["note_add_audio", Events.STREAMDECK_ADD_AUDIO],
            ["note_add_location", Events.STREAMDECK_ADD_LOCATION],
        ] as const;
        for (const [action, event] of cases) {
            const off = deps();
            expect(runDeckAction({ action }, ctx({ keyIndex: 1 }), off.d)).toEqual({ kind: "ignored", why: "inactive" });
            expect(off.trigger).not.toHaveBeenCalled();
            const on = deps();
            expect(runDeckAction({ action }, ctx({ deckId: "D7", noteActive: true }), on.d)).toEqual({ kind: "done" });
            expect(on.trigger).toHaveBeenCalledWith(event, { deckId: "D7" });
        }
    });

    it("open_gallery and open_media navigate", () => {
        const g = deps();
        expect(runDeckAction({ action: "open_gallery" }, ctx(), g.d)).toEqual({ kind: "done" });
        expect(g.trigger).toHaveBeenCalledWith(Events.ROUTER_NAVIGATION, { url: "/applications/gallery" });
        const m = deps();
        expect(runDeckAction({ action: "open_media" }, ctx(), m.d)).toEqual({ kind: "done" });
        expect(m.trigger).toHaveBeenCalledWith(Events.ROUTER_NAVIGATION, { url: "/media" });
    });

    it("page keys answer the next page and wrap around", () => {
        const { d, trigger } = deps();
        expect(runDeckAction({ action: "page_next" }, ctx({ page: 0, pageCount: 3 }), d)).toEqual({ kind: "page", page: 1 });
        expect(runDeckAction({ action: "page_next" }, ctx({ page: 2, pageCount: 3 }), d)).toEqual({ kind: "page", page: 0 });
        expect(runDeckAction({ action: "page_previous" }, ctx({ page: 0, pageCount: 3 }), d)).toEqual({ kind: "page", page: 2 });
        expect(runDeckAction({ action: "page_previous" }, ctx({ page: 2, pageCount: 3 }), d)).toEqual({ kind: "page", page: 1 });
        expect(runDeckAction({ action: "page_go", page: 2 }, ctx({ page: 0, pageCount: 3 }), d)).toEqual({ kind: "page", page: 2 });
        expect(runDeckAction({ action: "page_next" }, ctx({ page: 0, pageCount: 1 }), d)).toEqual({ kind: "page", page: 0 });
        expect(trigger).not.toHaveBeenCalled();
    });

    it("an empty key is ignored", () => {
        const { d, trigger, log } = deps();
        expect(runDeckAction(null, ctx(), d)).toEqual({ kind: "ignored", why: "empty" });
        expect(trigger).not.toHaveBeenCalled();
        expect(log).not.toHaveBeenCalled();
    });

    it("without a player every media key is ignored", () => {
        const { d, trigger } = deps();
        const album = { rootId: "saf-0123456789abcdef", relPath: "Enfants/Comptines", name: "Comptines" };
        for (const key of [
            { action: "media_toggle" }, { action: "media_next" }, { action: "media_previous" },
            { action: "media_volume_down" }, { action: "media_volume_up" },
            { action: "media_shuffle" }, { action: "media_repeat" },
            { action: "media_album", album },
        ] as const) {
            expect(runDeckAction(key, ctx(), d)).toEqual({ kind: "ignored", why: "no_player" });
        }
        expect(trigger).not.toHaveBeenCalled();
    });
});
