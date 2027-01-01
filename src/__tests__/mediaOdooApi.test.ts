import { describe, it, expect, vi } from "vitest";

import {
    MediaOdooApi,
    MediaOdooError,
    PairingRequiredError,
    MEDIA_ALBUM_MODEL,
    MEDIA_CODES,
    albumOf,
    mediaErrorOf,
    removalOf,
    trackOf,
} from "../services/media/odoo/mediaOdooApi";
import { OdooRpcError, type SyncCredentials } from "../services/odoo/odooRpcClient";

const KEYED: SyncCredentials = {
    odooUrl: "https://odoo.example.test",
    username: "alice",
    password: "",
    database: "db1",
    authMode: "apikey",
    key: { uid: 7, key: "k-invented", deviceUuid: "dev-1" },
};

const ALBUM = {
    id: 12, uuid: "u-12", name: "Live", owner: [5, "Alice Example"], is_owner: true,
    share_scope: "users", share_user_ids: [8, 9], recipient_right: "add", sync_mode: "on_demand",
    track_count: 2, total_size: 2097152.0, has_cover: false, write_date: "2026-12-20 10:00:00",
    deleted: false, follow: null,
};

function fake(answer: (model: string, method: string, args: unknown[]) => unknown) {
    const calls: Array<{ model: string; method: string; args: unknown[]; kwargs?: unknown }> = [];
    const rpc = {
        callKw: vi.fn(async (_c: SyncCredentials, model: string, method: string, args: unknown[] = []) => {
            calls.push({ model, method, args });
            return answer(model, method, args);
        }),
        nameSearch: vi.fn(async () => [{ id: 8, name: "Bob Example" }]),
    };
    return { rpc, calls };
}

