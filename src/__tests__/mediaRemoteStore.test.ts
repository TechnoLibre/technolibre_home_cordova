import { describe, it, expect } from "vitest";
import { SecureStoragePlugin } from "../__mocks__/capacitor-secure-storage-plugin";
import { DatabaseService } from "../services/databaseService";
import { addMediaOdooTables } from "../services/migrations/addMediaOdooTables";
import { addMediaOdooRefusalTable } from "../services/migrations/addMediaOdooRefusalTable";
import { MediaRemoteStore, type FileHash, type FileRefusal, type RemoteLink } from "../services/media/odoo/mediaRemoteStore";
import type { RemoteAlbum } from "../services/media/odoo/mediaOdooApi";
import type { AlbumSummary } from "../services/media/odoo/albumSyncState";

const SUMMARY: AlbumSummary = {
    label: "up_to_date", synced: 2, toSend: 0, toDownload: 0, conflicts: 0, removedInOdoo: 0, unchecked: 0, refused: 0, sendBytes: 0, downloadBytes: 0,
};

const S1 = "https://odoo.example.test|alice|db1";
const NOW = new Date("2026-12-26T10:00:00.000Z");

async function store(): Promise<MediaRemoteStore> {
    SecureStoragePlugin._store.clear();
    const db = new DatabaseService();
    await db.initialize();
    await addMediaOdooTables(db);
    await addMediaOdooRefusalTable(db);
    return new MediaRemoteStore(db, () => NOW);
}

const refusal = (over: Partial<FileRefusal> = {}): FileRefusal => ({
    server: S1, albumId: "a1", remoteId: 1, fileName: "01.mp3", rootId: "r1", size: 10, mtime: 20, reason: "name_taken",
    refusedAt: NOW.toISOString(), ...over,
});

const link = (over: Partial<RemoteLink> = {}): RemoteLink => ({
    id: "l1", server: S1, remoteId: 1, remoteUuid: "u-1", albumId: "a1", rootId: "r1", relPath: "Live",
    name: "Live", isOwner: true, sharing: { scope: "users", userIds: [8, 9], right: "add", mode: "on_demand" },
    lastState: null, remoteWriteDate: null, lastRemovalId: 0, gone: null, sharingUnconfirmed: false,
    updatedAt: NOW.toISOString(), ...over,
});

const remote = (id: number, deleted = false): RemoteAlbum => ({
    id, uuid: `u-${id}`, name: "x", owner: { id: 5, name: "Alice Example" }, isOwner: true,
    sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" }, trackCount: 0, totalSize: 0,
    hasCover: false, writeDate: "", deleted, follow: null,
});

const hash = (over: Partial<FileHash> = {}): FileHash => ({
    albumId: "a1", fileName: "01.mp3", rootId: "r1", size: 10, mtime: 20, sha256: "a".repeat(64),
    hashedAt: NOW.toISOString(), ...over,
});

