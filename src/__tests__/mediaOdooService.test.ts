// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

import type { Application } from "../models/application";
import type { MediaAlbum, MediaRoot, MediaTrack } from "../services/media/mediaLibraryStore";
import { albumIdOf } from "../services/media/mediaIds";
import { MediaOdooService, SharingNotAppliedError, SharingNotConfirmedError, sameSharing, type MediaOdooDeps, type ServerAlbum } from "../services/media/odoo/mediaOdooService";
import { PairingRequiredError, type AlbumStateAnswer, type RemoteAlbum, type Sharing } from "../services/media/odoo/mediaOdooApi";
import type { FileHash, FileRefusal, RemoteLink } from "../services/media/odoo/mediaRemoteStore";
import type { ServerCapability } from "../services/databaseService";
import { InsecureHttpError, ALLOW_HTTP_KEY } from "../services/odoo/httpPolicy";
import { ServerUnreachableError, type SyncCredentials } from "../services/odoo/odooRpcClient";
import type { MediaSyncPluginApi, ServerKey, TransferJobInfo } from "../plugins/mediaSyncPlugin";

const SHA = (c: string) => c.repeat(64);
const S1 = "https://odoo.example.test|alice|db1";

function app(over: Partial<Application> = {}): Application {
    return {
        url: "https://odoo.example.test", username: "alice", password: "", database: "db1", odooVersion: "18.0",
        autoSync: false, pollIntervalMinutes: 5, ntfyUrl: "", ntfyTopic: "", ntfyToken: "",
        authMode: "apikey", uid: 7, apiKey: "k-invented", keyExpiry: "2099-01-01T00:00:00Z",
        reconfirmDeadline: "2099-01-01T00:00:00Z", deviceUuid: "dev-1", deviceName: "Phone", keyState: "", ...over,
    };
}

const CAP: ServerCapability = {
    configId: S1, model: "erplibre.media.album", exists: true, canRead: true, canCreate: true, canWrite: true,
    hasActivities: false, hasChatter: false, fields: {}, odooVersion: 18, probedAt: "", error: null,
};

const ALBUM: MediaAlbum = {
    id: "a1", rootId: "r1", relPath: "Live", name: "Live", trackCount: 2, audioCount: 2, videoCount: 0, durationMs: 0,
    artist: null, coverUri: null, signature: "", searchText: "", updatedAt: "",
};
const ROOT: MediaRoot = {
    id: "r1", kind: "saf", uri: "content://tree/root", name: "Music", writable: true, addedAt: "", scannedAt: null, scanError: null,
};

function trackOf(fileName: string, size: number | null = 10, over: Partial<MediaTrack> = {}): MediaTrack {
    return {
        albumId: "a1", fileName, rootId: "r1", uri: `content://tree/root/document/${fileName}`, kind: "audio", mime: "audio/mpeg",
        size, lastModified: 100, durationMs: 61_500, title: "T " + fileName, artist: null, album: null, tags: "done", ...over,
    };
}

function remote(id: number, over: Partial<RemoteAlbum> = {}): RemoteAlbum {
    return {
        id, uuid: `u-${id}`, name: "Live", owner: { id: 5, name: "Alice Example" }, isOwner: true,
        sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" }, trackCount: 0, totalSize: 0,
        hasCover: false, writeDate: "w", deleted: false, follow: null, ...over,
    };
}

/** remote as server S1 listed it. */
function served(r: RemoteAlbum, server = S1): ServerAlbum {
    return { ...r, server };
}

function emptyState(id: number): AlbumStateAnswer {
    return { album: remote(id), tracks: [], removals: [], removalsTruncated: false, space: { used: 0, quota: 0 } };
}

class FakeStore {
    links: RemoteLink[] = [];
    hashes: FileHash[] = [];
    refusals: FileRefusal[] = [];
    async linksOfAlbum(albumId: string) { return this.links.filter((l) => l.albumId === albumId); }
    async linkOf(server: string, remoteId: number) { return this.links.find((l) => l.server === server && l.remoteId === remoteId) ?? null; }
    async linksOfServer(server: string) { return this.links.filter((l) => l.server === server); }
    async putLink(l: RemoteLink) { this.links = [...this.links.filter((x) => x.id !== l.id), { ...l }]; }
    async setRemote(id: string, remoteId: number, remoteUuid: string) { this.patch(id, { remoteId, remoteUuid }); }
    async attachLocal(id: string, albumId: string, rootId: string, relPath: string) { this.patch(id, { albumId, rootId, relPath }); }
    async setLastState() {}
    async setSharing(id: string, name: string, isOwner: boolean, sharing: Sharing, sharingUnconfirmed: boolean) {
        this.patch(id, { name, isOwner, sharing, sharingUnconfirmed });
    }
    async markGone(server: string, present: RemoteAlbum[]) {
        for (const l of this.links) {
            if (l.server !== server || l.remoteId === null) continue;
            const a = present.find((p) => p.id === l.remoteId);
            l.gone = !a ? "unshared" : a.deleted ? "deleted" : null;
        }
    }
    async deleteLink(id: string) { this.links = this.links.filter((l) => l.id !== id); }
    async hashesOf(albumId: string) { return new Map(this.hashes.filter((h) => h.albumId === albumId).map((h) => [h.fileName, h])); }
    async putHash(h: FileHash) { this.hashes = [...this.hashes.filter((x) => !(x.albumId === h.albumId && x.fileName === h.fileName)), h]; }
    async refusalsOf(server: string, albumId: string) { return this.refusals.filter((r) => r.server === server && r.albumId === albumId); }
    async putRefusal(r: FileRefusal) { await this.dropRefusal(r.server, r.albumId, r.fileName); this.refusals.push({ ...r }); }
    async dropRefusal(server: string, albumId: string, fileName: string) {
        this.refusals = this.refusals.filter((r) => !(r.server === server && r.albumId === albumId && r.fileName === fileName));
    }
    private patch(id: string, p: Partial<RemoteLink>) { this.links = this.links.map((l) => (l.id === id ? { ...l, ...p } : l)); }
}

function job(over: Partial<TransferJobInfo>): TransferJobInfo {
    return {
        id: "j1", batchId: "b1", direction: "up", server: S1, albumId: 12, albumName: "Live", localAlbumId: "a1",
        name: "01.mp3", uri: null, size: 10, mtime: 100, confirmed: 0, state: "interrupted", reason: null, trackId: null,
        savedName: null, relPath: null, sha256: null, upload: null, processed: false, extra: null, updatedAt: 0, ...over,
    };
}

