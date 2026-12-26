import type { DatabaseService } from "../../databaseService";
import type { MediaTrack } from "../mediaLibraryStore";
import type { AlbumSummary } from "./albumSyncState";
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
 *
 * A hash is valid only while the file's size and mtime equal the ones it
 * was computed for, the library's signature of the file (validHash).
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
        await this.db.rawRun(
            "INSERT OR REPLACE INTO media_remote_album (id, server, remote_id, remote_uuid, album_id, root_id, rel_path, name, is_owner, share_scope, share_user_ids, recipient_right, sync_mode, last_state, remote_write_date, last_removal_id, gone, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                l.id, l.server, l.remoteId, l.remoteUuid, l.albumId, l.rootId, l.relPath, l.name, l.isOwner ? 1 : 0,
                l.sharing.scope, JSON.stringify(l.sharing.userIds), l.sharing.right, l.sharing.mode,
                l.lastState === null ? null : JSON.stringify(l.lastState),
                l.remoteWriteDate, l.lastRemovalId, l.gone, l.updatedAt,
            ]);
    }

    /** The create answered: the link names its remote album. */
    async setRemote(id: string, remoteId: number, remoteUuid: string): Promise<void> {
        await this.db.rawRun("UPDATE media_remote_album SET remote_id = ?, remote_uuid = ?, updated_at = ? WHERE id = ?",
            [remoteId, remoteUuid, this.stamp(), id]);
    }

    /** The remote album now has a local album (a download made it, or the person linked one). */
    async attachLocal(id: string, albumId: string, rootId: string, relPath: string): Promise<void> {
        await this.db.rawRun("UPDATE media_remote_album SET album_id = ?, root_id = ?, rel_path = ?, updated_at = ? WHERE id = ?",
            [albumId, rootId, relPath, this.stamp(), id]);
    }

    async setLastState(id: string, summary: AlbumSummary | null, writeDate: string | null): Promise<void> {
        await this.db.rawRun("UPDATE media_remote_album SET last_state = ?, remote_write_date = ?, updated_at = ? WHERE id = ?",
            [summary === null ? null : JSON.stringify(summary), writeDate, this.stamp(), id]);
    }

    /** The sharing and name the server answered for a linked album. */
    async setSharing(id: string, name: string, isOwner: boolean, sharing: Sharing): Promise<void> {
        await this.db.rawRun(
            "UPDATE media_remote_album SET name = ?, is_owner = ?, share_scope = ?, share_user_ids = ?, recipient_right = ?, sync_mode = ?, updated_at = ? WHERE id = ?",
            [name, isOwner ? 1 : 0, sharing.scope, JSON.stringify(sharing.userIds), sharing.right, sharing.mode, this.stamp(), id]);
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
        await this.db.rawRun("DELETE FROM media_remote_album WHERE id = ?", [id]);
    }

    /** A root left the library: its albums lose their local side, never their link, and its hashes go. */
    async forgetRoot(rootId: string): Promise<void> {
        await this.db.rawRun(
            "UPDATE media_remote_album SET album_id = ?, root_id = ?, rel_path = ?, updated_at = ? WHERE root_id = ?",
            [null, null, null, this.stamp(), rootId]);
        await this.db.rawRun("DELETE FROM media_file_hash WHERE root_id = ?", [rootId]);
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
