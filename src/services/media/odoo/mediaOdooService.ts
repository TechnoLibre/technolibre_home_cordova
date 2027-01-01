import { v4 as uuidv4 } from "uuid";

import { t } from "../../../i18n";
import type { Application, ApplicationID } from "../../../models/application";
import { syncConfigIdFor } from "../../../models/syncConfig";
import {
    FINISHED_STATES,
    type BatchDoneEvent,
    type HashedEvent,
    type HashProgressEvent,
    type KeyNeededEvent,
    type MediaSyncPluginApi,
    type TransferJobInfo,
    type TransferProgressEvent,
    type TransferStateEvent,
    type UploadFile,
} from "../../../plugins/mediaSyncPlugin";
import { normalizeOdooUrl } from "../../../utils/odooUrl";
import type { CapabilityService } from "../../odoo/capabilityService";
import { assertUrlAllowed, isHttpAllowed } from "../../odoo/httpPolicy";
import { credentialsOf, type KeyGuard, type SyncCredentials } from "../../odoo/odooRpcClient";
import { albumIdOf, sha256Hex } from "../mediaIds";
import { validFolderName, writableRoots } from "../mediaImportService";
import type { MediaAlbum, MediaLibraryStore, MediaTrack } from "../mediaLibraryStore";
import {
    compareAlbum,
    markRefused,
    summarize,
    type AlbumSummary,
    type FileState,
    type LocalFile,
    type OdooSkip,
    type Refusal,
} from "./albumSyncState";
import {
    PairingRequiredError,
    type AlbumStateAnswer,
    type MediaOdooApi,
    type RemoteAlbum,
    type Sharing,
    type Space,
} from "./mediaOdooApi";
import { allowMetered, setAllowMetered, setLastServer } from "./mediaOdooPrefs";
import { mediaServers, type MediaServer } from "./mediaOdooServers";
import type { MediaRemoteStore, RemoteLink } from "./mediaRemoteStore";
import { nameKey, sendRefusal } from "./odooNames";

/**
 * Sends library albums to Odoo and keeps the native transfers fed.
 *
 * The control plane runs here (MediaOdooApi in key mode); the bytes move
 * natively (MediaSyncPlugin). An album created here is created once per
 * client uuid: the link row is written first with that uuid as its id, so
 * a create cut short is retried under the same uuid and the server answers
 * the same album, with the sharing of that first create. A link whose
 * remote album was deleted gets a new uuid, since the old one would hand
 * back the archived album.
 *
 * A send never uploads under a sharing the person did not choose: the
 * sharing chosen with it is compared with the one the server holds and
 * applied (share) before the link is written, so a sharing the server
 * does not keep leaves the album unlinked and the next send asks again;
 * an album of mine of the same name shared beyond my devices takes files
 * only with its sharing confirmed, and so does a link to an album of mine
 * shared beyond my devices under a sharing never confirmed
 * (sharingUnconfirmed): one a download wrote, or one whose sharing the
 * server now holds differs from the last confirmed (each view and each
 * download compare them). A send checks the flag again after its view, so
 * a sharing changed meanwhile stops it. An album shared with me takes
 * files under its owner's sharing: the right add gates it, and its
 * recipients are not mine to confirm. A view, a link and a send belong to
 * one server: a link of another one is refused.
 *
 * The pairing key goes to native memory only (handToNative), with the
 * http policy checked here and again natively. Native code loses it with
 * the process, so the app hands it again at its start and on each return
 * (resumeAtStart), and at once when a renewal elsewhere replaced it
 * (keyRenewed). A key native code reports refused is renewed by force
 * only when it is the key last handed, once per handed key; a key missing
 * or already replaced is handed again without forcing a new rotation.
 *
 * Finished jobs are reconciled from jobs() as well as from the events,
 * which are lost while the WebView is gone: a download batch rescans its
 * root, links the folder it made and caches its files' hashes; an upload
 * caches the hash computed natively, and one Odoo skipped (name taken, not
 * media, …) stores that refusal, so it outlives the job: the file reads
 * refused, in the remote album it was sent into only, until its size or
 * mtime change or a later send takes it. Each step can run twice without
 * harm, and markProcessed records it.
 */

export interface SendPlan {
    files: UploadFile[];
    skipped: Array<{ name: string; reason: Refusal | "conflict" | "removed_in_odoo" }>;
    bytes: number;
}

export interface AlbumOdooView {
    server: MediaServer;
    album: MediaAlbum;
    tracks: MediaTrack[];
    link: RemoteLink | null;
    state: AlbumStateAnswer | null;
    files: FileState[];
    summary: AlbumSummary;
    /** One of my remote albums of the same name, not linked yet: offered instead of a twin. */
    sameName: RemoteAlbum | null;
    space: Space | null;
}

/**
 * How a send reaches Odoo: a new album with the sharing chosen, an album
 * of the same name (with the sharing confirmed when it is shared beyond my
 * devices), or the album already linked.
 */
export type SendChoice = { sharing: Sharing } | { linkTo: number; sharing?: Sharing } | { link: RemoteLink };

/**
 * Where a download goes: the local album linked to the remote one, a
 * local album of the same name on a writable root, or a new folder at the
 * top of a writable root. rootName and name are what a list shows.
 */
export type DownloadTarget =
    | { kind: "linked"; albumId: string; rootName: string; name: string }
    | { kind: "same_name"; albumId: string; rootName: string; name: string }
    | { kind: "new"; rootId: string; rootName: string; folder: string };

/** A remote album as one server listed it: server is that server's key. */
export type ServerAlbum = RemoteAlbum & { server: string };

export interface DownloadResult {
    batchId: string;
    files: number;
    bytes: number;
    skipped: Array<{ name: string; reason: "conflict" | "synced" }>;
    started: boolean;
}