function setup(opts: { apps?: Application[]; tracks?: MediaTrack[] } = {}) {
    const apps = opts.apps ?? [app()];
    const store = new FakeStore();
    const calls: string[] = [];
    const api = {
        albums: vi.fn(async () => [] as RemoteAlbum[]),
        createAlbum: vi.fn(async (_c: SyncCredentials, _n: string, _s: Sharing, _u: string) => ({ id: 12, uuid: "u-12" })),
        share: vi.fn(async (_c: SyncCredentials, id: number, sharing: Sharing) => remote(id, { sharing })),
        albumState: vi.fn(async (_c: SyncCredentials, id: number) => emptyState(id)),
        space: vi.fn(async () => ({ used: 1, quota: 0 })),
        searchUsers: vi.fn(async () => []),
    };
    const keys = {
        fresh: vi.fn(async (c: SyncCredentials, _o: { refused?: boolean }) => ({ ...c, key: { uid: 7, key: apps[0]?.apiKey ?? "k", deviceUuid: "dev-1" } }) as SyncCredentials | null),
    };
    let jobs: TransferJobInfo[] = [];
    const listeners = new Map<string, (e: unknown) => void>();
    const plugin = {
        available: vi.fn(async () => ({ available: true })),
        setStrings: vi.fn(async () => {}),
        setServer: vi.fn(async (_k: ServerKey) => { calls.push("setServer"); }),
        forgetServer: vi.fn(async () => {}),
        enqueueUpload: vi.fn(async (o: { files: unknown[] }) => { calls.push("enqueueUpload"); return { jobIds: o.files.map((_, i) => `j${i}`), started: true }; }),
        enqueueDownload: vi.fn(async () => ({ jobIds: [], started: true })),
        jobs: vi.fn(async (o?: { batchId?: string }) => ({ jobs: jobs.filter((j) => !o?.batchId || j.batchId === o.batchId) })),
        pause: vi.fn(async () => {}),
        resume: vi.fn(async (_o: { server?: string; automatic?: boolean }) => {}),
        cancel: vi.fn(async () => {}),
        retry: vi.fn(async () => {}),
        clearFinished: vi.fn(async () => {}),
        markProcessed: vi.fn(async () => {}),
        hashFiles: vi.fn(async (o: { files: Array<{ uri: string }> }) => ({ hashes: o.files.map((f) => ({ uri: f.uri, sha256: SHA("e"), error: null })) })),
        cancelHash: vi.fn(async () => {}),
        deleteLocal: vi.fn(async () => {}),
        addListener: vi.fn(async (name: string, fn: (e: unknown) => void) => { listeners.set(name, fn); return { remove: async () => {} }; }),
    };
    const tracks = opts.tracks ?? [trackOf("01.mp3"), trackOf("02.mp3")];
    const roots: MediaRoot[] = [ROOT, { ...ROOT, id: "r2", name: "Card", writable: false }, { ...ROOT, id: "ms", kind: "mediastore", name: "Phone", writable: false }];
    const library = {
        getAlbum: vi.fn(async (id: string) => (id === "a1" ? ALBUM : id === ALBUM2.id ? ALBUM2 : null)),
        listTracks: vi.fn(async (id: string) => (id === "a1" ? tracks : [])),
        getRoot: vi.fn(async (id: string) => roots.find((r) => r.id === id) ?? null),
        listRoots: vi.fn(async () => roots),
        rootAlbums: vi.fn(async (rootId: string) => (rootId === "r1" ? [ALBUM, ALBUM2] : rootId === "r2" ? [{ ...ALBUM, id: "a9", rootId: "r2" }] : [])),
    };
    const rescan = vi.fn(async () => ({}));
    let n = 0;
    const deps: MediaOdooDeps = {
        apps: { getApps: async () => apps },
        api: api as unknown as MediaOdooDeps["api"],
        capabilities: { ensure: async () => CAP },
        keys,
        store: store as unknown as MediaOdooDeps["store"],
        library,
        rescan,
        plugin: plugin as unknown as MediaSyncPluginApi,
        available: () => true,
        online: () => true,
        uuid: () => `00000000-0000-4000-8000-00000000000${++n}`,
    };
    const svc = new MediaOdooService(deps);
    return { svc, api, keys, plugin, store, library, rescan, calls, listeners, setJobs: (j: TransferJobInfo[]) => { jobs = j; } };
}

const ALBUM2: MediaAlbum = { ...ALBUM, id: "a2", relPath: "Live (2)", name: "Live (2)" };

beforeEach(() => localStorage.clear());

describe("MediaOdooService send", () => {
    it("send on a new album creates it with a client uuid, then enqueues", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        const order: string[] = [];
        const put = t.store.putLink.bind(t.store);
        t.store.putLink = async (l) => { order.push(`put:${l.remoteId}`); await put(l); };
        t.api.createAlbum.mockImplementation(async (_c, _n, _s, u) => { order.push(`create:${u}`); return { id: 12, uuid: "u-12" }; });
        const { batchId, plan } = await t.svc.send("a1", server, { sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" } });
        const linkId = t.store.links[0].id;
        expect(order).toEqual(["put:null", `create:${linkId}`]);
        expect(t.store.links[0]).toMatchObject({ remoteId: 12, remoteUuid: "u-12", albumId: "a1" });
        expect(t.calls).toEqual(["setServer", "enqueueUpload"]);
        const up = t.plugin.enqueueUpload.mock.calls[0][0] as unknown as { batchId: string; albumId: number; localAlbumId: string; server: string; files: Array<{ name: string; meta: unknown; size: number | null }> };
        expect(up).toMatchObject({ batchId, albumId: 12, localAlbumId: "a1", server: S1 });
        expect(up.files.map((f) => f.name)).toEqual(["01.mp3", "02.mp3"]);
        expect(up.files[0].meta).toEqual({ title: "T 01.mp3", duration: 61.5 });
        expect(plan.bytes).toBe(20);
    });

    it("a create cut short is retried with the same client uuid", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        t.api.createAlbum.mockRejectedValueOnce(new ServerUnreachableError("cut"));
        const sharing: Sharing = { scope: "devices", userIds: [], right: "read", mode: "on_demand" };
        await expect(t.svc.send("a1", server, { sharing })).rejects.toBeInstanceOf(ServerUnreachableError);
        const first = t.api.createAlbum.mock.calls[0][3];
        await t.svc.send("a1", server, { sharing });
        expect(t.api.createAlbum.mock.calls[1][3]).toBe(first);
        expect(t.store.links).toHaveLength(1);
    });

    it("a deleted remote album gets a new link", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.store.putLink({
            id: "old", server: S1, remoteId: 3, remoteUuid: "u-3", albumId: "a1", rootId: "r1", relPath: "Live", name: "Live",
            isOwner: true, sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" }, lastState: null,
            remoteWriteDate: null, lastRemovalId: 0, gone: "deleted", sharingUnconfirmed: false, updatedAt: "",
        });
        t.api.albums.mockResolvedValue([remote(3, { deleted: true })]);
        await t.svc.send("a1", server, { sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" } });
        expect(t.api.createAlbum.mock.calls[0][3]).not.toBe("old");
        expect(t.store.links.map((l) => l.id)).not.toContain("old");
    });

    it("offers the remote album of the same name before creating one", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        t.api.albums.mockResolvedValue([remote(40, { name: "LIVE" }), remote(41, { name: "Live", isOwner: false })]);
        const view = await t.svc.view("a1", server);
        expect(view.sameName?.id).toBe(40);
        await t.svc.send("a1", server, { linkTo: 40 });
        expect(t.api.createAlbum).not.toHaveBeenCalled();
        expect(t.store.links[0]).toMatchObject({ remoteId: 40, albumId: "a1" });
        expect((t.plugin.enqueueUpload.mock.calls[0][0] as unknown as { albumId: number }).albumId).toBe(40);
    });

    it("planSend skips refused names, conflicts and tombstones unless resent", async () => {
        const t = setup({ tracks: [trackOf("a.mp3"), trackOf("b:c.mp3"), trackOf("d.mp3"), trackOf("e.mp3", null), trackOf("notes.txt")] });
        const [server] = await t.svc.servers();
        await t.store.putHash({ albumId: "a1", fileName: "a.mp3", rootId: "r1", size: 10, mtime: 100, sha256: SHA("a"), hashedAt: "" });
        await t.store.putHash({ albumId: "a1", fileName: "d.mp3", rootId: "r1", size: 10, mtime: 100, sha256: SHA("d"), hashedAt: "" });
        await t.store.putLink({
            id: "l1", server: S1, remoteId: 12, remoteUuid: "u-12", albumId: "a1", rootId: "r1", relPath: "Live", name: "Live",
            isOwner: true, sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" }, lastState: null,
            remoteWriteDate: null, lastRemovalId: 0, gone: null, sharingUnconfirmed: false, updatedAt: "",
        });
        t.api.albums.mockResolvedValue([remote(12)]);
        t.api.albumState.mockResolvedValue({
            ...emptyState(12),
            tracks: [{ id: 1, name: "d.mp3", size: 10, sha256: SHA("f"), kind: "audio", mimetype: null, duration: null, title: null, artist: null, addedBy: null, originDevice: null, writeDate: "" }],
            removals: [{ id: 1, name: "a.mp3", sha256: SHA("a"), removedBy: null, removedAt: "", propagate: true }],
        });
        const view = await t.svc.view("a1", server);
        const plan = t.svc.planSend(view);
        expect(plan.files.map((f) => f.name)).toEqual(["e.mp3"]);
        expect(plan.files[0]).toMatchObject({ size: null, sha256: null });
        expect(plan.skipped).toEqual([
            { name: "a.mp3", reason: "removed_in_odoo" },
            { name: "b:c.mp3", reason: "bad_name" },
            { name: "d.mp3", reason: "conflict" },
            { name: "notes.txt", reason: "not_media" },
        ]);
        expect(t.svc.planSend(view, ["A.mp3"]).files.map((f) => f.name)).toEqual(["a.mp3", "e.mp3"]);
        expect(t.svc.planSend(view, ["A.mp3"]).files[0].sha256).toBe(SHA("a"));
    });

    it("a password server answers needs_pairing everywhere", async () => {
        const t = setup({ apps: [app({ authMode: "password", password: "p", apiKey: "" })] });
        const [server] = await t.svc.servers();
        expect(server.state).toBe("needs_pairing");
        const sharing: Sharing = { scope: "devices", userIds: [], right: "read", mode: "on_demand" };
        await expect(t.svc.view("a1", server)).rejects.toBeInstanceOf(PairingRequiredError);
        await expect(t.svc.send("a1", server, { sharing })).rejects.toBeInstanceOf(PairingRequiredError);
        const l = { id: "l", server: S1, remoteId: 1, remoteUuid: "u", albumId: "a1", rootId: "r1", relPath: "", name: "", isOwner: true, sharing, lastState: null, remoteWriteDate: null, lastRemovalId: 0, gone: null, sharingUnconfirmed: false, updatedAt: "" };
        await expect(t.svc.share(server, l, sharing)).rejects.toBeInstanceOf(PairingRequiredError);
        expect(t.api.albums).not.toHaveBeenCalled();
        expect(t.api.share).not.toHaveBeenCalled();
        expect(t.plugin.setServer).not.toHaveBeenCalled();
    });

    it("view marks albums gone", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.store.putLink({
            id: "l1", server: S1, remoteId: 12, remoteUuid: "u-12", albumId: "a1", rootId: "r1", relPath: "Live", name: "Live",
            isOwner: true, sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" }, lastState: null,
            remoteWriteDate: null, lastRemovalId: 0, gone: null, sharingUnconfirmed: false, updatedAt: "",
        });
        const view = await t.svc.view("a1", server);
        expect(view.link?.gone).toBe("unshared");
        expect(view.summary.label).toBe("unshared");
        expect(t.api.albumState).not.toHaveBeenCalled();
    });

    it("searches users and deletes a local file through the plugin", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.svc.searchUsers(server, "ali");
        expect(t.api.searchUsers).toHaveBeenCalledWith(server.creds, "ali");
        await t.svc.deleteLocal("content://tree/root/document/x.mp3");
        expect(t.plugin.deleteLocal).toHaveBeenCalledWith({ uri: "content://tree/root/document/x.mp3" });
    });

    it("share stores the sharing the server answered", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        const sharing: Sharing = { scope: "users", userIds: [8], right: "add", mode: "followed" };
        const l = { id: "l1", server: S1, remoteId: 12, remoteUuid: "u", albumId: "a1", rootId: "r1", relPath: "Live", name: "Live", isOwner: true, sharing: { scope: "devices" as const, userIds: [], right: "read" as const, mode: "on_demand" as const }, lastState: null, remoteWriteDate: null, lastRemovalId: 0, gone: null, sharingUnconfirmed: false, updatedAt: "" };
        await t.store.putLink(l);
        const out = await t.svc.share(server, l, sharing);
        expect(t.api.share).toHaveBeenCalledWith(expect.anything(), 12, sharing);
        expect(out.sharing).toEqual(sharing);
    });
});

