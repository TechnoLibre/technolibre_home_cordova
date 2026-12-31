/**
 * The media keys the page hands to the plugin, which runs them itself
 * with the screen off and the deck kept lit: one entry per media key of
 * the page (not the album key), with a face rendered for each state the
 * key can show, the player's other fields kept.
 */
import { describe, expect, it } from "vitest";
import type { PlayerFaceState } from "../services/streamdeck/deckKeyFaces";
import type { DeckKey } from "../services/streamdeck/deckLayout";
import { faceVariants, nativeKeyEntries, NATIVE_MEDIA_ACTIONS } from "../services/streamdeck/deckNativeKeys";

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
    ];

    it("keeps the media keys only, the album key left to the page", () => {
        const entries = nativeKeyEntries(keys, BASE, (k, p) => `${k.action}:${p.playing}`);
        expect(entries.map((e) => [e.key, e.action])).toEqual([[0, "media_toggle"], [4, "media_volume_up"]]);
        expect(entries[0].faces).toEqual({ paused: "media_toggle:false", playing: "media_toggle:true" });
        expect(entries[1].faces).toEqual({ default: "media_volume_up:true" });
    });

    it("names the seven media actions the plugin runs", () => {
        expect([...NATIVE_MEDIA_ACTIONS].sort()).toEqual([
            "media_next", "media_previous", "media_repeat", "media_shuffle",
            "media_toggle", "media_volume_down", "media_volume_up",
        ]);
    });
});