export type MediaOdooEvent =
    | { kind: "state"; data: TransferStateEvent }
    | { kind: "progress"; data: TransferProgressEvent }
    | { kind: "batch"; data: BatchDoneEvent | { batchId: string; started: boolean } }
    | { kind: "key"; data: { server: string; refused: boolean } }
    | { kind: "removed"; data: { server: string } }
    | { kind: "hash"; data: HashProgressEvent };

export interface MediaOdooDeps {
    apps: { getApps(): Promise<Application[]> };
    api: Pick<MediaOdooApi, "albums" | "createAlbum" | "share" | "albumState" | "space" | "searchUsers">;
    capabilities: Pick<CapabilityService, "ensure">;
    keys: Pick<KeyGuard, "fresh">;
    store: Pick<
        MediaRemoteStore,
        | "linksOfAlbum" | "linkOf" | "linksOfServer" | "putLink" | "setRemote" | "attachLocal" | "setLastState"
        | "setSharing" | "markGone" | "deleteLink" | "hashesOf" | "putHash" | "refusalsOf" | "putRefusal"
        | "dropRefusal"
    >;
    library: Pick<MediaLibraryStore, "getAlbum" | "listTracks" | "getRoot" | "listRoots" | "rootAlbums">;
    rescan: (rootId: string) => Promise<unknown>;
    plugin: MediaSyncPluginApi;
    /** Whether the native plugin exists (Android). */
    available: () => boolean;
    online: () => boolean;
    uuid?: () => string;
    now?: () => Date;
}

/** The keys of TransferStrings, the texts of the native service. */
export const NATIVE_STRING_KEYS = [
    "channel", "sending", "receiving", "files", "pause", "resume", "cancel", "waiting_network", "key_needed",
    "time_limit", "no_space", "quota_exceeded", "server_full", "denied", "done", "failed",
] as const;

const NO_STATE: Pick<AlbumStateAnswer, "tracks" | "removals" | "removalsTruncated"> = { tracks: [], removals: [], removalsTruncated: false };

/** The skips of Odoo that mark a file refused: what Odoo would answer again for the same bytes. */
const ODOO_SKIPS: readonly Refusal[] = ["bad_name", "not_media", "too_large", "name_taken"];

/** Whether a and b share alike: users as a set (scope users only), the right outside my devices only. */
export function sameSharing(a: Sharing, b: Sharing): boolean {
    if (a.scope !== b.scope || a.mode !== b.mode) return false;
    if (a.scope !== "devices" && a.right !== b.right) return false;
    if (a.scope !== "users") return true;
    const x = [...new Set(a.userIds)].sort((p, q) => p - q);
    const y = [...new Set(b.userIds)].sort((p, q) => p - q);
    return x.length === y.length && x.every((v, i) => v === y[i]);
}

/** Whether a send into an album needs its sharing confirmed: one of mine shared beyond my devices. */
function asksConfirmation(isOwner: boolean, sharing: Sharing): boolean {
    return isOwner && sharing.scope !== "devices";
}

/**
 * Whether a link stored as prev (null when there is none yet) reads
 * unconfirmed once the server holds sharing for the album: an album that
 * asks confirmation, never confirmed before or held under another sharing
 * than the last stored.
 */
function unconfirmedUnder(prev: RemoteLink | null, isOwner: boolean, sharing: Sharing): boolean {
    if (!asksConfirmation(isOwner, sharing)) return false;
    return !prev || prev.sharingUnconfirmed || !sameSharing(prev.sharing, sharing);
}

/** The server did not keep the sharing chosen for a send or a share: nothing was uploaded. */
export class SharingNotAppliedError extends Error {
    constructor() {
        super("media: sharing not applied");
        this.name = "SharingNotAppliedError";
    }
}

/** An album of the same name shared beyond my devices was chosen without its sharing confirmed. */
export class SharingNotConfirmedError extends Error {
    constructor() {
        super("media: sharing not confirmed");
        this.name = "SharingNotConfirmedError";
    }
}

export class KeyNotHandedError extends Error {
    constructor() {
        super(t("media.odoo.key_unusable"));
        this.name = "KeyNotHandedError";
    }
}

function finished(j: TransferJobInfo): boolean {
    return FINISHED_STATES.includes(j.state);
}

/** A link belongs to the server it was made on; any other refuses it. */
function assertServer(link: RemoteLink, server: Pick<MediaServer, "key">): void {
    if (link.server !== server.key) throw new Error("media: link of another server");
}

/** A remote album belongs to the server that listed it; any other refuses it (its id means another album there). */
function assertRemoteServer(remote: ServerAlbum, server: Pick<MediaServer, "key">): void {
    if (remote.server !== server.key) throw new Error("media: album of another server");
}

function metaOf(track: MediaTrack): UploadFile["meta"] {
    const meta: NonNullable<UploadFile["meta"]> = {};
    if (track.title) meta.title = track.title;
    if (track.artist) meta.artist = track.artist;
    if (track.durationMs && track.durationMs > 0) meta.duration = track.durationMs / 1000;
    return Object.keys(meta).length ? meta : null;
}

export class MediaOdooService {
    readonly listeners = new Set<(e: MediaOdooEvent) => void>();
    private attached = false;
    private removedBuild = false;
    /** The SHA-256 of the key last handed per server, memory only. */
    private readonly handed = new Map<string, string>();
    /** The handed keys a forced renewal was already asked for. */
    private readonly forced = new Set<string>();
    private hashing: string | null = null;
    private readonly uuid: () => string;
    private readonly now: () => Date;

    constructor(private readonly deps: MediaOdooDeps) {
        this.uuid = deps.uuid ?? uuidv4;
        this.now = deps.now ?? (() => new Date());
    }

    private emit(e: MediaOdooEvent): void {
        for (const l of this.listeners) {
            try {
                l(e);
            } catch (err) {
                console.warn("[media odoo] listener failed:", err instanceof Error ? err.message : err);
            }
        }
    }