const USERS: Sharing = { scope: "users", userIds: [9, 8], right: "add", mode: "on_demand" };
const COMPANY: Sharing = { scope: "company", userIds: [], right: "read", mode: "on_demand" };

function linkOf(over: Partial<RemoteLink> = {}): RemoteLink {
    return {
        id: "l1", server: S1, remoteId: 12, remoteUuid: "u-12", albumId: "a1", rootId: "r1", relPath: "Live", name: "Live",
        isOwner: true, sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" }, lastState: null,
        remoteWriteDate: null, lastRemovalId: 0, gone: null, sharingUnconfirmed: false, updatedAt: "", ...over,
    };
}

describe("MediaOdooService sharing on send", () => {
    it("sameSharing compares the users as a set, the right outside my devices only", () => {
        expect(sameSharing(USERS, { ...USERS, userIds: [8, 9] })).toBe(true);
        expect(sameSharing(USERS, { ...USERS, userIds: [8] })).toBe(false);
        expect(sameSharing(USERS, { ...USERS, right: "read" })).toBe(false);
        expect(sameSharing({ scope: "devices", userIds: [], right: "add", mode: "on_demand" }, { scope: "devices", userIds: [], right: "read", mode: "on_demand" })).toBe(true);
        expect(sameSharing(COMPANY, { ...COMPANY, mode: "followed" })).toBe(false);
    });

    it("a create answered by an existing album with other sharing applies the chosen one before uploading", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        t.api.albums.mockResolvedValue([remote(12, { sharing: COMPANY })]);
        let held = COMPANY;
        t.api.albumState.mockImplementation(async () => ({ ...emptyState(12), album: remote(12, { sharing: held }) }));
        const order: string[] = [];
        t.api.share.mockImplementation(async (_c, id, sharing) => { order.push("share"); held = sharing; return remote(id, { sharing }); });
        t.plugin.enqueueUpload.mockImplementation(async (o: { files: unknown[] }) => { order.push("enqueue"); return { jobIds: o.files.map((_, i) => `j${i}`), started: true }; });
        await t.svc.send("a1", server, { sharing: USERS });
        expect(t.api.share).toHaveBeenCalledWith(server.creds, 12, USERS);
        expect(order).toEqual(["share", "enqueue"]);
        expect(t.store.links[0].sharing).toEqual(USERS);
    });

    it("the same sharing already on the album is not sent again", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        t.api.albums.mockResolvedValue([remote(12, { sharing: { ...USERS, userIds: [8, 9] } })]);
        t.api.albumState.mockResolvedValue({ ...emptyState(12), album: remote(12, { sharing: { ...USERS, userIds: [8, 9] } }) });
        await t.svc.send("a1", server, { sharing: USERS });
        expect(t.api.share).not.toHaveBeenCalled();
        expect(t.plugin.enqueueUpload).toHaveBeenCalledTimes(1);
    });

    it("a sharing the server does not keep, or refuses, stops the send before any upload", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        t.api.albums.mockResolvedValue([remote(12, { sharing: COMPANY })]);
        t.api.albumState.mockResolvedValue({ ...emptyState(12), album: remote(12, { sharing: COMPANY }) });
        t.api.share.mockImplementationOnce(async (_c, id) => remote(id, { sharing: COMPANY }));
        await expect(t.svc.send("a1", server, { sharing: USERS })).rejects.toBeInstanceOf(SharingNotAppliedError);
        t.api.share.mockRejectedValueOnce(new ServerUnreachableError("cut"));
        await expect(t.svc.send("a1", server, { sharing: USERS })).rejects.toBeInstanceOf(ServerUnreachableError);
        expect(t.plugin.enqueueUpload).not.toHaveBeenCalled();
        expect(t.plugin.setServer).not.toHaveBeenCalled();
    });

    it("a retried create whose sharing fails to apply keeps the album unlinked, so the next send asks again", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        const sharing: Sharing = { ...USERS };
        // The first try created the album with the company; its answer was lost
        t.api.createAlbum.mockRejectedValueOnce(new ServerUnreachableError("cut"));
        await expect(t.svc.send("a1", server, { sharing })).rejects.toBeInstanceOf(ServerUnreachableError);
        const uuid = t.store.links[0].id;
        t.api.albums.mockResolvedValue([remote(12, { sharing: COMPANY })]);
        t.api.albumState.mockResolvedValue({ ...emptyState(12), album: remote(12, { sharing: COMPANY }) });
        const failures = [
            new ServerUnreachableError("cut"),
            Object.assign(new Error("bad"), { code: "bad_request" }),
        ];
        for (const err of failures) {
            t.api.share.mockRejectedValueOnce(err);
            await expect(t.svc.send("a1", server, { sharing })).rejects.toBe(err);
            expect(t.store.links).toEqual([expect.objectContaining({ id: uuid, remoteId: null, remoteUuid: null })]);
        }
        t.api.share.mockImplementationOnce(async (_c, id) => remote(id, { sharing: COMPANY }));
        await expect(t.svc.send("a1", server, { sharing })).rejects.toBeInstanceOf(SharingNotAppliedError);
        expect(t.store.links).toEqual([expect.objectContaining({ id: uuid, remoteId: null })]);
        const v = await t.svc.view("a1", server);
        expect(v.link?.remoteId).toBeNull();
        expect(v.state).toBeNull();
        expect(t.plugin.enqueueUpload).not.toHaveBeenCalled();
        expect(t.api.createAlbum.mock.calls.every((c) => c[3] === uuid)).toBe(true);
        t.api.albumState.mockResolvedValue({ ...emptyState(12), album: remote(12, { sharing }) });
        await t.svc.send("a1", server, { sharing });
        expect(t.store.links).toEqual([expect.objectContaining({ id: uuid, remoteId: 12, sharing })]);
        expect(t.plugin.enqueueUpload).toHaveBeenCalledTimes(1);
    });

    it("an album of the same name shared with the company is not linked when its new sharing fails", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        t.api.albums.mockResolvedValue([remote(40, { sharing: COMPANY })]);
        t.api.albumState.mockResolvedValue({ ...emptyState(40), album: remote(40, { sharing: COMPANY }) });
        t.api.share.mockRejectedValueOnce(new ServerUnreachableError("cut"));
        await expect(t.svc.send("a1", server, { linkTo: 40, sharing: USERS })).rejects.toBeInstanceOf(ServerUnreachableError);
        t.api.share.mockImplementationOnce(async (_c, id) => remote(id, { sharing: COMPANY }));
        await expect(t.svc.send("a1", server, { linkTo: 40, sharing: USERS })).rejects.toBeInstanceOf(SharingNotAppliedError);
        expect(t.store.links).toEqual([]);
        const v = await t.svc.view("a1", server);
        expect(v.link).toBeNull();
        expect(v.sameName?.id).toBe(40);
        expect(t.plugin.enqueueUpload).not.toHaveBeenCalled();
        expect(t.plugin.setServer).not.toHaveBeenCalled();
    });

    it("a choice of another remote album than the one linked is refused, and a sharing chosen for the linked one applied", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.store.putLink(linkOf());
        t.api.albums.mockResolvedValue([remote(12), remote(40, { sharing: COMPANY })]);
        await expect(t.svc.send("a1", server, { linkTo: 40, sharing: COMPANY })).rejects.toThrow("media: album linked to another remote album");
        expect(t.api.share).not.toHaveBeenCalled();
        t.api.share.mockImplementationOnce(async (_c, id) => remote(id, { sharing: COMPANY }));
        await expect(t.svc.send("a1", server, { sharing: USERS })).rejects.toBeInstanceOf(SharingNotAppliedError);
        expect(t.api.share).toHaveBeenCalledWith(server.creds, 12, USERS);
        expect(t.plugin.enqueueUpload).not.toHaveBeenCalled();
    });

    it("an album of the same name shared beyond my devices needs its sharing confirmed", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        t.api.albums.mockResolvedValue([remote(40, { sharing: COMPANY })]);
        t.api.albumState.mockResolvedValue({ ...emptyState(40), album: remote(40, { sharing: COMPANY }) });
        await expect(t.svc.send("a1", server, { linkTo: 40 })).rejects.toBeInstanceOf(SharingNotConfirmedError);
        expect(t.store.links).toEqual([]);
        expect(t.plugin.enqueueUpload).not.toHaveBeenCalled();
        await t.svc.send("a1", server, { linkTo: 40, sharing: COMPANY });
        expect(t.api.share).not.toHaveBeenCalled();
        expect(t.plugin.enqueueUpload).toHaveBeenCalledTimes(1);
    });

    it("a confirmed change of an album of the same name is applied before uploading", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        t.api.albums.mockResolvedValue([remote(40, { sharing: COMPANY })]);
        // The state the send's view reads is the album once shared as chosen
        t.api.albumState.mockResolvedValue({ ...emptyState(40), album: remote(40, { sharing: USERS }) });
        await t.svc.send("a1", server, { linkTo: 40, sharing: USERS });
        expect(t.api.share).toHaveBeenCalledWith(server.creds, 40, USERS);
        expect(t.plugin.enqueueUpload).toHaveBeenCalledTimes(1);
    });

    it("a link whose sharing is unconfirmed takes files only once a sharing is chosen, which confirms it", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.store.putLink(linkOf({ sharing: COMPANY, sharingUnconfirmed: true }));
        t.api.albums.mockResolvedValue([remote(12, { sharing: COMPANY })]);
        t.api.albumState.mockResolvedValue({ ...emptyState(12), album: remote(12, { sharing: COMPANY }) });
        await expect(t.svc.send("a1", server, { link: linkOf({ sharing: COMPANY }) })).rejects.toBeInstanceOf(SharingNotConfirmedError);
        await expect(t.svc.send("a1", server, { linkTo: 12 })).rejects.toBeInstanceOf(SharingNotConfirmedError);
        expect(t.plugin.enqueueUpload).not.toHaveBeenCalled();
        await t.svc.send("a1", server, { linkTo: 12, sharing: COMPANY });
        expect(t.api.share).not.toHaveBeenCalled();
        expect(t.store.links[0].sharingUnconfirmed).toBe(false);
        expect(t.plugin.enqueueUpload).toHaveBeenCalledTimes(1);
        await t.svc.send("a1", server, { link: t.store.links[0] });
        expect(t.plugin.enqueueUpload).toHaveBeenCalledTimes(2);
    });

    it("a share of a link whose sharing is unconfirmed confirms it", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.store.putLink(linkOf({ sharing: COMPANY, sharingUnconfirmed: true }));
        const out = await t.svc.share(server, t.store.links[0], USERS);
        expect(out.sharingUnconfirmed).toBe(false);
        expect(t.store.links[0]).toMatchObject({ sharing: USERS, sharingUnconfirmed: false });
    });

    it("a share the server keeps otherwise confirms nothing and says so", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.store.putLink(linkOf({ sharing: COMPANY, sharingUnconfirmed: true }));
        t.api.share.mockResolvedValueOnce(remote(12, { sharing: { ...USERS, userIds: [9] } }));
        await expect(t.svc.share(server, t.store.links[0], USERS)).rejects.toBeInstanceOf(SharingNotAppliedError);
        expect(t.store.links[0]).toMatchObject({ sharing: { ...USERS, userIds: [9] }, sharingUnconfirmed: true });
        // A confirmed link the server moves elsewhere beyond my devices reads unconfirmed too
        await t.store.putLink(linkOf({ sharing: COMPANY }));
        t.api.share.mockResolvedValueOnce(remote(12, { sharing: { ...USERS, userIds: [9] } }));
        await expect(t.svc.share(server, t.store.links[0], USERS)).rejects.toBeInstanceOf(SharingNotAppliedError);
        expect(t.store.links[0].sharingUnconfirmed).toBe(true);
        // Kept on my devices or as last confirmed, nothing is left to confirm, and the share still fails
        await t.store.putLink(linkOf({ sharing: COMPANY }));
        t.api.share.mockResolvedValueOnce(remote(12, { sharing: COMPANY }));
        await expect(t.svc.share(server, t.store.links[0], USERS)).rejects.toBeInstanceOf(SharingNotAppliedError);
        expect(t.store.links[0]).toMatchObject({ sharing: COMPANY, sharingUnconfirmed: false });
        t.api.share.mockResolvedValueOnce(remote(12));
        await expect(t.svc.share(server, t.store.links[0], USERS)).rejects.toBeInstanceOf(SharingNotAppliedError);
        expect(t.store.links[0]).toMatchObject({ sharing: { scope: "devices" }, sharingUnconfirmed: false });
    });

    it("a link of another server is refused by send and share", async () => {
        const t = setup({ apps: [app(), app({ url: "https://other.example.test" })] });
        const servers = await t.svc.servers();
        const other = servers.find((s) => s.key !== S1)!;
        const l = linkOf();
        await t.store.putLink(l);
        await expect(t.svc.send("a1", other, { link: l })).rejects.toThrow("media: link of another server");
        await expect(t.svc.share(other, l, USERS)).rejects.toThrow("media: link of another server");
        expect(t.api.share).not.toHaveBeenCalled();
        expect(t.plugin.enqueueUpload).not.toHaveBeenCalled();
    });
});