describe("MediaOdooApi", () => {
    it("albums calls mobile_albums with the device uuid", async () => {
        const { rpc, calls } = fake(() => [ALBUM]);
        const albums = await new MediaOdooApi(rpc).albums(KEYED);
        expect(calls).toEqual([{ model: MEDIA_ALBUM_MODEL, method: "mobile_albums", args: ["dev-1"] }]);
        expect(albums[0].owner).toEqual({ id: 5, name: "Alice Example" });
        expect(albums[0].sharing).toEqual({ scope: "users", userIds: [8, 9], right: "add", mode: "on_demand" });
        expect(albums[0].totalSize).toBe(2097152);
        expect(albums[0].follow).toBeNull();
    });

    it("createAlbum sends the seven arguments in order", async () => {
        const { rpc, calls } = fake(() => ({ id: 12, uuid: "u-12" }));
        const made = await new MediaOdooApi(rpc).createAlbum(
            KEYED, "Live", { scope: "users", userIds: [8, 9], right: "add", mode: "on_demand" },
            "0f8fad5b-d9cb-469f-a165-70867728950e");
        expect(made).toEqual({ id: 12, uuid: "u-12" });
        expect(calls[0].method).toBe("mobile_album_create");
        expect(calls[0].args).toEqual(
            ["Live", "users", [8, 9], "add", "on_demand", "dev-1", "0f8fad5b-d9cb-469f-a165-70867728950e"]);
    });

    it("createAlbum retries busy once after a pause", async () => {
        vi.useFakeTimers();
        let n = 0;
        const { rpc, calls } = fake(() => {
            n++;
            if (n === 1) throw new OdooRpcError("busy", "odoo.exceptions.UserError", { code: "busy" });
            return { id: 12, uuid: "u-12" };
        });
        const p = new MediaOdooApi(rpc).createAlbum(KEYED, "Live",
            { scope: "devices", userIds: [], right: "read", mode: "on_demand" }, "c-1");
        await vi.advanceTimersByTimeAsync(2000);
        expect(await p).toEqual({ id: 12, uuid: "u-12" });
        expect(calls.length).toBe(2);
        vi.useRealTimers();
    });

    it("share sends the five arguments", async () => {
        const { rpc, calls } = fake(() => ALBUM);
        const album = await new MediaOdooApi(rpc).share(KEYED, 12,
            { scope: "company", userIds: [], right: "read", mode: "followed" });
        expect(calls[0]).toEqual({ model: MEDIA_ALBUM_MODEL, method: "mobile_share", args: [12, "company", [], "read", "followed"] });
        expect(album.id).toBe(12);
    });

    it("albumState asks every tombstone", async () => {
        const { rpc, calls } = fake(() => ({
            album: ALBUM,
            tracks: [{
                id: 41, name: "01 Intro.mp3", size: 1048576.0, sha256: "a".repeat(64), kind: "audio",
                mimetype: "audio/mpeg", duration: 0, title: false, artist: "Alice Example",
                added_by: [5, "Alice Example"], origin_device: false, write_date: "2026-12-20 10:00:00",
            }],
            removals: [{
                id: 3, name: "old.mp3", sha256: "b".repeat(64), removed_by: false,
                removed_at: "2026-12-19 10:00:00", propagate: true,
            }],
            removals_truncated: true,
            space: { used: 5.0, quota: 0 },
        }));
        const st = await new MediaOdooApi(rpc).albumState(KEYED, 12);
        expect(calls[0].args).toEqual([12, 0, "dev-1"]);
        expect(st.tracks[0]).toMatchObject({ size: 1048576, title: null, originDevice: null, duration: null, artist: "Alice Example" });
        expect(st.tracks[0].addedBy).toEqual({ id: 5, name: "Alice Example" });
        expect(st.removals[0]).toMatchObject({ id: 3, removedBy: null, propagate: true });
        expect(st.removalsTruncated).toBe(true);
        expect(st.space).toEqual({ used: 5, quota: 0 });
    });

    it("space calls mobile_space with no argument", async () => {
        const { rpc, calls } = fake(() => ({ used: 1, quota: 2 }));
        expect(await new MediaOdooApi(rpc).space(KEYED)).toEqual({ used: 1, quota: 2 });
        expect(calls[0]).toEqual({ model: MEDIA_ALBUM_MODEL, method: "mobile_space", args: [] });
    });

    it("searchUsers asks internal users only", async () => {
        const { rpc } = fake(() => null);
        expect(await new MediaOdooApi(rpc).searchUsers(KEYED, "ali")).toEqual([{ id: 8, name: "Bob Example" }]);
        expect(rpc.nameSearch).toHaveBeenCalledWith(KEYED, "res.users", "ali", { domain: [["share", "=", false]], limit: 20 });
    });

    it("a refused call carries its contract code", async () => {
        const { rpc } = fake(() => {
            throw new OdooRpcError("x", "odoo.exceptions.UserError", { code: "quota_exceeded", used: 3, quota: 2 });
        });
        const err = await new MediaOdooApi(rpc).space(KEYED).catch((e) => e);
        expect(err).toBeInstanceOf(MediaOdooError);
        expect(err.code).toBe("quota_exceeded");
    });

    it("mediaErrorOf reads the contract code and extra", () => {
        const e = mediaErrorOf(new OdooRpcError("x", "odoo.exceptions.UserError", { code: "quota_exceeded", used: 3, quota: 2 }));
        expect(e?.code).toBe("quota_exceeded");
        expect(e?.extra.used).toBe(3);
        expect(mediaErrorOf(new Error("plain"))).toBeNull();
        expect(mediaErrorOf(new OdooRpcError("x", null, { code: "not_a_code" }))).toBeNull();
        expect(MEDIA_CODES).toHaveLength(12);
    });

    it("a password-mode server is refused before any call", async () => {
        const { rpc, calls } = fake(() => []);
        const pw: SyncCredentials = { ...KEYED, authMode: "password", key: undefined, password: "p" };
        const api = new MediaOdooApi(rpc);
        for (const run of [() => api.albums(pw), () => api.space(pw), () => api.albumState(pw, 1), () => api.searchUsers(pw, "a")]) {
            await expect(run()).rejects.toBeInstanceOf(PairingRequiredError);
        }
        expect(calls).toEqual([]);
        expect(rpc.nameSearch).not.toHaveBeenCalled();
    });

    it("parsers map false to null and round sizes", () => {
        expect(albumOf({ ...ALBUM, total_size: 10.4, owner: false }).owner).toEqual({ id: 0, name: "" });
        expect(trackOf({ id: 1, name: "a.mp3", size: 2.6, sha256: "c", kind: "video", mimetype: false, duration: 12.5,
            title: "T", artist: false, added_by: false, origin_device: "Phone", write_date: "w" }))
            .toMatchObject({ size: 3, mimetype: null, duration: 12.5, artist: null, addedBy: null, originDevice: "Phone", kind: "video" });
        expect(removalOf({ id: 2, name: "n", sha256: "s", removed_by: [5, "Alice Example"], removed_at: "r", propagate: false }).removedBy)
            .toEqual({ id: 5, name: "Alice Example" });
    });
});
