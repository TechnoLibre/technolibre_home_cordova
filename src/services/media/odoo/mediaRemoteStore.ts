import type { DatabaseService } from "../../databaseService";
import type { MediaTrack } from "../mediaLibraryStore";
import type { AlbumSummary, Refusal } from "./albumSyncState";
import type { RecipientRight, RemoteAlbum, ShareScope, Sharing, SyncMode } from "./mediaOdooApi";

/**
 * The links of library albums to Odoo albums, and the files' hashes
 * (tables of DatabaseService.createMediaOdooTables).
 *
 * A link ties an album of one server to a local album without the server
 * knowing any path: the server knows its album, the phone knows which
 * folder holds it. id is a uuid4, the client_uuid of mobile_album_create
 * when the album is created here, so a retried create answers the same
 * album. remoteId stays null until the create answers; albumId, rootId and
 * relPath are null when the album is not on this phone. A server holds at
 * most one link per remote album and one per local album (unique indexes).
 * sharingUnconfirmed marks a link to an album of mine shared beyond my
 * devices whose sharing the person never confirmed: one a download wrote,
 * or one the server now holds that differs from the last confirmed. A send
 * through it asks first; setSharing writes it with each sharing stored.
 *
 * A hash is valid only while the file's size and mtime equal the ones it
 * was computed for, the library's signature of the file (validHash).
 *
 * A refusal is what a server answered when it skipped a file on a send,
 * kept per server, album and file name with the size and mtime the file
 * had then and the remote album it was sent into: it holds for that file
 * and that remote album while they are unchanged, and is dropped by
 * whoever sees them change (dropRefusal). A link written to another remote
 * album, moved to another local album or deleted drops the refusals it no
 * longer matches.
 */

export type GoneReason = "deleted" | "unshared";

export interface RemoteLink {
    id: string;
    server: string;
    remoteId: number | null;
    remoteUuid: string | null;
    albumId: string | null;
    rootId: string | null;
    relPath: string | null;
    name: string;
    isOwner: boolean;
    sharing: Sharing;
    /** The last state summary computed for this link, kept for the library list. */
    lastState: AlbumSummary | null;
    remoteWriteDate: string | null;
    lastRemovalId: number;
    gone: GoneReason | null;
    /** My album's sharing beyond my devices was never confirmed by the person: a send asks first. */
    sharingUnconfirmed: boolean;
    updatedAt: string;
}

export interface FileHash {
    albumId: string;
    fileName: string;
    rootId: string;
    size: number;
    mtime: number;
    sha256: string;
    hashedAt: string;
}

/** A file a server skipped on a send into remote album remoteId: reason, for the bytes of that size and mtime. */
export interface FileRefusal {
    server: string;
    albumId: string;
    remoteId: number;
    fileName: string;
    rootId: string;
    size: number;
    mtime: number;
    reason: Refusal;
    refusedAt: string;
}

/** The refusals a server answers on a send, those a row may hold. */
const REFUSALS: readonly Refusal[] = ["bad_name", "not_media", "too_large", "name_taken"];

interface RefusalRow {
    server: string;
    album_id: string;
    remote_id: number;
    file_name: string;
    root_id: string;
    size: number;
    mtime: number;
    reason: string;
    refused_at: string;
}

interface LinkRow {
    id: string;
    server: string;
    remote_id: number | null;
    remote_uuid: string | null;
    album_id: string | null;
    root_id: string | null;
    rel_path: string | null;
    name: string;
    is_owner: number;
    share_scope: string;
    share_user_ids: string;
    recipient_right: string;
    sync_mode: string;
    last_state: string | null;
    remote_write_date: string | null;
    last_removal_id: number;
    gone: string | null;
    sharing_unconfirmed: number;
    updated_at: string;
}

interface HashRow {
    album_id: string;
    file_name: string;
    root_id: string;
    size: number;
    mtime: number;
    sha256: string;
    hashed_at: string;
}