describe("MediaOdooService refusals of Odoo", () => {
    it("a file Odoo skipped (name taken, not media) is refused, not to send, until it changes", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.store.putLink(linkOf());
        t.api.albums.mockResolvedValue([remote(12)]);
        await t.store.putHash({ albumId: "a1", fileName: "01.mp3", rootId: "r1", size: 10, mtime: 100, sha256: SHA("a"), hashedAt: "" });
        await t.store.putHash({ albumId: "a1", fileName: "02.mp3", rootId: "r1", size: 10, mtime: 100, sha256: SHA("b"), hashedAt: "" });
        t.setJobs([
            job({ id: "j1", name: "01.mp3", state: "skipped", reason: "not_media", size: 10, mtime: 100 }),
            job({ id: "j2", name: "02.mp3", state: "failed", reason: "unreachable", size: 10, mtime: 100 }),
            job({ id: "j3", name: "02.mp3", state: "skipped", reason: "not_media", server: "https://other.example.test|alice|db1" }),
        ]);
        const v = await t.svc.view("a1", server);
        expect(v.files.find((f) => f.key === "01.mp3")).toMatchObject({ status: "refused", refusal: "not_media" });
        expect(v.files.find((f) => f.key === "02.mp3")?.status).toBe("to_send");
        expect(v.summary).toMatchObject({ refused: 1, toSend: 1, label: "added_here" });
        expect(t.svc.planSend(v).files.map((f) => f.name)).toEqual(["02.mp3"]);
        t.setJobs([job({ id: "j1", name: "01.mp3", state: "skipped", reason: "not_media", size: 10, mtime: 99 })]);
        const changed = await t.svc.view("a1", server);
        expect(changed.files.find((f) => f.key === "01.mp3")?.status).toBe("to_send");
    });

    it("a refusal outlives its job once reconciled, until the file changes or a send takes it", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.store.putLink(linkOf());
        t.api.albums.mockResolvedValue([remote(12)]);
        const skipped = job({ id: "j1", name: "01.mp3", state: "skipped", reason: "name_taken", size: 10, mtime: 100 });
        const other = job({ id: "j3", name: "02.mp3", state: "skipped", reason: "name_taken", server: "https://other.example.test|alice|db1" });
        t.setJobs([skipped, other, job({ id: "j2", name: "02.mp3", state: "failed", reason: "unreachable" })]);
        await t.svc.reconcile((await t.plugin.jobs()).jobs);
        expect(t.plugin.markProcessed).toHaveBeenCalledWith({ jobIds: ["j1", "j3", "j2"] });
        expect(t.store.refusals.map((r) => [r.server, r.fileName, r.reason, r.rootId])).toEqual([
            [S1, "01.mp3", "name_taken", "r1"], ["https://other.example.test|alice|db1", "02.mp3", "name_taken", "r1"],
        ]);
        // The finished transfers were cleared: native code holds no job any more
        t.setJobs([]);
        const v = await t.svc.view("a1", server);
        expect(v.files.find((f) => f.key === "01.mp3")).toMatchObject({ status: "refused", refusal: "name_taken" });
        expect(v.files.find((f) => f.key === "02.mp3")?.status).toBe("to_send");
        expect(t.svc.planSend(v).files.map((f) => f.name)).toEqual(["02.mp3"]);
        t.setJobs([{ ...skipped, id: "j4", state: "done", reason: null, processed: false }]);
        await t.svc.reconcile((await t.plugin.jobs()).jobs);
        expect(t.store.refusals.filter((r) => r.server === S1)).toEqual([]);
    });

    it("a stored refusal whose file changed size or mtime, or left the album, is dropped and the file reads to send", async () => {
        const t = setup({ tracks: [trackOf("01.mp3", 10, { lastModified: 101 }), trackOf("02.mp3", 11)] });
        const [server] = await t.svc.servers();
        await t.store.putLink(linkOf());
        t.api.albums.mockResolvedValue([remote(12)]);
        const base = { server: S1, albumId: "a1", remoteId: 12, rootId: "r1", reason: "not_media" as const, refusedAt: "" };
        await t.store.putRefusal({ ...base, fileName: "01.mp3", size: 10, mtime: 100 });
        await t.store.putRefusal({ ...base, fileName: "02.mp3", size: 10, mtime: 100 });
        await t.store.putRefusal({ ...base, fileName: "gone.mp3", size: 10, mtime: 100 });
        const v = await t.svc.view("a1", server);
        expect(v.files.filter((f) => f.status === "refused")).toEqual([]);
        expect(t.store.refusals).toEqual([]);
    });

    it("a refusal holds for the remote album it was answered for, never for the album a new link names", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.store.putLink(linkOf());
        t.api.albums.mockResolvedValue([remote(12)]);
        t.setJobs([job({ id: "j1", name: "01.mp3", state: "skipped", reason: "name_taken", size: 10, mtime: 100 })]);
        await t.svc.reconcile((await t.plugin.jobs()).jobs);
        expect(t.store.refusals.map((r) => [r.fileName, r.remoteId])).toEqual([["01.mp3", 12]]);
        // Album 12 deleted on Odoo: the next send creates album 50, which never refused 01.mp3
        t.api.albums.mockResolvedValue([remote(12, { deleted: true })]);
        t.api.createAlbum.mockResolvedValue({ id: 50, uuid: "u-50" });
        const out = await t.svc.send("a1", server, { sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" } });
        expect(t.store.links.map((l) => l.remoteId)).toEqual([50]);
        expect(out.plan.files.map((f) => f.name)).toEqual(["01.mp3", "02.mp3"]);
        expect(out.plan.skipped).toEqual([]);
        // A finished job into album 12 native code still holds does not apply to album 50 either
        t.api.albums.mockResolvedValue([remote(50)]);
        t.setJobs([job({ id: "j2", name: "02.mp3", state: "skipped", reason: "not_media", processed: true })]);
        const v = await t.svc.view("a1", server);
        expect(v.files.filter((f) => f.status === "refused")).toEqual([]);
    });

    it("an album whose only other files Odoo refused reads up to date", async () => {
        const t = setup({ tracks: [trackOf("01.mp3")] });
        const [server] = await t.svc.servers();
        await t.store.putLink(linkOf());
        t.api.albums.mockResolvedValue([remote(12)]);
        await t.store.putHash({ albumId: "a1", fileName: "01.mp3", rootId: "r1", size: 10, mtime: 100, sha256: SHA("a"), hashedAt: "" });
        t.setJobs([job({ name: "01.mp3", state: "skipped", reason: "name_taken" })]);
        const v = await t.svc.view("a1", server);
        expect(v.summary).toMatchObject({ label: "up_to_date", refused: 1, toSend: 0 });
    });
});