    /** Whether this build and platform carry the native transfers. */
    async nativeAvailable(): Promise<boolean> {
        if (!this.deps.available() || this.removedBuild) return false;
        try {
            const { available } = await this.deps.plugin.available();
            this.removedBuild = !available;
            return available;
        } catch {
            return false;
        }
    }

    /** Adds the plugin's listeners once and hands the native service its texts. */
    async attach(): Promise<void> {
        if (this.attached || !(await this.nativeAvailable())) return;
        this.attached = true;
        const p = this.deps.plugin;
        await p.addListener("transferState", (e) => void this.onTransferState(e));
        await p.addListener("transferProgress", (e) => this.emit({ kind: "progress", data: e }));
        await p.addListener("keyNeeded", (e: KeyNeededEvent) => void this.onKeyNeeded(e.server, e.reason));
        await p.addListener("batchDone", (e) => void this.onBatchDone(e));
        await p.addListener("hashed", (e) => void this.onHashed(e));
        await p.addListener("hashProgress", (e) => this.emit({ kind: "hash", data: e }));
        const strings: Record<string, string> = {};
        for (const k of NATIVE_STRING_KEYS) strings[k] = t(`media.odoo.native.${k}`);
        await p.setStrings({ strings }).catch((e) => console.warn("[media odoo] native texts not set:", e));
    }

    async servers(): Promise<MediaServer[]> {
        return mediaServers(await this.deps.apps.getApps(), this.deps.capabilities, this.deps.online(), this.now());
    }

    /** The server of an id, without probing: null when no app has it. */
    private async serverOf(key: string): Promise<{ key: string; app: Application; creds: SyncCredentials } | null> {
        for (const app of await this.deps.apps.getApps()) {
            if (syncConfigIdFor(app.url, app.username, app.database) === key) {
                return { key, app, creds: credentialsOf(app, app.database) };
            }
        }
        return null;
    }

    private requirePaired(server: Pick<MediaServer, "app">): void {
        if (server.app.authMode !== "apikey") throw new PairingRequiredError();
    }

    private async linkOfAlbum(albumId: string, server: string): Promise<RemoteLink | null> {
        return (await this.deps.store.linksOfAlbum(albumId)).find((l) => l.server === server) ?? null;
    }

    /** The album's local files, with the hashes still valid for them. */
    private async localFiles(albumId: string): Promise<{ tracks: MediaTrack[]; files: LocalFile[] }> {
        const tracks = await this.deps.library.listTracks(albumId);
        const hashes = await this.deps.store.hashesOf(albumId);
        const files = tracks.map((tr) => {
            const h = hashes.get(tr.fileName);
            const valid = h && tr.size !== null && tr.lastModified !== null && h.size === tr.size && h.mtime === tr.lastModified;
            return { name: tr.fileName, uri: tr.uri, size: tr.size, mtime: tr.lastModified, sha256: valid ? h.sha256 : null };
        });
        return { tracks, files };
    }

    /**
     * The album against server: its link, the server's albums (marking a
     * link gone), the album state when linked and not gone, the local files
     * with their valid hashes, compared and summarized (and the summary
     * kept for the library list).
     */
    async view(albumId: string, server: MediaServer): Promise<AlbumOdooView> {
        this.requirePaired(server);
        const album = await this.deps.library.getAlbum(albumId);
        if (!album) throw new Error("media: no such album");
        const remotes = await this.deps.api.albums(server.creds);
        await this.deps.store.markGone(server.key, remotes);
        const link = await this.linkOfAlbum(albumId, server.key);
        const linked = !!link && link.remoteId !== null && !link.gone;
        const state = linked && link.remoteId !== null ? await this.deps.api.albumState(server.creds, link.remoteId) : null;
        const { tracks, files: local } = await this.localFiles(albumId);
        const remoteId = linked && link.remoteId !== null ? link.remoteId : null;
        const files = markRefused(compareAlbum(local, state ?? NO_STATE), await this.odooSkips(albumId, server.key, remoteId, tracks));
        const summary = summarize(files, { linked: !!state, hasLocal: true, gone: link?.gone ?? null });
        if (link) {
            await this.deps.store.setLastState(link.id, summary, state?.album.writeDate ?? null);
            if (state) {
                const a = state.album;
                await this.deps.store.setSharing(link.id, a.name, a.isOwner, a.sharing, unconfirmedUnder(link, a.isOwner, a.sharing));
            }
        }
        let sameName: RemoteAlbum | null = null;
        if (!linked) {
            const key = nameKey(album.name);
            for (const r of remotes) {
                if (!r.isOwner || r.deleted || nameKey(r.name) !== key) continue;
                if (await this.deps.store.linkOf(server.key, r.id)) continue;
                sameName = r;
                break;
            }
        }
        const space = state?.space ?? (await this.deps.api.space(server.creds).catch(() => null));
        const fresh = link ? await this.linkOfAlbum(albumId, server.key) : null;
        return { server, album, tracks, link: fresh, state, files, summary, sameName, space };
    }

    /**
     * The files of albumId that server skipped on a send into remote album
     * remoteId, the one the album is linked to now (none when null): the
     * refusals stored for it, minus those whose file left the album or
     * changed size or mtime (dropped here), plus the finished upload jobs
     * into it native code still holds that are not reconciled yet. A
     * refusal of another remote album never applies.
     */
    private async odooSkips(albumId: string, server: string, remoteId: number | null, tracks: MediaTrack[]): Promise<OdooSkip[]> {
        if (remoteId === null) return [];
        const byName = new Map(tracks.map((tr) => [tr.fileName, tr]));
        const out: OdooSkip[] = [];
        for (const r of await this.deps.store.refusalsOf(server, albumId)) {
            if (r.remoteId !== remoteId) continue;
            const tr = byName.get(r.fileName);
            if (!tr || tr.size !== r.size || tr.lastModified !== r.mtime) {
                await this.deps.store.dropRefusal(server, albumId, r.fileName);
                continue;
            }
            out.push({ name: r.fileName, size: r.size, mtime: r.mtime, reason: r.reason });
        }
        if (!(await this.nativeAvailable())) return out;
        const { jobs } = await this.deps.plugin.jobs();
        for (const j of jobs) {
            if (j.direction !== "up" || j.server !== server || j.albumId !== remoteId || j.localAlbumId !== albumId || !finished(j)) continue;
            const reason = ODOO_SKIPS.find((r) => r === j.reason);
            if (reason) out.push({ name: j.name, size: j.size, mtime: j.mtime, reason });
        }
        return out;
    }

