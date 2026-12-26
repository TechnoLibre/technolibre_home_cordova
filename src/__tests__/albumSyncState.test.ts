import { describe, it, expect } from "vitest";

import { compareAlbum, markRefused, summarize, type FileState, type LocalFile } from "../services/media/odoo/albumSyncState";
import type { RemoteRemoval, RemoteTrack } from "../services/media/odoo/mediaOdooApi";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

const local = (name: string, sha256: string | null, size: number | null = 10): LocalFile => ({
    name, uri: `content://doc/${name}`, size, mtime: 1, sha256,
});

const track = (name: string, sha256: string, size = 10): RemoteTrack => ({
    id: 1, name, size, sha256, kind: "audio", mimetype: "audio/mpeg", duration: null, title: null, artist: null,
    addedBy: null, originDevice: null, writeDate: "",
});

const removal = (name: string, sha256: string): RemoteRemoval => ({
    id: 1, name, sha256, removedBy: null, removedAt: "", propagate: true,
});

const state = (tracks: RemoteTrack[], removals: RemoteRemoval[] = [], removalsTruncated = false) =>
    ({ tracks, removals, removalsTruncated });

const statuses = (files: FileState[]) => files.map((f) => [f.local?.name ?? f.remote?.name, f.status]);

describe("compareAlbum", () => {
    it("equal hashes are synced, names compared without case", () => {
        const out = compareAlbum([local("Song.MP3", A)], state([track("song.mp3", A)]));
        expect(statuses(out)).toEqual([["Song.MP3", "synced"]]);
        expect(out[0].key).toBe("song.mp3");
    });

    it("the same name with another hash is a conflict", () => {
        expect(statuses(compareAlbum([local("a.mp3", A)], state([track("a.mp3", B)])))).toEqual([["a.mp3", "conflict"]]);
    });

    it("an unhashed file of the same size is unchecked, of another size a conflict", () => {
        const out = compareAlbum([local("a.mp3", null, 10), local("b.mp3", null, 11), local("c.mp3", null, null)],
            state([track("a.mp3", A, 10), track("b.mp3", B, 10), track("c.mp3", C, 10)]));
        expect(statuses(out)).toEqual([["a.mp3", "unchecked"], ["b.mp3", "conflict"], ["c.mp3", "unchecked"]]);
    });

    it("a local file whose hash has a tombstone is removed_in_odoo, not to_send", () => {
        const out = compareAlbum([local("x.mp3", A)], state([], [removal("other name.mp3", A)]));
        expect(statuses(out)).toEqual([["x.mp3", "removed_in_odoo"]]);
        expect(out[0].removal?.name).toBe("other name.mp3");
    });

    it("an unhashed file named like a tombstone is unchecked", () => {
        const out = compareAlbum([local("X.mp3", null), local("y.mp3", null)], state([], [removal("x.mp3", A)]));
        expect(statuses(out)).toEqual([["X.mp3", "unchecked"], ["y.mp3", "to_send"]]);
    });

    it("truncated tombstones infer nothing", () => {
        expect(statuses(compareAlbum([local("x.mp3", A)], state([], [], true)))).toEqual([["x.mp3", "to_send"]]);
    });

    it("remote only is to_download, with its bytes in downloadBytes", () => {
        const out = compareAlbum([], state([track("t.flac", A, 300)]));
        expect(statuses(out)).toEqual([["t.flac", "to_download"]]);
        expect(summarize(out, { linked: true, hasLocal: true, gone: null }).downloadBytes).toBe(300);
    });

    it("a file here only that Odoo never takes is refused, with its reason", () => {
        const big = 4_294_967_296;
        const out = compareAlbum([local("b:c.mp3", A), local("notes.txt", null), local("big.mkv", null, big), local("ok.mp3", null)],
            state([], [removal("b:c.mp3", A)]));
        expect(statuses(out)).toEqual([["b:c.mp3", "refused"], ["big.mkv", "refused"], ["notes.txt", "refused"], ["ok.mp3", "to_send"]]);
        expect(out.map((f) => f.refusal)).toEqual(["bad_name", "too_large", "not_media", null]);
    });

    it("files come in natural order", () => {
        const out = compareAlbum([local("Track 10.mp3", A), local("Track 2.mp3", B)], state([track("Track 1.mp3", C)]));
        expect(out.map((f) => f.local?.name ?? f.remote?.name)).toEqual(["Track 1.mp3", "Track 2.mp3", "Track 10.mp3"]);
    });
});

describe("summarize", () => {
    const f = (status: FileState["status"], size = 5): FileState => ({
        key: `${status}${size}`, status, local: local("l", null, size), remote: track("r", A, size * 2), removal: null,
        refusal: status === "refused" ? "bad_name" : null,
    });
    const on = { linked: true, hasLocal: true, gone: null };

    it("follows the label precedence", () => {
        expect(summarize([f("conflict")], { ...on, gone: "deleted" }).label).toBe("deleted_in_odoo");
        expect(summarize([f("synced")], { ...on, gone: "unshared" }).label).toBe("unshared");
        expect(summarize([f("to_send")], { ...on, linked: false }).label).toBe("not_on_odoo");
        expect(summarize([f("to_download")], { ...on, hasLocal: false }).label).toBe("only_on_odoo");
        expect(summarize([f("conflict"), f("unchecked")], on).label).toBe("conflicts");
        expect(summarize([f("unchecked"), f("to_send")], on).label).toBe("unchecked");
        expect(summarize([f("synced"), f("synced", 6)], on).label).toBe("up_to_date");
        expect(summarize([], on).label).toBe("up_to_date");
        expect(summarize([f("synced"), f("to_send")], on).label).toBe("added_here");
        expect(summarize([f("to_download")], on).label).toBe("newer_on_odoo");
        expect(summarize([f("removed_in_odoo")], on).label).toBe("removed_in_odoo");
        expect(summarize([f("to_send"), f("to_download")], on).label).toBe("mixed");
        expect(summarize([f("to_send"), f("removed_in_odoo")], on).label).toBe("mixed");
        expect(summarize([f("synced"), f("refused")], on).label).toBe("up_to_date");
    });

    it("counts and sums the bytes to move", () => {
        const s = summarize([f("to_send", 5), f("to_send", 7), f("to_download", 3), f("synced"), f("removed_in_odoo"),
            f("refused", 9)], on);
        expect(s).toEqual({
            label: "mixed", synced: 1, toSend: 2, toDownload: 1, conflicts: 0, removedInOdoo: 1, unchecked: 0,
            refused: 1, sendBytes: 12, downloadBytes: 6,
        });
    });
});

describe("markRefused", () => {
    it("a file Odoo skipped is refused while its size and mtime are unchanged", () => {
        const files = compareAlbum([local("A.mp3", A), local("b.mp3", B), local("c.mp3", C)], state([track("c.mp3", C)]));
        const out = markRefused(files, [
            { name: "a.mp3", size: 10, mtime: 1, reason: "not_media" },
            { name: "b.mp3", size: 11, mtime: 1, reason: "name_taken" },
            { name: "c.mp3", size: 10, mtime: 1, reason: "not_media" },
        ]);
        expect(statuses(out)).toEqual([["A.mp3", "refused"], ["b.mp3", "to_send"], ["c.mp3", "synced"]]);
        expect(out[0].refusal).toBe("not_media");
        expect(markRefused(files, [])).toBe(files);
    });
});