describe("MediaOdooService keys", () => {
    it("hands the key with the http and mobile-data rules", async () => {
        const t = setup({ apps: [app(), app({ url: "http://lan.example.test", username: "bob" })] });
        const [https, http] = await t.svc.servers();
        localStorage.setItem("media.odoo.allowMetered." + https.key, "true");
        expect(await t.svc.handToNative(https)).toBe(true);
        expect(t.plugin.setServer.mock.calls[0][0]).toMatchObject({
            server: S1, url: "https://odoo.example.test", username: "alice", db: "db1", uid: 7, key: "k-invented",
            deviceUuid: "dev-1", allowHttp: false, allowMetered: true,
        });
        await expect(t.svc.handToNative(http)).rejects.toBeInstanceOf(InsecureHttpError);
        expect(t.plugin.setServer).toHaveBeenCalledTimes(1);
        localStorage.setItem(ALLOW_HTTP_KEY, "true");
        expect(await t.svc.handToNative(http)).toBe(true);
        expect(t.plugin.setServer.mock.calls[1][0]).toMatchObject({ allowHttp: true, allowMetered: false, url: "http://lan.example.test" });
    });

    it("the server id keeps the URL as stored, the url is normalized", async () => {
        const t = setup({ apps: [app({ url: "https://odoo.example.test/" })] });
        const [s] = await t.svc.servers();
        await t.svc.handToNative(s);
        expect(t.plugin.setServer.mock.calls[0][0]).toMatchObject({ server: "https://odoo.example.test/|alice|db1", url: "https://odoo.example.test" });
    });

    it("a key-mode server whose guard says stop hands nothing", async () => {
        const t = setup();
        const [s] = await t.svc.servers();
        t.keys.fresh.mockResolvedValueOnce(null);
        expect(await t.svc.handToNative(s)).toBe(false);
        expect(t.plugin.setServer).not.toHaveBeenCalled();
    });

    it("renews a refused key once and hands it back", async () => {
        const t = setup();
        const [s] = await t.svc.servers();
        await t.svc.handToNative(s);
        t.keys.fresh.mockClear();
        expect(await t.svc.onKeyNeeded(S1, "refused")).toBe("renewed");
        expect(t.keys.fresh).toHaveBeenCalledTimes(1);
        expect(t.keys.fresh.mock.calls[0][1]).toEqual({ refused: true });
        expect(t.plugin.setServer).toHaveBeenCalledTimes(2);
        expect(await t.svc.onKeyNeeded(S1, "refused")).toBe("refused");
        expect(t.keys.fresh).toHaveBeenCalledTimes(1);
    });

    it("a renewal that fails leaves key_needed", async () => {
        const t = setup();
        const told: unknown[] = [];
        t.svc.listeners.add((e) => told.push(e));
        t.keys.fresh.mockResolvedValue(null);
        expect(await t.svc.onKeyNeeded(S1, "refused")).toBe("refused");
        expect(t.plugin.setServer).not.toHaveBeenCalled();
        expect(told).toContainEqual({ kind: "key", data: { server: S1, refused: true } });
    });

    it("a refused key that is not the one handed is replaced without a forced renewal", async () => {
        const apps = [app()];
        const t = setup({ apps });
        const [s] = await t.svc.servers();
        await t.svc.handToNative(s);
        apps[0].apiKey = "k-invented-2";
        t.keys.fresh.mockClear();
        expect(await t.svc.onKeyNeeded(S1, "refused")).toBe("renewed");
        expect(t.keys.fresh.mock.calls[0][1]).toEqual({});
    });

    it("a missing key is handed without a forced renewal", async () => {
        const t = setup();
        expect(await t.svc.onKeyNeeded(S1, "missing")).toBe("renewed");
        expect(t.keys.fresh.mock.calls[0][1]).toEqual({});
        expect(t.plugin.setServer).toHaveBeenCalledTimes(1);
    });

    it("a key renewed elsewhere is handed again at once", async () => {
        const t = setup();
        t.setJobs([job({ state: "running" })]);
        await t.svc.keyRenewed({ url: "https://odoo.example.test", username: "alice" });
        expect(t.plugin.setServer).toHaveBeenCalledTimes(1);
        expect(t.keys.fresh.mock.calls[0][1]).toEqual({});
        t.setJobs([job({ state: "done" })]);
        await t.svc.keyRenewed({ url: "https://odoo.example.test", username: "alice" });
        expect(t.plugin.setServer).toHaveBeenCalledTimes(1);
    });

    it("a revoked device forgets its server", async () => {
        const t = setup();
        await t.svc.revoked({ url: "https://odoo.example.test", username: "alice" });
        expect(t.plugin.forgetServer).toHaveBeenCalledWith({ server: S1 });
    });
});

