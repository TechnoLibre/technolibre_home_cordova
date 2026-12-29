import { describe, expect, it, vi } from "vitest";
import { Events } from "../constants/events";
import {
    type DeckActionContext,
    type DeckActionDeps,
    type DeckActionResult,
    type DeckMediaDeps,
    needsScreen,
    runDeckAction,
    startsRecording,
} from "../services/streamdeck/deckActions";
import { emptySnapshot, type PlayerSnapshot, type PlayOutcome } from "../services/media/mediaPlayerService";
import { encodeMediaTag } from "../services/media/mediaTag";
import type { DeckKey } from "../services/streamdeck/deckLayout";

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
    return { deckId: "D1", keyIndex: 0, page: 0, pageCount: 1, noteActive: false, hidden: false, ...over };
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

    it("the audio or video key stops its own recording, and waits while the other records", () => {
        const audio = deps();
        expect(runDeckAction({ action: "note_add_audio" }, ctx({ deckId: "D7", noteActive: true, recording: "audio" }), audio.d))
            .toEqual({ kind: "done" });
        expect(audio.trigger.mock.calls).toEqual([[Events.STREAMDECK_STOP_RECORDING, { kind: "audio", deckId: "D7" }]]);

        const video = deps();
        expect(runDeckAction({ action: "note_add_video" }, ctx({ deckId: "D7", noteActive: true, recording: "video" }), video.d))
            .toEqual({ kind: "done" });
        expect(video.trigger.mock.calls).toEqual([[Events.STREAMDECK_STOP_RECORDING, { kind: "video", deckId: "D7" }]]);

        const other = deps();
        expect(runDeckAction({ action: "note_add_video" }, ctx({ noteActive: true, recording: "audio" }), other.d))
            .toEqual({ kind: "ignored", why: "recording" });
        expect(runDeckAction({ action: "note_add_audio" }, ctx({ noteActive: true, recording: "video" }), other.d))
            .toEqual({ kind: "ignored", why: "recording" });
        expect(other.trigger).not.toHaveBeenCalled();

        // The location key is no recording: it adds its entry while one runs.
        const place = deps();
        expect(runDeckAction({ action: "note_add_location" }, ctx({ deckId: "D7", noteActive: true, recording: "audio" }), place.d))
            .toEqual({ kind: "done" });
        expect(place.trigger).toHaveBeenCalledWith(Events.STREAMDECK_ADD_LOCATION, { deckId: "D7" });
    });

    it("with the page hidden the audio and video keys start nothing, say why, and still stop", () => {
        for (const [action, kind] of [["note_add_audio", "audio"], ["note_add_video", "video"]] as const) {
            const hidden = deps();
            expect(runDeckAction({ action }, ctx({ keyIndex: 3, noteActive: true, hidden: true }), hidden.d))
                .toEqual({ kind: "ignored", why: "hidden" });
            expect(hidden.trigger).not.toHaveBeenCalled();
            expect(hidden.log).toHaveBeenCalledWith(`streamdeck key 3 ${action}: not started, app hidden`);

            const stop = deps();
            expect(runDeckAction({ action }, ctx({ deckId: "D7", noteActive: true, hidden: true, recording: kind }), stop.d))
                .toEqual({ kind: "done" });
            expect(stop.trigger.mock.calls).toEqual([[Events.STREAMDECK_STOP_RECORDING, { kind, deckId: "D7" }]]);
        }
        // The location key records nothing: it adds its entry hidden too.
        const place = deps();
        expect(runDeckAction({ action: "note_add_location" }, ctx({ deckId: "D7", noteActive: true, hidden: true }), place.d))
            .toEqual({ kind: "done" });
        expect(place.trigger).toHaveBeenCalledWith(Events.STREAMDECK_ADD_LOCATION, { deckId: "D7" });
    });

    it("with the phone locked the audio and video keys start nothing, say why, and still stop", () => {
        for (const [action, kind] of [["note_add_audio", "audio"], ["note_add_video", "video"]] as const) {
            const locked = deps();
            // Locked over a visible page too: the app may show over the lock screen.
            expect(runDeckAction({ action }, ctx({ keyIndex: 3, noteActive: true, locked: true }), locked.d))
                .toEqual({ kind: "ignored", why: "locked" });
            expect(locked.trigger).not.toHaveBeenCalled();
            expect(locked.log).toHaveBeenCalledWith(`streamdeck key 3 ${action}: not started, phone locked`);

            const stop = deps();
            expect(runDeckAction({ action }, ctx({ deckId: "D7", noteActive: true, locked: true, recording: kind }), stop.d))
                .toEqual({ kind: "done" });
            expect(stop.trigger.mock.calls).toEqual([[Events.STREAMDECK_STOP_RECORDING, { kind, deckId: "D7" }]]);
        }
    });

    it("startsRecording tells the presses that would start a recording", () => {
        expect(startsRecording({ action: "note_add_audio" }, { noteActive: true })).toBe(true);
        expect(startsRecording({ action: "note_add_video" }, { noteActive: true, recording: null })).toBe(true);
        // Outside a note, the press is ignored; with a recording under
        // way, it stops it or waits.
        expect(startsRecording({ action: "note_add_audio" }, { noteActive: false })).toBe(false);
        expect(startsRecording({ action: "note_add_audio" }, { noteActive: true, recording: "audio" })).toBe(false);
        expect(startsRecording({ action: "note_add_video" }, { noteActive: true, recording: "audio" })).toBe(false);
        expect(startsRecording({ action: "note_add_location" }, { noteActive: true })).toBe(false);
        expect(startsRecording({ action: "media_toggle" }, { noteActive: true })).toBe(false);
        expect(startsRecording(null, { noteActive: true })).toBe(false);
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

    describe("asleep, the deck lit for the music only", () => {
        const SCREEN: DeckKey[] = [
            { action: "note_new" }, { action: "note_add_video" }, { action: "note_add_audio" },
            { action: "note_add_location" }, { action: "open_gallery" }, { action: "open_media" },
        ];

        it("the keys that need the screen do nothing, logged", () => {
            for (const key of SCREEN) {
                const { d, trigger, log } = deps();
                expect(runDeckAction(key, ctx({ keyIndex: 4, noteActive: true, hidden: true, asleep: true }), d))
                    .toEqual({ kind: "ignored", why: "asleep" });
                expect(trigger).not.toHaveBeenCalled();
                expect(log).toHaveBeenCalledWith(`streamdeck key 4 ${key.action}: screen off, music only`);
            }
        });

        it("the stop of a recording under way still works", () => {
            const { d, trigger } = deps();
            expect(runDeckAction({ action: "note_add_audio" }, ctx({ noteActive: true, asleep: true, recording: "audio" }), d))
                .toEqual({ kind: "done" });
            expect(trigger).toHaveBeenCalledWith(Events.STREAMDECK_STOP_RECORDING, { kind: "audio", deckId: "D1" });
        });

        it("page keys still turn the pages", () => {
            const { d } = deps();
            expect(runDeckAction({ action: "page_next" }, ctx({ pageCount: 2, asleep: true }), d))
                .toEqual({ kind: "page", page: 1 });
        });

        it("needsScreen names the keys that need the screen, not the stop key nor music and pages", () => {
            for (const key of SCREEN) expect(needsScreen(key, { noteActive: true, recording: null }), key.action).toBe(true);
            expect(needsScreen({ action: "note_add_video" }, { noteActive: true, recording: "video" })).toBe(false);
            expect(needsScreen({ action: "note_add_audio" }, { noteActive: true, recording: "video" })).toBe(true);
            for (const key of [{ action: "media_toggle" }, { action: "page_next" }, { action: "page_go", page: 0 }] as DeckKey[]) {
                expect(needsScreen(key, { noteActive: true, recording: null }), key.action).toBe(false);
            }
            expect(needsScreen(null, { noteActive: true, recording: null })).toBe(false);
        });
    });

    describe("media keys", () => {
        const ALBUM = { rootId: "saf-0123456789abcdef", relPath: "Enfants/Comptines", name: "Comptines" };

        function snap(phase: PlayerSnapshot["phase"], over: Partial<PlayerSnapshot> = {}): PlayerSnapshot {
            return { ...emptySnapshot(1000), phase, ...over };
        }

        /** A player whose commands are spies, and its snapshot set by the test. */
        function media(snapshot: PlayerSnapshot) {
            const player = {
                snapshot: vi.fn(() => snapshot),
                subscribe: vi.fn(() => () => {}),
                toggle: vi.fn(async () => {}),
                next: vi.fn(async () => {}),
                previous: vi.fn(async () => {}),
                volume: vi.fn(async (_d: "up" | "down") => ({ level: 5, max: 15 })),
                setShuffle: vi.fn(async (_on: boolean) => {}),
                cycleRepeat: vi.fn(async () => {}),
                tagAction: vi.fn(async (_text: string): Promise<PlayOutcome> => ({ kind: "playing" })),
                tagActionInActivity: vi.fn(async (_text: string): Promise<PlayOutcome> => ({ kind: "playing" })),
            };
            const library = { listRoots: vi.fn(async () => []), listAlbums: vi.fn(async () => []) };
            const m: DeckMediaDeps = { player, library };
            return { m, player, library };
        }

        const COMMANDS = [
            "toggle", "next", "previous", "volume", "setShuffle", "cycleRepeat", "tagAction", "tagActionInActivity",
        ] as const;

        function calledCommands(player: ReturnType<typeof media>["player"]): string[] {
            return COMMANDS.filter((c) => player[c].mock.calls.length > 0);
        }

        async function settled(r: DeckActionResult): Promise<void> {
            if (r.kind === "started") await r.done;
        }

        it("an album key sends the album's media tag, continue, no file", async () => {
            const { m, player } = media(snap("empty"));
            const { d } = deps({ media: m, album: () => ({ kind: "found", albumId: "a1", name: "Comptines", coverSrc: null }) });
            const r = runDeckAction({ action: "media_album", album: { ...ALBUM } }, ctx({ keyIndex: 4 }), d);
            expect(r.kind).toBe("started");
            // Called before runDeckAction returns.
            expect(player.tagAction).toHaveBeenCalledTimes(1);
            await settled(r);
            expect(player.tagAction).toHaveBeenCalledWith(encodeMediaTag({
                action: "album", rootId: ALBUM.rootId, relPath: ALBUM.relPath, name: ALBUM.name, file: null, mode: "continue",
            }));
            expect(calledCommands(player)).toEqual(["tagAction"]);
        });

        it("an album key pressed hidden with the player not playing goes through the activity", async () => {
            const text = encodeMediaTag({
                action: "album", rootId: ALBUM.rootId, relPath: ALBUM.relPath, name: ALBUM.name, file: null, mode: "continue",
            });
            const cases: [boolean, PlayerSnapshot, (typeof COMMANDS)[number]][] = [
                [true, snap("empty"), "tagActionInActivity"],
                [true, snap("restored"), "tagActionInActivity"],
                [true, snap("live", { playing: false }), "tagActionInActivity"],
                [true, snap("live", { playing: true }), "tagAction"],
                [false, snap("empty"), "tagAction"],
                [false, snap("restored"), "tagAction"],
                [false, snap("live", { playing: false }), "tagAction"],
                [false, snap("live", { playing: true }), "tagAction"],
            ];
            for (const [hidden, snapshot, command] of cases) {
                const { m, player } = media(snapshot);
                const { d } = deps({ media: m, album: () => ({ kind: "found", albumId: "a1", name: "Comptines", coverSrc: null }) });
                const r = runDeckAction({ action: "media_album", album: { ...ALBUM } }, ctx({ hidden }), d);
                // Called before runDeckAction returns, with the same text either way.
                expect(player[command]).toHaveBeenCalledTimes(1);
                expect(player[command]).toHaveBeenCalledWith(text);
                await settled(r);
                expect(calledCommands(player)).toEqual([command]);
            }
        });

        it("the activity path logs a failed outcome as tagAction does", async () => {
            const p = media(snap("empty"));
            p.player.tagActionInActivity.mockResolvedValueOnce({ kind: "failed", code: "resume_failed" });
            p.player.tagActionInActivity.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "unavailable" }));
            const { d, log } = deps({ media: p.m });
            for (const keyIndex of [3, 4]) {
                await settled(runDeckAction({ action: "media_album", album: { ...ALBUM } }, ctx({ keyIndex, hidden: true }), d));
            }
            expect(log.mock.calls.map(([text]) => text)).toEqual([
                "streamdeck key 3 media_album: resume_failed",
                "streamdeck key 4 media_album: unavailable",
            ]);
            // A missing album calls nothing on that path either.
            const missing = media(snap("empty"));
            expect(runDeckAction({ action: "media_album", album: { ...ALBUM } }, ctx({ hidden: true }),
                deps({ media: missing.m, album: () => ({ kind: "missing" }) }).d)).toEqual({ kind: "ignored", why: "album_missing" });
            expect(calledCommands(missing.player)).toEqual([]);
        });

        it("an album not read yet is still sent", async () => {
            const { m, player } = media(snap("live"));
            const { d } = deps({ media: m, album: () => ({ kind: "unknown" }) });
            await settled(runDeckAction({ action: "media_album", album: { ...ALBUM } }, ctx(), d));
            expect(player.tagAction).toHaveBeenCalledTimes(1);
        });

        it("a missing or ambiguous album calls nothing", () => {
            for (const kind of ["missing", "ambiguous"] as const) {
                const { m, player, library } = media(snap("live"));
                const { d, log } = deps({ media: m, album: () => ({ kind }) });
                expect(runDeckAction({ action: "media_album", album: { ...ALBUM } }, ctx(), d))
                    .toEqual({ kind: "ignored", why: "album_missing" });
                expect(calledCommands(player)).toEqual([]);
                expect(library.listAlbums).not.toHaveBeenCalled();
                expect(log).not.toHaveBeenCalled();
            }
        });

        it("toggle on an empty player does nothing", async () => {
            const empty = media(snap("empty"));
            expect(runDeckAction({ action: "media_toggle" }, ctx(), deps({ media: empty.m }).d))
                .toEqual({ kind: "ignored", why: "nothing_playing" });
            expect(calledCommands(empty.player)).toEqual([]);
            // A restored queue is resumed by toggle(), as the mini-player's button does.
            for (const phase of ["restored", "live"] as const) {
                const p = media(snap(phase));
                await settled(runDeckAction({ action: "media_toggle" }, ctx(), deps({ media: p.m }).d));
                expect(calledCommands(p.player)).toEqual(["toggle"]);
            }
        });

        it("next, previous, shuffle and repeat need a live queue", async () => {
            const keys: [DeckKey, (typeof COMMANDS)[number]][] = [
                [{ action: "media_next" }, "next"],
                [{ action: "media_previous" }, "previous"],
                [{ action: "media_shuffle" }, "setShuffle"],
                [{ action: "media_repeat" }, "cycleRepeat"],
            ];
            for (const [key, command] of keys) {
                for (const phase of ["empty", "restored"] as const) {
                    const p = media(snap(phase));
                    expect(runDeckAction(key, ctx(), deps({ media: p.m }).d))
                        .toEqual({ kind: "ignored", why: "nothing_playing" });
                    expect(calledCommands(p.player)).toEqual([]);
                }
                const live = media(snap("live"));
                await settled(runDeckAction(key, ctx(), deps({ media: live.m }).d));
                expect(calledCommands(live.player)).toEqual([command]);
            }
        });

        it("shuffle sends the opposite of the snapshot", async () => {
            for (const on of [false, true]) {
                const p = media(snap("live", { shuffle: on }));
                await settled(runDeckAction({ action: "media_shuffle" }, ctx(), deps({ media: p.m }).d));
                expect(p.player.setShuffle).toHaveBeenCalledWith(!on);
            }
        });

        it("volume steps work without a queue", async () => {
            const p = media(snap("empty"));
            const { d } = deps({ media: p.m });
            await settled(runDeckAction({ action: "media_volume_down" }, ctx(), d));
            await settled(runDeckAction({ action: "media_volume_up" }, ctx(), d));
            expect(p.player.volume.mock.calls).toEqual([["down"], ["up"]]);
            expect(calledCommands(p.player)).toEqual(["volume"]);
        });

        it("a rejected call is logged with its code", async () => {
            const p = media(snap("live"));
            p.player.next.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "not_bound" }));
            p.player.toggle.mockRejectedValueOnce(new Error("no code"));
            p.player.tagAction.mockResolvedValueOnce({ kind: "failed", code: "not_found" });
            const { d, log } = deps({ media: p.m });
            const results = [
                runDeckAction({ action: "media_next" }, ctx({ keyIndex: 2 }), d),
                runDeckAction({ action: "media_toggle" }, ctx({ keyIndex: 1 }), d),
                runDeckAction({ action: "media_album", album: { ...ALBUM } }, ctx({ keyIndex: 7 }), d),
            ];
            // done never rejects: the failure is in the log.
            for (const r of results) await settled(r);
            expect(log.mock.calls.map(([text]) => text)).toEqual([
                "streamdeck key 2 media_next: not_bound",
                "streamdeck key 1 media_toggle: failed",
                "streamdeck key 7 media_album: not_found",
            ]);
            // A call that succeeds logs nothing.
            const ok = deps({ media: media(snap("live")).m });
            await settled(runDeckAction({ action: "media_next" }, ctx(), ok.d));
            expect(ok.log).not.toHaveBeenCalled();
        });

        it("a refused resume of a restored queue is logged with its code", async () => {
            // toggle() resolves and keeps the refusal in the snapshot's lastError.
            let current = snap("restored");
            const p = media(current);
            p.player.snapshot.mockImplementation(() => current);
            p.player.toggle.mockImplementation(async () => {
                current = { ...current, lastError: "not_found" };
            });
            const { d, log } = deps({ media: p.m });
            const r = runDeckAction({ action: "media_toggle" }, ctx({ keyIndex: 1 }), d);
            expect(p.player.toggle).toHaveBeenCalledTimes(1);
            await settled(r);
            expect(log.mock.calls.map(([text]) => text)).toEqual(["streamdeck key 1 media_toggle: not_found"]);
            // A resume that goes through logs nothing.
            const resumed = media(snap("restored"));
            const quiet = deps({ media: resumed.m });
            await settled(runDeckAction({ action: "media_toggle" }, ctx(), quiet.d));
            expect(quiet.log).not.toHaveBeenCalled();
        });
    });
});
