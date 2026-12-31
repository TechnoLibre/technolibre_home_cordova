/**
 * The keys of a page the page hands to the plugin, which runs the media
 * and page keys itself with the screen off and the deck kept lit: one
 * entry per key of the page, a media key with a face rendered for each
 * state it can show, the player's other fields kept, the others with
 * their one face, a go key with its page, a shuffle or repeat key with
 * the state the player shows now, an album key with its media tag.
 */
import { describe, expect, it } from "vitest";
import type { PlayerFaceState } from "../services/streamdeck/deckKeyFaces";
import type { DeckKey } from "../services/streamdeck/deckLayout";
import { faceVariants, nativeKeyEntries, nowState, NATIVE_MEDIA_ACTIONS, NATIVE_PAGE_ACTIONS } from "../services/streamdeck/deckNativeKeys";

const BASE: PlayerFaceState = { phase: "live", playing: true, shuffle: true, repeat: "all", albumId: "a1" };

describe("faceVariants", () => {
    it("gives play/pause both faces, the rest of the player kept", () => {
        expect(faceVariants("media_toggle", BASE)).toEqual([
            { state: "paused", player: { ...BASE, playing: false } },
            { state: "playing", player: { ...BASE, playing: true } },
        ]);
    });

    it("gives shuffle on and off, repeat its three modes", () => {
        expect(faceVariants("media_shuffle", BASE).map((v) => [v.state, v.player.shuffle]))
            .toEqual([["off", false], ["on", true]]);
        expect(faceVariants("media_repeat", BASE).map((v) => [v.state, v.player.repeat]))
            .toEqual([["off", "off"], ["all", "all"], ["one", "one"]]);
    });

    it("gives a key whose face never changes its one default face", () => {
        for (const a of ["media_next", "media_previous", "media_volume_up", "media_volume_down"] as const) {
            expect(faceVariants(a, BASE)).toEqual([{ state: "default", player: BASE }]);
        }
    });

    it("stands for a missing player with a stopped one", () => {
        expect(faceVariants("media_next", null)[0].player)
            .toEqual({ phase: "empty", playing: false, shuffle: false, repeat: "off", albumId: null });
    });
});

describe("nativeKeyEntries", () => {
    const keys: (DeckKey | null)[] = [
        { action: "media_toggle" },
        null,
        { action: "media_album", album: { rootId: "r", relPath: "p", name: "A" } },
        { action: "page_next" },
        { action: "media_volume_up" },
        { action: "page_go", page: 2 },
        { action: "media_shuffle" },
        { action: "note_new" },
    ];

    it("gives every key but the empty ones, each face drawn for its state", () => {
        const entries = nativeKeyEntries(keys, BASE, (k, p) => `${k.action}:${p.playing}`);
        expect(entries.map((e) => [e.key, e.action])).toEqual([
            [0, "media_toggle"], [2, "media_album"], [3, "page_next"], [4, "media_volume_up"],
            [5, "page_go"], [6, "media_shuffle"], [7, "note_new"],
        ]);
        expect(entries[0].faces).toEqual({ paused: "media_toggle:false", playing: "media_toggle:true" });
        expect(entries[1].faces).toEqual({ default: "media_album:true" });
        expect(entries[3].faces).toEqual({ default: "media_volume_up:true" });
        expect(entries[6].faces).toEqual({ default: "note_new:true" });
    });

    it("gives a go key its page, a shuffle or repeat key the state it shows now", () => {
        const entries = nativeKeyEntries(keys, BASE, () => "f");
        expect(entries.find((e) => e.key === 5)?.page).toBe(2);
        expect(entries.find((e) => e.key === 3)?.page).toBeUndefined();
        expect(entries.find((e) => e.key === 6)?.now).toBe("on");
        expect(entries.find((e) => e.key === 0)?.now).toBeUndefined();
    });

    it("gives an album key the tag it resolves, none for an album not held", () => {
        const tagOf = (k: DeckKey) => (k.action === "media_album" ? "TAG" : "nope");
        const entries = nativeKeyEntries(keys, BASE, () => "f", tagOf);
        expect(entries.find((e) => e.key === 2)?.tag).toBe("TAG");
        expect(entries.find((e) => e.key === 0)?.tag).toBeUndefined();
        const missing = nativeKeyEntries(keys, BASE, () => "f", () => null);
        expect(missing.find((e) => e.key === 2)?.tag).toBeUndefined();
        expect(nativeKeyEntries(keys, BASE, () => "f").find((e) => e.key === 2)?.tag).toBeUndefined();
    });

    it("names the seven media actions and the three page keys the plugin runs", () => {
        expect([...NATIVE_MEDIA_ACTIONS].sort()).toEqual([
            "media_next", "media_previous", "media_repeat", "media_shuffle",
            "media_toggle", "media_volume_down", "media_volume_up",
        ]);
        expect([...NATIVE_PAGE_ACTIONS].sort()).toEqual(["page_go", "page_next", "page_previous"]);
    });
});

describe("nowState", () => {
    it("is the shuffle's or the repeat's state, nothing for the other keys", () => {
        expect(nowState("media_shuffle", BASE)).toBe("on");
        expect(nowState("media_shuffle", { ...BASE, shuffle: false })).toBe("off");
        expect(nowState("media_repeat", BASE)).toBe("all");
        expect(nowState("media_repeat", null)).toBe("off");
        expect(nowState("media_toggle", BASE)).toBeUndefined();
        expect(nowState("page_next", BASE)).toBeUndefined();
    });
});