describe("MediaOdooService start and events", () => {
    it("hands keys and resumes interrupted jobs at start, per server handed", async () => {
        const S2 = "https://other.example.test|bob|db1";
        const t = setup({ apps: [app(), app({ url: "https://other.example.test", username: "bob" })] });
        t.setJobs([job({ id: "j1", state: "interrupted" }), job({ id: "j2", server: S2, batchId: "b2", state: "time_limit" })]);
        await t.svc.resumeAtStart();
        expect(t.plugin.setServer.mock.calls.map((c) => c[0].server)).toEqual([S1, S2]);
        expect(t.plugin.resume.mock.calls.map((c) => c[0])).toEqual([
            { server: S1, automatic: true }, { server: S2, automatic: true },
        ]);
    });

    it("no job at start calls nothing", async () => {
        const t = setup();
        await t.svc.resumeAtStart();
        expect(t.plugin.setServer).not.toHaveBeenCalled();
        expect(t.plugin.resume).not.toHaveBeenCalled();
    });

    it("jobs of a server removed from the app are cancelled", async () => {
        const t = setup();
        const told: unknown[] = [];
        t.svc.listeners.add((e) => told.push(e));
        t.setJobs([job({ server: "https://gone.example.test|x|db9", batchId: "bx", state: "key_needed" })]);
        await t.svc.resumeAtStart();
        expect(t.plugin.cancel).toHaveBeenCalledWith({ batchId: "bx" });
        expect(t.plugin.setServer).not.toHaveBeenCalled();
        expect(told).toContainEqual({ kind: "removed", data: { server: "https://gone.example.test|x|db9" } });
    });

    it("an upload's hash fills the cache", async () => {
        const t = setup();
        await t.svc.onHashed({ localAlbumId: "a1", name: "01.mp3", uri: "u", size: 10, mtime: 100, sha256: SHA("a") });
        expect(t.store.hashes).toEqual([expect.objectContaining({ albumId: "a1", fileName: "01.mp3", rootId: "r1", size: 10, mtime: 100, sha256: SHA("a") })]);
    });

    it("a finished download is rescanned and linked", async () => {
        const t = setup();
        await t.store.putLink({
            id: "l9", server: S1, remoteId: 12, remoteUuid: "u-12", albumId: null, rootId: "r1", relPath: null, name: "Live",
            isOwner: false, sharing: { scope: "users", userIds: [], right: "read", mode: "on_demand" }, lastState: null,
            remoteWriteDate: null, lastRemovalId: 0, gone: null, sharingUnconfirmed: false, updatedAt: "",
        });
        const a2 = await albumIdOf("r1", "Live (2)");
        t.library.listTracks.mockImplementation(async (id: string) => (id === a2 ? [trackOf("t.flac", 30, { albumId: a2 }), trackOf("u.flac", 31, { albumId: a2 })] : []));
        t.setJobs([
            job({ id: "d1", direction: "down", batchId: "bd", state: "done", relPath: "Live (2)", savedName: "t.flac", size: 30, sha256: SHA("c"), localAlbumId: null }),
            job({ id: "d2", direction: "down", batchId: "bd", state: "skipped", reason: "conflict", relPath: "Live (2)", localAlbumId: null }),
            // Rescanned at another size than the job fetched: other bytes, whose hash is not the job's
            job({ id: "d3", direction: "down", batchId: "bd", state: "done", relPath: "Live (2)", savedName: "u.flac", size: 30, sha256: SHA("d"), localAlbumId: null }),
        ]);
        await t.svc.onBatchDone({ batchId: "bd", direction: "down", server: S1, albumId: 12, done: 1, skipped: 1, failed: 0 });
        expect(t.rescan).toHaveBeenCalledTimes(1);
        expect(t.rescan).toHaveBeenCalledWith("r1");
        expect(t.store.links[0]).toMatchObject({ albumId: a2, rootId: "r1", relPath: "Live (2)" });
        expect(t.store.hashes).toEqual([expect.objectContaining({ albumId: a2, fileName: "t.flac", size: 30, mtime: 100, sha256: SHA("c") })]);
        expect(t.plugin.markProcessed).toHaveBeenCalledWith({ jobIds: ["d1", "d2", "d3"] });
    });

    it("finished jobs are reconciled from jobs() when an event was lost", async () => {
        const t = setup();
        t.setJobs([
            job({ id: "u1", state: "done", sha256: SHA("a"), name: "01.mp3", size: 10, mtime: 100 }),
            job({ id: "u2", state: "done", sha256: SHA("b"), processed: true }),
            job({ id: "u3", state: "queued" }),
        ]);
        await t.svc.resumeAtStart();
        expect(t.store.hashes.map((h) => h.fileName)).toEqual(["01.mp3"]);
        expect(t.plugin.markProcessed).toHaveBeenCalledWith({ jobIds: ["u1"] });
    });

    it("attach adds the listeners once and sends the native texts", async () => {
        const t = setup();
        await t.svc.attach();
        await t.svc.attach();
        expect(t.plugin.addListener).toHaveBeenCalledTimes(6);
        const strings = (t.plugin.setStrings.mock.calls[0] as unknown as [{ strings: Record<string, string> }])[0].strings;
        expect(Object.keys(strings).sort()).toEqual(["cancel", "channel", "denied", "done", "failed", "files", "key_needed",
            "no_space", "pause", "quota_exceeded", "receiving", "resume", "sending", "server_full", "time_limit", "waiting_network"]);
        expect(strings.sending).toContain("{album}");
    });

    it("hashAlbum hashes only stale files and stores them", async () => {
        const t = setup();
        await t.store.putHash({ albumId: "a1", fileName: "01.mp3", rootId: "r1", size: 10, mtime: 100, sha256: SHA("a"), hashedAt: "" });
        await t.svc.hashAlbum("a1", () => {});
        const asked = (t.plugin.hashFiles.mock.calls[0][0] as unknown as { files: Array<{ uri: string }> }).files;
        expect(asked.map((f) => f.uri)).toEqual(["content://tree/root/document/02.mp3"]);
        expect(t.store.hashes.find((h) => h.fileName === "02.mp3")?.sha256).toBe(SHA("e"));
    });
});