    /**
     * Hashes natively the files of the album whose cached hash is stale,
     * and stores them. onProgress gets the files done and their count.
     */
    async hashAlbum(albumId: string, onProgress: (done: number, total: number) => void): Promise<void> {
        const album = await this.deps.library.getAlbum(albumId);
        if (!album) return;
        const { tracks, files } = await this.localFiles(albumId);
        const stale = tracks.filter((tr, i) => files[i].sha256 === null && tr.size !== null && tr.lastModified !== null);
        if (!stale.length) return;
        const hashId = this.uuid();
        this.hashing = hashId;
        const listener = (e: MediaOdooEvent) => {
            if (e.kind === "hash" && e.data.hashId === hashId) onProgress(e.data.index, stale.length);
        };
        this.listeners.add(listener);
        try {
            const { hashes } = await this.deps.plugin.hashFiles({
                hashId,
                files: stale.map((tr) => ({ uri: tr.uri, size: tr.size ?? 0, mtime: tr.lastModified ?? 0 })),
            });
            for (let i = 0; i < stale.length; i++) {
                const h = hashes[i];
                const tr = stale[i];
                if (!h?.sha256 || tr.size === null || tr.lastModified === null) continue;
                await this.deps.store.putHash({
                    albumId, fileName: tr.fileName, rootId: album.rootId, size: tr.size, mtime: tr.lastModified,
                    sha256: h.sha256, hashedAt: this.now().toISOString(),
                });
            }
            onProgress(stale.length, stale.length);
        } finally {
            this.listeners.delete(listener);
            if (this.hashing === hashId) this.hashing = null;
        }
    }

    /** Stops the hash under way, if any (the page left). */
    cancelHashing(): void {
        if (this.hashing) void this.deps.plugin.cancelHash({ hashId: this.hashing }).catch(() => {});
    }

    /**
     * What a send of view moves: the files to send and those unchecked,
     * minus the names, kinds and sizes Odoo refuses; a conflict and a file
     * removed in Odoo are skipped unless resend names it (removed only).
     * A hash known here goes along; an unknown one is computed natively.
     */
    planSend(view: AlbumOdooView, resend: string[] = []): SendPlan {
        const again = new Set(resend.map(nameKey));
        const tracks = new Map(view.tracks.map((tr) => [tr.fileName, tr]));
        const plan: SendPlan = { files: [], skipped: [], bytes: 0 };
        for (const f of view.files) {
            const l = f.local;
            if (!l) continue;
            if (f.status === "synced" || f.status === "to_download") continue;
            if (f.status === "conflict") {
                plan.skipped.push({ name: l.name, reason: "conflict" });
                continue;
            }
            if (f.status === "removed_in_odoo" && !again.has(f.key)) {
                plan.skipped.push({ name: l.name, reason: "removed_in_odoo" });
                continue;
            }
            const refusal = f.refusal ?? sendRefusal(l.name, l.size);
            if (refusal) {
                plan.skipped.push({ name: l.name, reason: refusal });
                continue;
            }
            const tr = tracks.get(l.name);
            plan.files.push({
                uri: l.uri, name: l.name, size: l.size, mtime: l.mtime ?? 0, sha256: l.sha256,
                meta: tr ? metaOf(tr) : null,
            });
            plan.bytes += l.size ?? 0;
        }
        return plan;
    }

