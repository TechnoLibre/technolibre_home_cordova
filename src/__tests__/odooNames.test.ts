import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
    ODOO_AUDIO_EXTENSIONS,
    ODOO_VIDEO_EXTENSIONS,
    nameKey,
    odooAcceptsName,
    odooKindOf,
    sendRefusal,
} from "../services/media/odoo/odooNames";

const KINDS = resolve(__dirname, "../../android/app/src/test/resources/media/odoo-media-kinds.json");

describe("odooNames", () => {
    it("the extensions equal the contract copy", () => {
        const kinds = JSON.parse(readFileSync(KINDS, "utf8")) as { audio: Record<string, unknown>; video: Record<string, unknown>; playlists: string[] };
        expect(Object.keys(kinds.audio).sort()).toEqual([...ODOO_AUDIO_EXTENSIONS].sort());
        expect(Object.keys(kinds.video).sort()).toEqual([...ODOO_VIDEO_EXTENSIONS].sort());
        for (const p of kinds.playlists) expect(odooKindOf(`x.${p}`)).toBeNull();
    });

    it("refused names", () => {
        for (const name of [" a.mp3", "a.mp3.", ".a.mp3", "a:b.mp3", "a\\b.mp3", "a/b.mp3", "a\u0001.mp3", "a\uD800.mp3",
            "é".repeat(119) + ".mp3", "é.mp3", ""]) {
            expect(odooAcceptsName(name), JSON.stringify(name)).toBe(false);
        }
        expect(odooAcceptsName("01 Intro.mp3")).toBe(true);
        expect(odooAcceptsName("é".repeat(118) + ".mp3")).toBe(true);
    });

    it("kind by extension only", () => {
        expect(odooKindOf("song")).toBeNull();
        expect(odooKindOf("x.M4B")).toBe("audio");
        expect(odooKindOf("x.webm")).toBe("video");
        expect(odooKindOf("x.m3u")).toBeNull();
    });

    it("sendRefusal order", () => {
        expect(sendRefusal("a:b.txt", 5_000_000_000)).toBe("bad_name");
        expect(sendRefusal("a.txt", 5_000_000_000)).toBe("not_media");
        expect(sendRefusal("a.mp3", 4_294_967_296)).toBe("too_large");
        expect(sendRefusal("a.mp3", 4_294_967_295)).toBeNull();
        expect(sendRefusal("a.mp3", null)).toBeNull();
    });

    it("nameKey folds case and NFC", () => {
        expect(nameKey("Song.MP3")).toBe("song.mp3");
        expect(nameKey("Éte.mp3")).toBe(nameKey("Éte.mp3"));
    });
});