const TRACK = (name: string, sha: string, size = 10) => ({
    id: name.length, name, size, sha256: sha, kind: "audio" as const, mimetype: null, duration: null, title: null, artist: null,
    addedBy: null, originDevice: null, writeDate: "",
});

describe("MediaOdooService download", () => {
    it("download into a new folder sends newAlbum and links at batch end", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        const r = remote(30, { name: "Live", isOwner: false, totalSize: 300 });
        t.api.albumState.mockResolvedValue({ ...emptyState(30), album: r, tracks: [TRACK("01.flac", SHA("a"), 100), TRACK("02.flac", SHA("b"), 200)] });
        const out = await t.svc.download(server, served(r), { kind: "new", rootId: "r1", rootName: "Music", folder: "Live" });
        const call = t.plugin.enqueueDownload.mock.calls[0] as unknown as [{ folder: unknown; rootUri: string; albumId: number; files: unknown[]; server: string }];
        expect(call[0]).toMatchObject({ folder: { newAlbum: "Live" }, rootUri: "content://tree/root", albumId: 30, server: S1 });
        expect(call[0].files).toEqual([
            { trackId: 7, name: "01.flac", size: 100, sha256: SHA("a") },
            { trackId: 7, name: "02.flac", size: 200, sha256: SHA("b") },
        ]);
        expect(out).toMatchObject({ files: 2, bytes: 300, skipped: [] });
        expect(t.store.links[0]).toMatchObject({ remoteId: 30, albumId: null, rootId: "r1", isOwner: false });
        expect(t.calls.indexOf("setServer")).toBeGreaterThanOrEqual(0);
    });

    it("download into an existing album fetches only what is missing", async () => {
        const t = setup({ tracks: [trackOf("01.mp3"), trackOf("02.mp3")] });
        const [server] = await t.svc.servers();
        await t.store.putHash({ albumId: "a1", fileName: "01.mp3", rootId: "r1", size: 10, mtime: 100, sha256: SHA("a"), hashedAt: "" });
        await t.store.putHash({ albumId: "a1", fileName: "02.mp3", rootId: "r1", size: 10, mtime: 100, sha256: SHA("b"), hashedAt: "" });
        t.api.albumState.mockResolvedValue({ ...emptyState(30), tracks: [TRACK("01.mp3", SHA("a")), TRACK("02.mp3", SHA("c")), TRACK("03.mp3", SHA("d"), 40)] });
        const out = await t.svc.download(server, served(remote(30)), { kind: "same_name", albumId: "a1", rootName: "Music", name: "Live" });
        const call = t.plugin.enqueueDownload.mock.calls[0] as unknown as [{ folder: unknown; files: Array<{ name: string }> }];
        expect(call[0].folder).toEqual({ relPath: "Live" });
        expect(call[0].files.map((f) => f.name)).toEqual(["03.mp3"]);
        expect(out.skipped).toEqual([{ name: "01.mp3", reason: "synced" }, { name: "02.mp3", reason: "conflict" }]);
        expect(out.bytes).toBe(40);
        expect(t.store.links[0]).toMatchObject({ remoteId: 30, albumId: "a1", rootId: "r1", relPath: "Live" });
    });

    it("a download that links an album shared beyond my devices leaves its sharing to confirm before a send", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        const r = remote(40, { sharing: COMPANY });
        t.api.albums.mockResolvedValue([r]);
        t.api.albumState.mockResolvedValue({ ...emptyState(40), album: r, tracks: [TRACK("09.mp3", SHA("z"))] });
        await t.svc.download(server, served(r), { kind: "same_name", albumId: "a1", rootName: "Music", name: "Live" });
        expect(t.store.links[0]).toMatchObject({ remoteId: 40, albumId: "a1", sharingUnconfirmed: true });
        const v = await t.svc.view("a1", server);
        await expect(t.svc.send("a1", server, { link: v.link! })).rejects.toBeInstanceOf(SharingNotConfirmedError);
        expect(t.plugin.enqueueUpload).not.toHaveBeenCalled();
        // A send that chooses the sharing confirms it, and a later download under that sharing keeps it confirmed
        await t.svc.send("a1", server, { linkTo: 40, sharing: COMPANY });
        expect(t.store.links[0].sharingUnconfirmed).toBe(false);
        await t.svc.download(server, served(r), { kind: "linked", albumId: "a1", rootName: "Music", name: "Live" });
        expect(t.store.links[0].sharingUnconfirmed).toBe(false);
        // One of an album on my devices only asks nothing
        const mine = remote(41, { name: "Live (2)" });
        t.api.albumState.mockResolvedValue({ ...emptyState(41), album: mine, tracks: [TRACK("09.mp3", SHA("z"))] });
        await t.svc.download(server, served(mine), { kind: "same_name", albumId: "a2", rootName: "Music", name: "Live (2)" });
        expect(t.store.links.find((l) => l.remoteId === 41)?.sharingUnconfirmed).toBe(false);
    });

    it("a recipient's download asks nothing, and the recipient sends under the owner's sharing", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        // The server hides the recipients of an album from anyone but its owner
        const theirs = remote(44, { isOwner: false, sharing: { scope: "users", userIds: [], right: "add", mode: "on_demand" } });
        t.api.albums.mockResolvedValue([theirs]);
        t.api.albumState.mockResolvedValue({ ...emptyState(44), album: theirs, tracks: [TRACK("09.mp3", SHA("z"))] });
        await t.svc.download(server, served(theirs), { kind: "same_name", albumId: "a1", rootName: "Music", name: "Live" });
        expect(t.store.links[0]).toMatchObject({ remoteId: 44, isOwner: false, sharingUnconfirmed: false });
        const v = await t.svc.view("a1", server);
        expect(v.link?.sharingUnconfirmed).toBe(false);
        await t.svc.send("a1", server, { link: v.link! });
        expect(t.api.share).not.toHaveBeenCalled();
        expect(t.plugin.enqueueUpload).toHaveBeenCalledTimes(1);
    });

    it("a link confirmed on my devices reads unconfirmed once the album is shared beyond them, and a send stops", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.store.putLink(linkOf({ remoteId: 40, remoteUuid: "u-40" }));
        const widened = remote(40, { sharing: COMPANY });
        t.api.albums.mockResolvedValue([widened]);
        t.api.albumState.mockResolvedValue({ ...emptyState(40), album: widened, tracks: [TRACK("09.mp3", SHA("z"))] });
        await t.svc.download(server, served(remote(40)), { kind: "linked", albumId: "a1", rootName: "Music", name: "Live" });
        expect(t.store.links[0]).toMatchObject({ sharing: COMPANY, sharingUnconfirmed: true });
        // The same through a view, and through a send whose own view finds it
        await t.store.putLink(linkOf({ remoteId: 40, remoteUuid: "u-40" }));
        const stale = t.store.links[0];
        await expect(t.svc.send("a1", server, { link: stale })).rejects.toBeInstanceOf(SharingNotConfirmedError);
        expect(t.store.links[0]).toMatchObject({ sharing: COMPANY, sharingUnconfirmed: true });
        expect(t.plugin.enqueueUpload).not.toHaveBeenCalled();
        await expect(t.svc.send("a1", server, { link: stale })).rejects.toBeInstanceOf(SharingNotConfirmedError);
        expect((await t.svc.view("a1", server)).link?.sharingUnconfirmed).toBe(true);
        // Back on my devices, nothing is left to confirm
        t.api.albumState.mockResolvedValue({ ...emptyState(40), album: remote(40) });
        expect((await t.svc.view("a1", server)).link?.sharingUnconfirmed).toBe(false);
    });

    it("a view finds a link unconfirmed when the server holds another sharing beyond my devices than the one confirmed", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.store.putLink(linkOf({ sharing: USERS }));
        t.api.albums.mockResolvedValue([remote(12, { sharing: USERS })]);
        t.api.albumState.mockResolvedValue({ ...emptyState(12), album: remote(12, { sharing: { ...USERS, userIds: [8, 9] } }) });
        expect((await t.svc.view("a1", server)).link?.sharingUnconfirmed).toBe(false);
        t.api.albumState.mockResolvedValue({ ...emptyState(12), album: remote(12, { sharing: { ...USERS, userIds: [8, 9, 4] } }) });
        expect((await t.svc.view("a1", server)).link?.sharingUnconfirmed).toBe(true);
        // The server going back to the confirmed sharing still asks, until a send or a share confirms it
        t.api.albumState.mockResolvedValue({ ...emptyState(12), album: remote(12, { sharing: USERS }) });
        expect((await t.svc.view("a1", server)).link?.sharingUnconfirmed).toBe(true);
        await t.svc.share(server, t.store.links[0], USERS);
        expect((await t.svc.view("a1", server)).link?.sharingUnconfirmed).toBe(false);
    });

    it("the targets list the linked album, same-name albums, then new folders", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.store.putLink({
            id: "l1", server: S1, remoteId: 30, remoteUuid: "u", albumId: "a2", rootId: "r1", relPath: "Live (2)", name: "Live",
            isOwner: true, sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" }, lastState: null,
            remoteWriteDate: null, lastRemovalId: 0, gone: null, sharingUnconfirmed: false, updatedAt: "",
        });
        const targets = await t.svc.downloadTargets(server, served(remote(30, { name: "live" })));
        expect(targets).toEqual([
            { kind: "linked", albumId: "a2", rootName: "Music", name: "Live (2)" },
            { kind: "same_name", albumId: "a1", rootName: "Music", name: "Live" },
            { kind: "new", rootId: "r1", rootName: "Music", folder: "live" },
        ]);
        expect(await t.svc.downloadTargets(server, served(remote(31, { name: ".x:" })))).toContainEqual({ kind: "new", rootId: "r1", rootName: "Music", folder: "Album 31" });
    });

    it("a remote album another server listed is refused by downloadTargets and download", async () => {
        const t = setup({ apps: [app(), app({ url: "https://other.example.test" })] });
        const servers = await t.svc.servers();
        const other = servers.find((s) => s.key !== S1)!;
        const r = served(remote(30));
        await expect(t.svc.downloadTargets(other, r)).rejects.toThrow("media: album of another server");
        await expect(t.svc.download(other, r, { kind: "new", rootId: "r1", rootName: "Music", folder: "Live" })).rejects.toThrow("media: album of another server");
        expect(t.api.albumState).not.toHaveBeenCalled();
        expect(t.plugin.enqueueDownload).not.toHaveBeenCalled();
        expect(t.store.links).toEqual([]);
    });

    it("remoteAlbums lists the albums not deleted with their stored summary", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        t.api.albums.mockResolvedValue([remote(30), remote(31, { deleted: true })]);
        const list = await t.svc.remoteAlbums(server);
        expect(list.map((x) => x.remote.id)).toEqual([30]);
        expect(list[0].remote.server).toBe(S1);
        expect(list[0].link).toBeNull();
    });

    it("a password server is refused before any call", async () => {
        const t = setup({ apps: [app({ authMode: "password", password: "p", apiKey: "" })] });
        const [server] = await t.svc.servers();
        await expect(t.svc.remoteAlbums(server)).rejects.toBeInstanceOf(PairingRequiredError);
        await expect(t.svc.download(server, served(remote(30)), { kind: "new", rootId: "r1", rootName: "Music", folder: "Live" })).rejects.toBeInstanceOf(PairingRequiredError);
        expect(t.api.albums).not.toHaveBeenCalled();
        expect(t.api.albumState).not.toHaveBeenCalled();
    });
});