describe("MediaRemoteStore", () => {
    it("a link round-trips with its sharing", async () => {
        const s = await store();
        await s.putLink(link({ lastState: SUMMARY }));
        expect(await s.linksOfAlbum("a1")).toEqual([link({ lastState: SUMMARY })]);
        expect(await s.linkOf(S1, 1)).toEqual(link({ lastState: SUMMARY }));
        expect(await s.linkOf(S1, 2)).toBeNull();
        expect((await s.linksOfServer(S1)).map((l) => l.id)).toEqual(["l1"]);
    });

    it("two links of one server cannot name the same remote album", async () => {
        const s = await store();
        await s.putLink(link());
        await expect(s.putLink(link({ id: "l2", albumId: "a2" }))).rejects.toThrow();
        await s.putLink(link({ id: "l3", albumId: "a3", remoteId: null, remoteUuid: null }));
        await s.putLink(link({ id: "l4", albumId: "a4", remoteId: null, remoteUuid: null }));
        expect((await s.linksOfServer(S1)).length).toBe(3);
    });

    it("setRemote, attachLocal and setLastState change one link", async () => {
        const s = await store();
        await s.putLink(link({ remoteId: null, remoteUuid: null, albumId: null, rootId: null, relPath: null }));
        await s.setRemote("l1", 7, "u-7");
        await s.attachLocal("l1", "a9", "r2", "Disc");
        await s.setLastState("l1", { ...SUMMARY, label: "added_here", toSend: 1 }, "2026-12-26 09:00:00");
        expect(await s.linkOf(S1, 7)).toMatchObject({ remoteUuid: "u-7", albumId: "a9", rootId: "r2", relPath: "Disc",
            lastState: { ...SUMMARY, label: "added_here", toSend: 1 }, remoteWriteDate: "2026-12-26 09:00:00" });
    });

    it("an unconfirmed sharing round-trips and setSharing writes it with the sharing", async () => {
        const s = await store();
        await s.putLink(link({ sharingUnconfirmed: true }));
        expect((await s.linkOf(S1, 1))?.sharingUnconfirmed).toBe(true);
        const company = { scope: "company" as const, userIds: [], right: "add" as const, mode: "on_demand" as const };
        await s.setSharing("l1", "Disc", true, company, false);
        expect(await s.linkOf(S1, 1)).toMatchObject({ name: "Disc", sharing: company, sharingUnconfirmed: false });
        await s.setSharing("l1", "Disc", true, company, true);
        expect((await s.linkOf(S1, 1))?.sharingUnconfirmed).toBe(true);
    });

    it("markGone flags deleted and unshared, and clears a return", async () => {
        const s = await store();
        await s.putLink(link({ id: "l1", remoteId: 1, albumId: "a1" }));
        await s.putLink(link({ id: "l2", remoteId: 2, albumId: "a2" }));
        await s.putLink(link({ id: "l3", remoteId: null, remoteUuid: null, albumId: "a3" }));
        await s.markGone(S1, [remote(1, true)]);
        const gone = async (id: string) => (await s.linksOfServer(S1)).find((l) => l.id === id)?.gone;
        expect(await gone("l1")).toBe("deleted");
        expect(await gone("l2")).toBe("unshared");
        expect(await gone("l3")).toBeNull();
        await s.markGone(S1, [remote(1, true), remote(2)]);
        expect(await gone("l2")).toBeNull();
        expect(await gone("l1")).toBe("deleted");
    });

    it("forgetRoot detaches links and drops hashes of that root only", async () => {
        const s = await store();
        await s.putLink(link({ id: "l1", remoteId: 1, albumId: "a1", rootId: "r1" }));
        await s.putLink(link({ id: "l2", remoteId: 2, albumId: "a2", rootId: "r2" }));
        await s.putHash(hash());
        await s.putHash(hash({ albumId: "a2", rootId: "r2" }));
        await s.forgetRoot("r1");
        const l1 = await s.linkOf(S1, 1);
        expect(l1).toMatchObject({ albumId: null, rootId: null, relPath: null, remoteId: 1 });
        expect((await s.linkOf(S1, 2))?.albumId).toBe("a2");
        expect((await s.hashesOf("a1")).size).toBe(0);
        expect((await s.hashesOf("a2")).get("01.mp3")?.sha256).toBe("a".repeat(64));
    });

    it("a refusal is kept per server, album and file name, replaced, dropped, and gone with its root", async () => {
        const s = await store();
        await s.putRefusal(refusal());
        await s.putRefusal(refusal({ server: "https://other.example.test|alice|db1", reason: "not_media" }));
        await s.putRefusal(refusal({ albumId: "a2", rootId: "r2" }));
        expect(await s.refusalsOf(S1, "a1")).toEqual([refusal()]);
        await s.putRefusal(refusal({ size: 11, reason: "not_media" }));
        expect(await s.refusalsOf(S1, "a1")).toEqual([refusal({ size: 11, reason: "not_media" })]);
        await s.dropRefusal(S1, "a1", "01.mp3");
        expect(await s.refusalsOf(S1, "a1")).toEqual([]);
        expect(await s.refusalsOf("https://other.example.test|alice|db1", "a1")).toHaveLength(1);
        await s.forgetRoot("r2");
        expect(await s.refusalsOf(S1, "a2")).toEqual([]);
        expect(await s.refusalsOf("https://other.example.test|alice|db1", "a1")).toHaveLength(1);
    });

    it("a link written to another remote album, moved or deleted drops the refusals it no longer matches", async () => {
        const s = await store();
        const names = async (albumId: string) => (await s.refusalsOf(S1, albumId)).map((r) => `${r.fileName}@${r.remoteId}`);
        await s.putLink(link({ remoteId: null, remoteUuid: null }));
        await s.putRefusal(refusal());
        await s.putRefusal(refusal({ fileName: "02.mp3", remoteId: 2 }));
        await s.setRemote("l1", 2, "u-2");
        expect(await names("a1")).toEqual(["02.mp3@2"]);
        await s.putLink(link({ remoteId: 2 }));
        expect(await names("a1")).toEqual(["02.mp3@2"]);
        await s.putLink(link({ remoteId: 3, remoteUuid: "u-3" }));
        expect(await names("a1")).toEqual([]);
        await s.putRefusal(refusal({ remoteId: 3 }));
        await s.attachLocal("l1", "a2", "r1", "Live (2)");
        expect(await names("a1")).toEqual([]);
        await s.putRefusal(refusal({ albumId: "a2", remoteId: 3 }));
        await s.putRefusal(refusal({ server: "https://other.example.test|alice|db1", albumId: "a2", remoteId: 9 }));
        await s.deleteLink("l1");
        expect(await names("a2")).toEqual([]);
        expect(await s.refusalsOf("https://other.example.test|alice|db1", "a2")).toHaveLength(1);
    });

    it("a refusal row of an unknown reason is left out", async () => {
        const s = await store();
        await s.putRefusal(refusal({ reason: "something_new" as FileRefusal["reason"] }));
        expect(await s.refusalsOf(S1, "a1")).toEqual([]);
    });

    it("deleteLink removes it; putHash replaces the file's hash", async () => {
        const s = await store();
        await s.putLink(link());
        await s.deleteLink("l1");
        expect(await s.linksOfServer(S1)).toEqual([]);
        await s.putHash(hash());
        await s.putHash(hash({ sha256: "b".repeat(64), size: 11 }));
        expect((await s.hashesOf("a1")).get("01.mp3")).toEqual(hash({ sha256: "b".repeat(64), size: 11 }));
    });

    it("validHash needs the same size and mtime", () => {
        const h = hash();
        expect(MediaRemoteStore.validHash(h, { size: 10, lastModified: 20 })).toBe("a".repeat(64));
        expect(MediaRemoteStore.validHash(h, { size: 11, lastModified: 20 })).toBeNull();
        expect(MediaRemoteStore.validHash(h, { size: 10, lastModified: 21 })).toBeNull();
        expect(MediaRemoteStore.validHash(h, { size: null, lastModified: 20 })).toBeNull();
        expect(MediaRemoteStore.validHash(undefined, { size: 10, lastModified: 20 })).toBeNull();
    });
});