    /**
     * The link a send goes through, made or renewed as choice says, with
     * the sharing chosen made the remote album's first. Nothing that lets
     * files go is written before the server keeps that sharing: a link to
     * an album of the same name is written only then, and a new album's
     * row keeps no remote id until then (it holds only the client uuid,
     * which reads not linked, so the next send opens the sheet again and
     * retries the create under that uuid). A link of another server, an
     * album of the same name shared beyond my devices without its sharing
     * confirmed, a link whose sharing is unconfirmed (sharingUnconfirmed,
     * as stored) chosen without a sharing, and a choice of another remote
     * album than the one the album is linked to are refused before
     * anything is written; that sharing, once chosen, confirms the link.
     */
    private async resolveLink(album: MediaAlbum, server: MediaServer, choice: SendChoice): Promise<RemoteLink> {
        const store = this.deps.store;
        if ("link" in choice) {
            assertServer(choice.link, server);
            const stored = (await store.linksOfAlbum(album.id)).find((l) => l.id === choice.link.id);
            if ((stored ?? choice.link).sharingUnconfirmed) throw new SharingNotConfirmedError();
            return choice.link;
        }
        const remotes = await this.deps.api.albums(server.creds);
        await store.markGone(server.key, remotes);
        let link = await this.linkOfAlbum(album.id, server.key);
        if (link?.gone === "deleted") {
            await store.deleteLink(link.id);
            link = null;
        }
        if (link && link.remoteId !== null && !link.gone) {
            if ("linkTo" in choice && choice.linkTo !== link.remoteId) throw new Error("media: album linked to another remote album");
            if (!choice.sharing) {
                if (link.sharingUnconfirmed) throw new SharingNotConfirmedError();
                return link;
            }
            const held = remotes.find((x) => x.id === link?.remoteId)?.sharing ?? null;
            const kept = await this.applySharing(server, link.remoteId, held, choice.sharing);
            const now = kept ?? { name: link.name, isOwner: link.isOwner, sharing: held ?? choice.sharing };
            await store.setSharing(link.id, now.name, now.isOwner, now.sharing, false);
            return { ...link, name: now.name, isOwner: now.isOwner, sharing: now.sharing, sharingUnconfirmed: false };
        }
        const stamp = this.now().toISOString();
        if ("linkTo" in choice) {
            const r = remotes.find((x) => x.id === choice.linkTo);
            if (!r) throw new Error("media: no such remote album");
            if (asksConfirmation(r.isOwner, r.sharing) && !choice.sharing) throw new SharingNotConfirmedError();
            const kept = choice.sharing ? await this.applySharing(server, r.id, r.sharing, choice.sharing) : null;
            const now = kept ?? r;
            if (link) await store.deleteLink(link.id);
            const made: RemoteLink = {
                id: this.uuid(), server: server.key, remoteId: r.id, remoteUuid: r.uuid, albumId: album.id,
                rootId: album.rootId, relPath: album.relPath, name: now.name, isOwner: now.isOwner, sharing: now.sharing,
                lastState: null, remoteWriteDate: r.writeDate, lastRemovalId: 0, gone: null, sharingUnconfirmed: false,
                updatedAt: stamp,
            };
            await store.putLink(made);
            return made;
        }
        if (!link) {
            link = {
                id: this.uuid(), server: server.key, remoteId: null, remoteUuid: null, albumId: album.id,
                rootId: album.rootId, relPath: album.relPath, name: album.name, isOwner: true, sharing: choice.sharing,
                lastState: null, remoteWriteDate: null, lastRemovalId: 0, gone: null, sharingUnconfirmed: false,
                updatedAt: stamp,
            };
            await store.putLink(link);
        }
        const made = await this.deps.api.createAlbum(server.creds, album.name, choice.sharing, link.id);
        // A create retried under its client uuid answers the album of the first try, with that try's sharing
        const held = (await this.deps.api.albumState(server.creds, made.id)).album;
        const kept = (await this.applySharing(server, made.id, held.sharing, choice.sharing)) ?? held;
        await store.setRemote(link.id, made.id, made.uuid);
        await store.setSharing(link.id, kept.name, kept.isOwner, kept.sharing, false);
        return { ...link, remoteId: made.id, remoteUuid: made.uuid, name: kept.name, isOwner: kept.isOwner, sharing: kept.sharing };
    }

    /**
     * Sends the album to server: the link (created with its client uuid,
     * or the remote album chosen) with the sharing chosen made the
     * album's (SharingNotAppliedError when the server keeps another), the
     * plan, the key handed, then one upload job per file. An empty plan
     * enqueues nothing (batchId ""). SharingNotConfirmedError when the view
     * taken after the link finds the album's sharing unconfirmed (changed
     * on the server meanwhile): nothing is enqueued.
     */
    async send(albumId: string, server: MediaServer, choice: SendChoice, resend?: string[]): Promise<{ batchId: string; plan: SendPlan; started: boolean }> {
        this.requirePaired(server);
        const album = await this.deps.library.getAlbum(albumId);
        if (!album) throw new Error("media: no such album");
        const link = await this.resolveLink(album, server, choice);
        const view = await this.view(albumId, server);
        if (view.link?.sharingUnconfirmed) throw new SharingNotConfirmedError();
        const plan = this.planSend(view, resend);
        setLastServer(server.key);
        if (!plan.files.length || link.remoteId === null) return { batchId: "", plan, started: false };
        if (!(await this.handToNative(server))) throw new KeyNotHandedError();
        const batchId = this.uuid();
        const { started } = await this.deps.plugin.enqueueUpload({
            batchId, server: server.key, albumId: link.remoteId, albumName: album.name, localAlbumId: albumId, files: plan.files,
        });
        this.emit({ kind: "batch", data: { batchId, started } });
        return { batchId, plan, started };
    }

    /**
     * Makes wanted the sharing of remote album remoteId, unless held (what
     * the server holds) is it already: null then, else the album as the
     * server kept it. SharingNotAppliedError when the server keeps another
     * sharing; nothing is stored here.
     */
    private async applySharing(server: MediaServer, remoteId: number, held: Sharing | null, wanted: Sharing): Promise<RemoteAlbum | null> {
        if (held && sameSharing(held, wanted)) return null;
        const kept = await this.deps.api.share(server.creds, remoteId, wanted);
        if (!sameSharing(kept.sharing, wanted)) throw new SharingNotAppliedError();
        return kept;
    }

    /**
     * Changes the sharing of a linked album and stores what the server
     * kept. Only the sharing chosen, kept as chosen, confirms the link:
     * another one kept is stored unconfirmed when it asks confirmation
     * (unconfirmedUnder), then SharingNotAppliedError. Answers the link as
     * stored.
     */
    async share(server: MediaServer, link: RemoteLink, sharing: Sharing): Promise<RemoteLink> {
        this.requirePaired(server);
        assertServer(link, server);
        if (link.remoteId === null) throw new Error("media: album not on Odoo yet");
        const album = await this.deps.api.share(server.creds, link.remoteId, sharing);
        const applied = sameSharing(album.sharing, sharing);
        const prev = (await this.deps.store.linkOf(server.key, link.remoteId)) ?? link;
        const unconfirmed = !applied && unconfirmedUnder(prev, album.isOwner, album.sharing);
        await this.deps.store.setSharing(link.id, album.name, album.isOwner, album.sharing, unconfirmed);
        if (!applied) throw new SharingNotAppliedError();
        return { ...link, name: album.name, isOwner: album.isOwner, sharing: album.sharing, sharingUnconfirmed: false };
    }