describe("MediaOdooService transfers controls", () => {
    it("jobs reconciles finished ones and controls reach the plugin", async () => {
        const t = setup();
        t.setJobs([job({ id: "u1", state: "done", sha256: SHA("a") }), job({ id: "u2", state: "paused", batchId: "b2" })]);
        expect((await t.svc.jobs()).map((j) => j.id)).toEqual(["u1", "u2"]);
        expect(t.plugin.markProcessed).toHaveBeenCalledWith({ jobIds: ["u1"] });
        await t.svc.pause("b2");
        await t.svc.resume("b2", S1);
        await t.svc.retry("b2", S1);
        await t.svc.cancel("b2");
        await t.svc.clearFinished("b2");
        expect(t.plugin.pause).toHaveBeenCalledWith({ batchId: "b2" });
        expect(t.plugin.resume).toHaveBeenCalledWith({ batchId: "b2", automatic: false });
        expect(t.plugin.retry).toHaveBeenCalledWith({ batchId: "b2" });
        expect(t.plugin.cancel).toHaveBeenCalledWith({ batchId: "b2" });
        expect(t.plugin.clearFinished).toHaveBeenCalledWith({ batchId: "b2" });
        expect(t.plugin.setServer).toHaveBeenCalledTimes(2);
    });

    it("mobile data is stored per server and handed again when jobs wait", async () => {
        const t = setup();
        const [server] = await t.svc.servers();
        await t.svc.setMetered(server, true);
        expect(localStorage.getItem("media.odoo.allowMetered." + S1)).toBe("true");
        expect(t.plugin.setServer).not.toHaveBeenCalled();
        t.setJobs([job({ state: "waiting_network" })]);
        await t.svc.setMetered(server, false);
        expect(localStorage.getItem("media.odoo.allowMetered." + S1)).toBeNull();
        expect(t.plugin.setServer.mock.calls[0][0]).toMatchObject({ allowMetered: false });
    });
});