function parseJson(text: string | null): unknown {
    if (text === null) return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function userIdsOf(text: string): number[] {
    const v = parseJson(text);
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : [];
}

/** A stored summary, or null when the text is not one (an older or damaged row). */
function summaryOf(v: unknown): AlbumSummary | null {
    if (!v || typeof v !== "object" || typeof (v as { label?: unknown }).label !== "string") return null;
    return v as AlbumSummary;
}

function rowToLink(r: LinkRow): RemoteLink {
    const scope: ShareScope = r.share_scope === "users" || r.share_scope === "company" ? r.share_scope : "devices";
    const right: RecipientRight = r.recipient_right === "add" ? "add" : "read";
    const mode: SyncMode = r.sync_mode === "followed" ? "followed" : "on_demand";
    return {
        id: r.id,
        server: r.server,
        remoteId: r.remote_id,
        remoteUuid: r.remote_uuid,
        albumId: r.album_id,
        rootId: r.root_id,
        relPath: r.rel_path,
        name: r.name,
        isOwner: r.is_owner === 1,
        sharing: { scope, userIds: userIdsOf(r.share_user_ids), right, mode },
        lastState: summaryOf(parseJson(r.last_state)),
        remoteWriteDate: r.remote_write_date,
        lastRemovalId: r.last_removal_id,
        gone: r.gone === "deleted" || r.gone === "unshared" ? r.gone : null,
        sharingUnconfirmed: r.sharing_unconfirmed === 1,
        updatedAt: r.updated_at,
    };
}

function rowToHash(r: HashRow): FileHash {
    return {
        albumId: r.album_id,
        fileName: r.file_name,
        rootId: r.root_id,
        size: r.size,
        mtime: r.mtime,
        sha256: r.sha256,
        hashedAt: r.hashed_at,
    };
}

export class MediaRemoteStore {
    constructor(
        private db: DatabaseService,
        private now: () => Date = () => new Date()
    ) {}

    private stamp(): string {
        return this.now().toISOString();
    }

    async linksOfAlbum(albumId: string): Promise<RemoteLink[]> {
        const rows: LinkRow[] = await this.db.rawQuery("SELECT * FROM media_remote_album WHERE album_id = ? ORDER BY server", [albumId]);
        return rows.map(rowToLink);
    }

    async linkOf(server: string, remoteId: number): Promise<RemoteLink | null> {
        const rows: LinkRow[] = await this.db.rawQuery(
            "SELECT * FROM media_remote_album WHERE server = ? AND remote_id = ?", [server, remoteId]);
        return rows.length ? rowToLink(rows[0]) : null;
    }

    async linksOfServer(server: string): Promise<RemoteLink[]> {
        const rows: LinkRow[] = await this.db.rawQuery("SELECT * FROM media_remote_album WHERE server = ? ORDER BY name, id", [server]);
        return rows.map(rowToLink);
    }

    private async linkById(id: string): Promise<RemoteLink | null> {
        const rows: LinkRow[] = await this.db.rawQuery("SELECT * FROM media_remote_album WHERE id = ?", [id]);
        return rows.length ? rowToLink(rows[0]) : null;
    }

    /**
     * After a link was written (after null: deleted), the refusals it no
     * longer matches go: all those of the local album it left, and those of
     * its local album answered for another remote album than its own (all
     * of them while it names none).
     */
    private async dropStaleRefusals(before: RemoteLink | null, after: RemoteLink | null): Promise<void> {
        if (before?.albumId && before.albumId !== after?.albumId) {
            await this.db.rawRun("DELETE FROM media_odoo_refusal WHERE server = ? AND album_id = ?", [before.server, before.albumId]);
        }
        if (!after?.albumId) return;
        if (after.remoteId === null) {
            await this.db.rawRun("DELETE FROM media_odoo_refusal WHERE server = ? AND album_id = ?", [after.server, after.albumId]);
        } else {
            await this.db.rawRun("DELETE FROM media_odoo_refusal WHERE server = ? AND album_id = ? AND remote_id NOT IN (?)",
                [after.server, after.albumId, after.remoteId]);
        }
    }

    /**
     * Inserts l, or rewrites the link of its id whole. A second link of a
     * server to the same remote album or the same local album rejects
     * before anything is written (the unique indexes say the same).
     */
    async putLink(l: RemoteLink): Promise<void> {
        const others: Array<{ id: string }> = [];
        if (l.remoteId !== null) {
            others.push(...await this.db.rawQuery(
                "SELECT id FROM media_remote_album WHERE server = ? AND remote_id = ? AND id != ?", [l.server, l.remoteId, l.id]));
        }
        if (l.albumId !== null) {
            others.push(...await this.db.rawQuery(
                "SELECT id FROM media_remote_album WHERE server = ? AND album_id = ? AND id != ?", [l.server, l.albumId, l.id]));
        }
        if (others.length) throw new Error("media link: another link of this server names that album");
        const before = await this.linkById(l.id);
        await this.db.rawRun(
            "INSERT OR REPLACE INTO media_remote_album (id, server, remote_id, remote_uuid, album_id, root_id, rel_path, name, is_owner, share_scope, share_user_ids, recipient_right, sync_mode, last_state, remote_write_date, last_removal_id, gone, sharing_unconfirmed, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                l.id, l.server, l.remoteId, l.remoteUuid, l.albumId, l.rootId, l.relPath, l.name, l.isOwner ? 1 : 0,
                l.sharing.scope, JSON.stringify(l.sharing.userIds), l.sharing.right, l.sharing.mode,
                l.lastState === null ? null : JSON.stringify(l.lastState),
                l.remoteWriteDate, l.lastRemovalId, l.gone, l.sharingUnconfirmed ? 1 : 0, l.updatedAt,
            ]);
        await this.dropStaleRefusals(before, l);
    }

    /** The create answered: the link names its remote album. */
    async setRemote(id: string, remoteId: number, remoteUuid: string): Promise<void> {
        const before = await this.linkById(id);
        await this.db.rawRun("UPDATE media_remote_album SET remote_id = ?, remote_uuid = ?, updated_at = ? WHERE id = ?",
            [remoteId, remoteUuid, this.stamp(), id]);
        if (before) await this.dropStaleRefusals(before, { ...before, remoteId });
    }

    /** The remote album now has a local album (a download made it, or the person linked one). */
    async attachLocal(id: string, albumId: string, rootId: string, relPath: string): Promise<void> {
        const before = await this.linkById(id);
        await this.db.rawRun("UPDATE media_remote_album SET album_id = ?, root_id = ?, rel_path = ?, updated_at = ? WHERE id = ?",
            [albumId, rootId, relPath, this.stamp(), id]);
        if (before) await this.dropStaleRefusals(before, { ...before, albumId, rootId, relPath });
    }

    async setLastState(id: string, summary: AlbumSummary | null, writeDate: string | null): Promise<void> {
        await this.db.rawRun("UPDATE media_remote_album SET last_state = ?, remote_write_date = ?, updated_at = ? WHERE id = ?",
            [summary === null ? null : JSON.stringify(summary), writeDate, this.stamp(), id]);
    }

    /** The sharing and name the server answered for a linked album, with whether that sharing still needs confirming. */
    async setSharing(id: string, name: string, isOwner: boolean, sharing: Sharing, unconfirmed: boolean): Promise<void> {
        await this.db.rawRun(
            "UPDATE media_remote_album SET name = ?, is_owner = ?, share_scope = ?, share_user_ids = ?, recipient_right = ?, sync_mode = ?, sharing_unconfirmed = ?, updated_at = ? WHERE id = ?",
            [name, isOwner ? 1 : 0, sharing.scope, JSON.stringify(sharing.userIds), sharing.right, sharing.mode, unconfirmed ? 1 : 0, this.stamp(), id]);
    }

    /**
     * After mobile_albums of server answered present: a linked album listed
     * as deleted reads "deleted", one no longer listed "unshared", one
     * listed again and active loses its mark. Links whose create never
     * answered (remoteId null) are left as they are.
     */
    async markGone(server: string, present: RemoteAlbum[]): Promise<void> {
        const byId = new Map(present.map((a) => [a.id, a]));
        for (const l of await this.linksOfServer(server)) {
            if (l.remoteId === null) continue;
            const a = byId.get(l.remoteId);
            const gone: GoneReason | null = !a ? "unshared" : a.deleted ? "deleted" : null;
            if (gone === l.gone) continue;
            await this.db.rawRun("UPDATE media_remote_album SET gone = ?, updated_at = ? WHERE id = ?", [gone, this.stamp(), l.id]);
        }
    }

    async deleteLink(id: string): Promise<void> {
        const before = await this.linkById(id);
        await this.db.rawRun("DELETE FROM media_remote_album WHERE id = ?", [id]);
        await this.dropStaleRefusals(before, null);
    }

    /** A root left the library: its albums lose their local side, never their link, and its hashes and refusals go. */
    async forgetRoot(rootId: string): Promise<void> {
        await this.db.rawRun(
            "UPDATE media_remote_album SET album_id = ?, root_id = ?, rel_path = ?, updated_at = ? WHERE root_id = ?",
            [null, null, null, this.stamp(), rootId]);
        await this.db.rawRun("DELETE FROM media_file_hash WHERE root_id = ?", [rootId]);
        await this.db.rawRun("DELETE FROM media_odoo_refusal WHERE root_id = ?", [rootId]);
    }

    /** The files server skipped on a send of albumId; a row of an unknown reason is left out. */
    async refusalsOf(server: string, albumId: string): Promise<FileRefusal[]> {
        const rows: RefusalRow[] = await this.db.rawQuery(
            "SELECT * FROM media_odoo_refusal WHERE server = ? AND album_id = ? ORDER BY file_name", [server, albumId]);
        const out: FileRefusal[] = [];
        for (const r of rows) {
            const reason = REFUSALS.find((x) => x === r.reason);
            if (!reason) continue;
            out.push({
                server: r.server, albumId: r.album_id, remoteId: r.remote_id, fileName: r.file_name, rootId: r.root_id, size: r.size, mtime: r.mtime,
                reason, refusedAt: r.refused_at,
            });
        }
        return out;
    }

    /** Records r, replacing the refusal of the same server, album and file name. */
    async putRefusal(r: FileRefusal): Promise<void> {
        await this.db.rawRun(
            "INSERT OR REPLACE INTO media_odoo_refusal (server, album_id, remote_id, file_name, root_id, size, mtime, reason, refused_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [r.server, r.albumId, r.remoteId, r.fileName, r.rootId, r.size, r.mtime, r.reason, r.refusedAt]);
    }

    /** Drops the refusal of a file: it changed, left the album, or a later send took it. */
    async dropRefusal(server: string, albumId: string, fileName: string): Promise<void> {
        await this.db.rawRun(
            "DELETE FROM media_odoo_refusal WHERE server = ? AND album_id = ? AND file_name = ?", [server, albumId, fileName]);
    }

    /** The hashes of an album's files, by file name. */
    async hashesOf(albumId: string): Promise<Map<string, FileHash>> {
        const rows: HashRow[] = await this.db.rawQuery("SELECT * FROM media_file_hash WHERE album_id = ?", [albumId]);
        return new Map(rows.map((r) => [r.file_name, rowToHash(r)]));
    }

    async putHash(h: FileHash): Promise<void> {
        await this.db.rawRun(
            "INSERT OR REPLACE INTO media_file_hash (album_id, file_name, root_id, size, mtime, sha256, hashed_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [h.albumId, h.fileName, h.rootId, h.size, h.mtime, h.sha256, h.hashedAt]);
    }

    /** h's SHA-256 when track still has the size and mtime it was computed for, else null. */
    static validHash(h: FileHash | undefined, track: Pick<MediaTrack, "size" | "lastModified">): string | null {
        if (!h || track.size === null || track.lastModified === null) return null;
        return h.size === track.size && h.mtime === track.lastModified ? h.sha256 : null;
    }
}