    /** The albums server lists for me, mine and those shared with me, deleted ones left out, with their link and last summary. */
    async remoteAlbums(server: MediaServer): Promise<Array<{ remote: ServerAlbum; link: RemoteLink | null; summary: AlbumSummary | null }>> {
        this.requirePaired(server);
        const remotes = await this.deps.api.albums(server.creds);
        await this.deps.store.markGone(server.key, remotes);
        const out = [];
        for (const remote of remotes) {
            if (remote.deleted) continue;
            const link = await this.deps.store.linkOf(server.key, remote.id);
            out.push({ remote: { ...remote, server: server.key }, link, summary: link?.lastState ?? null });
        }
        return out;
    }

    /**
     * Where remote may be downloaded: its linked album first (on a
     * writable root), then the local albums of the same name on writable
     * roots, then a new folder per writable root, named after the album
     * (« Album <id> » when that name cannot be a folder). A root that is not
     * a chosen folder held with write is never offered. A remote album
     * another server listed is refused.
     */
    async downloadTargets(server: MediaServer, remote: ServerAlbum): Promise<DownloadTarget[]> {
        assertRemoteServer(remote, server);
        const roots = writableRoots(await this.deps.library.listRoots());
        const writable = new Map(roots.map((r) => [r.id, r]));
        const out: DownloadTarget[] = [];
        const link = await this.deps.store.linkOf(server.key, remote.id);
        let linkedId: string | null = null;
        if (link?.albumId && link.rootId && writable.has(link.rootId)) {
            const album = await this.deps.library.getAlbum(link.albumId);
            if (album) {
                linkedId = album.id;
                out.push({ kind: "linked", albumId: album.id, rootName: writable.get(link.rootId)?.name ?? "", name: album.name });
            }
        }
        const key = nameKey(remote.name);
        for (const root of roots) {
            for (const album of await this.deps.library.rootAlbums(root.id)) {
                if (album.id !== linkedId && nameKey(album.name) === key) {
                    out.push({ kind: "same_name", albumId: album.id, rootName: root.name, name: album.name });
                }
            }
        }
        const folder = validFolderName(remote.name) ?? `Album ${remote.id}`;
        for (const root of roots) out.push({ kind: "new", rootId: root.id, rootName: root.name, folder });
        return out;
    }

    /**
     * Downloads remote into target: every track for a new folder, only the
     * missing ones for an album already here (synced and conflicting files
     * are left and listed). The link is written first, with the root, so
     * the batch's end attaches the folder it made. The link takes the
     * sharing the album state answers, unconfirmed (unconfirmedUnder) for
     * an album of mine shared beyond my devices that no link confirmed
     * under that very sharing, so a send through it shows the sharing
     * first; an album shared with me never asks. The key is handed, then
     * one download job per file. A remote album another server listed is
     * refused before any call.
     */
    async download(server: MediaServer, remote: ServerAlbum, target: DownloadTarget): Promise<DownloadResult> {
        this.requirePaired(server);
        assertRemoteServer(remote, server);
        const state = await this.deps.api.albumState(server.creds, remote.id);
        const store = this.deps.store;
        let rootId: string;
        let folder: { relPath: string } | { newAlbum: string };
        let tracks = state.tracks;
        const skipped: DownloadResult["skipped"] = [];
        let albumId: string | null = null;
        let relPath: string | null = null;
        if (target.kind === "new") {
            rootId = target.rootId;
            folder = { newAlbum: target.folder };
        } else {
            const album = await this.deps.library.getAlbum(target.albumId);
            if (!album) throw new Error("media: no such album");
            rootId = album.rootId;
            albumId = album.id;
            relPath = album.relPath;
            folder = { relPath: album.relPath };
            const { files: local } = await this.localFiles(album.id);
            const files = compareAlbum(local, state);
            tracks = [];
            for (const f of files) {
                if (!f.remote) continue;
                if (f.status === "to_download") tracks.push(f.remote);
                else if (f.status === "synced") skipped.push({ name: f.remote.name, reason: "synced" });
                else skipped.push({ name: f.remote.name, reason: "conflict" });
            }
        }
        const root = await this.deps.library.getRoot(rootId);
        if (!root || writableRoots([root]).length !== 1) throw new Error("media: the folder cannot be written");
        const existing = await store.linkOf(server.key, remote.id);
        const held = state.album;
        const link: RemoteLink = {
            id: existing?.id ?? this.uuid(), server: server.key, remoteId: remote.id, remoteUuid: remote.uuid,
            albumId, rootId, relPath, name: held.name, isOwner: held.isOwner, sharing: held.sharing,
            lastState: existing?.lastState ?? null, remoteWriteDate: remote.writeDate, lastRemovalId: existing?.lastRemovalId ?? 0,
            gone: null, sharingUnconfirmed: unconfirmedUnder(existing, held.isOwner, held.sharing),
            updatedAt: this.now().toISOString(),
        };
        await store.putLink(link);
        const bytes = tracks.reduce((n, tr) => n + tr.size, 0);
        if (!tracks.length) return { batchId: "", files: 0, bytes: 0, skipped, started: false };
        if (!(await this.handToNative(server))) throw new KeyNotHandedError();
        const batchId = this.uuid();
        const { started } = await this.deps.plugin.enqueueDownload({
            batchId, server: server.key, albumId: remote.id, albumName: remote.name, rootUri: root.uri, folder,
            files: tracks.map((tr) => ({ trackId: tr.id, name: tr.name, size: tr.size, sha256: tr.sha256 })),
        });
        this.emit({ kind: "batch", data: { batchId, started } });
        return { batchId, files: tracks.length, bytes, skipped, started };
    }

    /** Every job native code holds, the finished ones reconciled first (an event may have been lost). */
    async jobs(): Promise<TransferJobInfo[]> {
        if (!(await this.nativeAvailable())) return [];
        const { jobs } = await this.deps.plugin.jobs();
        await this.reconcile(jobs);
        return jobs;
    }

    async pause(batchId: string): Promise<void> {
        await this.deps.plugin.pause({ batchId });
    }

    /** Resumes a batch by hand: paused, a full phone and a lost folder too, its server's key handed first. */
    async resume(batchId: string, serverKey: string): Promise<void> {
        await this.handKeyOf(serverKey);
        await this.deps.plugin.resume({ batchId, automatic: false });
    }

    /** Cancels a batch: open uploads are aborted, unfinished download parts deleted. */
    async cancel(batchId: string): Promise<void> {
        await this.deps.plugin.cancel({ batchId });
    }

    /** Tries a stopped batch again (quota, full server, unreachable), its server's key handed first. */
    async retry(batchId: string, serverKey: string): Promise<void> {
        await this.handKeyOf(serverKey);
        await this.deps.plugin.retry({ batchId });
    }

    async clearFinished(batchId: string): Promise<void> {
        await this.deps.plugin.clearFinished({ batchId });
    }

    private async handKeyOf(serverKey: string): Promise<void> {
        const server = await this.serverOf(serverKey);
        if (server) await this.handToNative(server).catch((e) => console.warn("[media odoo] key not handed:", e instanceof Error ? e.name : typeof e));
    }

    /** The caller's space on server. */
    async space(server: MediaServer): Promise<Space> {
        this.requirePaired(server);
        return this.deps.api.space(server.creds);
    }

    /** Whether server's transfers may use mobile data; native code learns it with the key when jobs wait. */
    async setMetered(server: MediaServer, on: boolean): Promise<void> {
        setAllowMetered(server.key, on);
        if ((await this.unfinishedServers()).has(server.key)) await this.handToNative(server);
    }

    /** Internal users of server whose name matches term, to share an album with. */
    async searchUsers(server: MediaServer, term: string): Promise<Array<{ id: number; name: string }>> {
        this.requirePaired(server);
        return this.deps.api.searchUsers(server.creds, term);
    }

    /** Deletes one media file of a folder held with write, after the person confirmed it (MediaSync.deleteLocal checks again). */
    async deleteLocal(uri: string): Promise<void> {
        await this.deps.plugin.deleteLocal({ uri });
    }

    /**
     * Hands server's key to native memory, through the key guard (which
     * renews it when due, by force with refused). The http policy is
     * checked first (InsecureHttpError). False when the record cannot
     * serve: not paired, or the guard says stop.
     */
    async handToNative(server: Pick<MediaServer, "key" | "app" | "creds">, opts: { refused?: boolean } = {}): Promise<boolean> {
        const app = server.app;
        if (app.authMode !== "apikey" || !(await this.nativeAvailable())) return false;
        const url = normalizeOdooUrl(app.url);
        assertUrlAllowed(url);
        const creds = await this.deps.keys.fresh(server.creds, opts);
        if (!creds?.key) return false;
        await this.deps.plugin.setServer({
            server: server.key, url, username: app.username, db: app.database, uid: creds.key.uid, key: creds.key.key,
            deviceUuid: creds.key.deviceUuid, allowHttp: url.startsWith("http://") && isHttpAllowed(),
            allowMetered: allowMetered(server.key),
        });
        this.handed.set(server.key, await sha256Hex(creds.key.key));
        return true;
    }

    /**
     * Native code needs serverKey's key: missing (the process restarted)
     * hands it again; refused renews it by force only when it is the key
     * last handed, once per such key, and otherwise hands the newer one.
     * A renewal that gives nothing tells the listeners: the device must be
     * paired again, and nothing loops.
     */
    async onKeyNeeded(serverKey: string, reason: "missing" | "refused"): Promise<"renewed" | "refused"> {
        const server = await this.serverOf(serverKey);
        if (!server) return "refused";
        let refused = false;
        if (reason === "refused") {
            const last = this.handed.get(serverKey);
            const current = server.app.apiKey ? await sha256Hex(server.app.apiKey) : "";
            if (last !== undefined && last === current) {
                if (this.forced.has(last)) {
                    this.emit({ kind: "key", data: { server: serverKey, refused: true } });
                    return "refused";
                }
                this.forced.add(last);
                refused = true;
            }
        }
        let ok = false;
        try {
            ok = await this.handToNative(server, refused ? { refused: true } : {});
        } catch (e) {
            console.warn("[media odoo] key not handed:", e instanceof Error ? e.name : typeof e);
        }
        if (!ok) {
            this.emit({ kind: "key", data: { server: serverKey, refused: true } });
            return "refused";
        }
        return "renewed";
    }

    /** The servers of an app, by url and username. */
    private async keysOf(appId: ApplicationID): Promise<string[]> {
        return (await this.deps.apps.getApps())
            .filter((a) => a.url === appId.url && a.username === appId.username)
            .map((a) => syncConfigIdFor(a.url, a.username, a.database));
    }

    private async unfinishedServers(): Promise<Set<string>> {
        if (!(await this.nativeAvailable())) return new Set();
        const { jobs } = await this.deps.plugin.jobs();
        return new Set(jobs.filter((j) => !finished(j)).map((j) => j.server));
    }

    /** A renewal elsewhere replaced appId's key: native code gets the new one at once when it has jobs. */
    async keyRenewed(appId: ApplicationID): Promise<void> {
        const pending = await this.unfinishedServers();
        for (const key of await this.keysOf(appId)) {
            if (!pending.has(key)) continue;
            const server = await this.serverOf(key);
            if (server) await this.handToNative(server).catch(() => false);
        }
    }

    /** appId's device was revoked: native code forgets its key, and its jobs stay key_needed. */
    async revoked(appId: ApplicationID): Promise<void> {
        if (!(await this.nativeAvailable())) return;
        for (const key of await this.keysOf(appId)) {
            this.handed.delete(key);
            await this.deps.plugin.forgetServer({ server: key }).catch(() => {});
        }
    }

    /** An app was deleted: its server's jobs are cancelled (their uploads aborted) and its key forgotten. */
    async serverRemoved(serverKey: string): Promise<void> {
        if (!(await this.nativeAvailable())) return;
        const { jobs } = await this.deps.plugin.jobs();
        const batches = new Set(jobs.filter((j) => j.server === serverKey).map((j) => j.batchId));
        for (const batchId of batches) await this.deps.plugin.cancel({ batchId });
        this.handed.delete(serverKey);
        await this.deps.plugin.forgetServer({ server: serverKey }).catch(() => {});
        if (batches.size) this.emit({ kind: "removed", data: { server: serverKey } });
    }

    /**
     * At the app's start and on each return: jobs of a server no app has
     * are cancelled; every other server with an unfinished job gets its key
     * and then its own automatic resume; finished jobs are reconciled.
     * Nothing off Android or in a -PnoMediaOdoo build.
     */
    async resumeAtStart(): Promise<void> {
        if (!(await this.nativeAvailable())) return;
        const { jobs } = await this.deps.plugin.jobs();
        const pending = [...new Set(jobs.filter((j) => !finished(j)).map((j) => j.server))];
        for (const key of pending) {
            const server = await this.serverOf(key);
            if (!server) {
                await this.serverRemoved(key);
                continue;
            }
            let ok = false;
            try {
                ok = await this.handToNative(server);
            } catch (e) {
                console.warn("[media odoo] key not handed at start:", e instanceof Error ? e.name : typeof e);
            }
            if (ok) await this.deps.plugin.resume({ server: key, automatic: true });
        }
        await this.reconcile(jobs);
    }

    async onTransferState(e: TransferStateEvent): Promise<void> {
        this.emit({ kind: "state", data: e });
    }

    async onBatchDone(e: BatchDoneEvent): Promise<void> {
        this.emit({ kind: "batch", data: e });
        const { jobs } = await this.deps.plugin.jobs({ batchId: e.batchId });
        await this.reconcile(jobs);
    }

    async onHashed(e: HashedEvent): Promise<void> {
        if (!e.localAlbumId) return;
        const album = await this.deps.library.getAlbum(e.localAlbumId);
        if (!album) return;
        await this.deps.store.putHash({
            albumId: e.localAlbumId, fileName: e.name, rootId: album.rootId, size: e.size, mtime: e.mtime,
            sha256: e.sha256, hashedAt: this.now().toISOString(),
        });
    }

    /**
     * The finished jobs not processed yet: each finished download batch is
     * rescanned and linked (when its whole batch is finished), each done
     * upload with a hash caches it and drops the file's refusal, each upload
     * Odoo skipped stores its refusal, then all are marked processed.
     */
    async reconcile(jobs: TransferJobInfo[]): Promise<void> {
        const todo = jobs.filter((j) => finished(j) && !j.processed);
        if (!todo.length) return;
        const marked: string[] = [];
        for (const j of todo) {
            if (j.direction !== "up") continue;
            if (j.state === "done" && j.sha256 && j.localAlbumId) {
                await this.onHashed({ localAlbumId: j.localAlbumId, name: j.name, uri: j.uri ?? "", size: j.size, mtime: j.mtime, sha256: j.sha256 });
            }
            if (j.localAlbumId) await this.keepRefusal(j, j.localAlbumId);
            marked.push(j.id);
        }
        const downBatches = new Map<string, TransferJobInfo[]>();
        for (const j of todo) {
            if (j.direction !== "down") continue;
            const all = jobs.filter((x) => x.batchId === j.batchId);
            if (!all.every(finished)) continue;
            downBatches.set(j.batchId, all);
        }
        for (const batch of downBatches.values()) {
            await this.linkDownload(batch);
            for (const j of batch) if (!j.processed) marked.push(j.id);
        }
        if (marked.length) await this.deps.plugin.markProcessed({ jobIds: marked });
    }

    /** A finished upload j of local album albumId: Odoo's skip stored as the file's refusal, a done send drops it. */
    private async keepRefusal(j: TransferJobInfo, albumId: string): Promise<void> {
        if (j.state === "done") {
            await this.deps.store.dropRefusal(j.server, albumId, j.name);
            return;
        }
        const reason = ODOO_SKIPS.find((r) => r === j.reason);
        if (!reason) return;
        const album = await this.deps.library.getAlbum(albumId);
        if (!album) return;
        await this.deps.store.putRefusal({
            server: j.server, albumId, remoteId: j.albumId, fileName: j.name, rootId: album.rootId, size: j.size, mtime: j.mtime, reason,
            refusedAt: this.now().toISOString(),
        });
    }

    /**
     * A finished download batch: its root rescanned, its link attached to
     * the folder, the hash of each file cached when the file rescanned has
     * the size the job fetched (another size is other bytes).
     */
    private async linkDownload(batch: TransferJobInfo[]): Promise<void> {
        const first = batch[0];
        const relPath = batch.find((j) => j.relPath)?.relPath ?? null;
        const link = await this.deps.store.linkOf(first.server, first.albumId);
        if (!link?.rootId || relPath === null) return;
        const rootId = link.rootId;
        await this.deps.rescan(rootId);
        const albumId = await albumIdOf(rootId, relPath);
        if (link.albumId !== albumId || link.relPath !== relPath) await this.deps.store.attachLocal(link.id, albumId, rootId, relPath);
        const tracks = new Map((await this.deps.library.listTracks(albumId)).map((tr) => [tr.fileName, tr]));
        for (const j of batch) {
            if (j.state !== "done" || !j.savedName || !j.sha256) continue;
            const tr = tracks.get(j.savedName);
            if (!tr || tr.size !== j.size || tr.lastModified === null) continue;
            await this.deps.store.putHash({
                albumId, fileName: tr.fileName, rootId, size: tr.size, mtime: tr.lastModified, sha256: j.sha256,
                hashedAt: this.now().toISOString(),
            });
        }
    }
}
