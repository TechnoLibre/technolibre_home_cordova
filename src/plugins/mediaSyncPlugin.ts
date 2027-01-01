import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";

/**
 * Bridge of MediaSyncPlugin.java (android/app/src/main/java/ca/erplibre/home/media/).
 *
 * Sending a library album to Odoo and downloading an Odoo album into a
 * library folder run natively, one file at a time, in a foreground
 * service: the queue of per-file jobs survives a kill of the app, and the
 * pairing key handed by setServer stays in native memory only, so the app
 * hands it again at each start. JavaScript names only library URIs, a
 * held write tree with an album's relPath or a new album's name, and
 * download files whose name, size and SHA-256 native code checks again.
 *
 * Every method but available rejects with "removed" in a -PnoMediaOdoo
 * build. The other codes are MEDIA_SYNC_CODES. A job's state is one of
 * JOB_STATES; a job stopped by its server (key_needed, quota_exceeded,
 * server_full, or failed no_route / database_mismatch / http_refused)
 * stops every job of that server, and keyNeeded asks JavaScript for a key.
 */

export const JOB_STATES = [
    "queued",
    "running",
    "interrupted",
    "paused",
    "waiting_network",
    "key_needed",
    "no_space",
    "quota_exceeded",
    "server_full",
    "denied",
    "time_limit",
    "verifying",
    "done",
    "skipped",
    "failed",
] as const;

export type JobState = (typeof JOB_STATES)[number];

/** The states after which nothing more runs for a job. */
export const FINISHED_STATES: readonly JobState[] = ["done", "skipped", "failed"];

export const MEDIA_SYNC_CODES = [
    "removed",
    "invalid_arguments",
    "uri_not_allowed",
    "folder_invalid",
    "queue_full",
    "failed",
] as const;

export type MediaSyncCode = (typeof MEDIA_SYNC_CODES)[number];

export type TransferDirection = "up" | "down";

/** One job as native code keeps it; it never holds a key. trackId is null until known. */
export interface TransferJobInfo {
    id: string;
    batchId: string;
    direction: TransferDirection;
    server: string;
    albumId: number;
    albumName: string | null;
    localAlbumId: string | null;
    name: string;
    /** The library URI an upload reads; null for a download. */
    uri: string | null;
    size: number;
    /** The library's last change of an upload's file (ms), as its hash cache keys it. */
    mtime: number;
    confirmed: number;
    state: JobState;
    reason: string | null;
    trackId: number | null;
    savedName: string | null;
    relPath: string | null;
    sha256: string | null;
    upload: string | null;
    processed: boolean;
    extra: Record<string, unknown> | null;
    updatedAt: number;
}

/**
 * A server's key for the transfers. server is syncConfigIdFor(app.url,
 * username, db), the URL as the app stored it, and url is
 * normalizeOdooUrl(app.url); native code refuses any other shape. allowHttp only when the URL is http:// and the app
 * allows http; allowMetered when the person allowed mobile data for it.
 */
export interface ServerKey {
    server: string;
    url: string;
    username: string;
    db: string;
    uid: number;
    key: string;
    deviceUuid: string;
    allowHttp: boolean;
    allowMetered: boolean;
}

/** One library file to send; size null lets native code measure it, sha256 null hash it. */
export interface UploadFile {
    uri: string;
    name: string;
    size: number | null;
    mtime: number;
    sha256: string | null;
    meta: { title?: string; artist?: string; duration?: number } | null;
}

export interface DownloadFile {
    trackId: number;
    name: string;
    size: number;
    sha256: string;
}

export type DownloadFolder = { relPath: string } | { newAlbum: string };

/** albumId is an album of server: the same id on another server is another album. */
export interface TransferProgressEvent {
    jobId: string;
    batchId: string;
    server: string;
    albumId: number;
    state: JobState;
    name: string;
    confirmed: number;
    size: number;
    done: number;
    total: number;
}

/** trackId is 0 until known. */
export interface TransferStateEvent {
    jobId: string;
    batchId: string;
    albumId: number;
    localAlbumId: string | null;
    direction: TransferDirection;
    state: JobState;
    reason: string | null;
    trackId: number;
    savedName: string | null;
    relPath: string | null;
    extra: Record<string, unknown> | null;
}

/** missing: no key in memory (the process restarted); refused: the server refused the key handed. */
export interface KeyNeededEvent {
    server: string;
    reason: "missing" | "refused";
}

export interface BatchDoneEvent {
    batchId: string;
    direction: TransferDirection;
    server: string;
    albumId: number;
    done: number;
    skipped: number;
    failed: number;
}

/** An upload hashed its file natively before sending it. */
export interface HashedEvent {
    localAlbumId: string | null;
    name: string;
    uri: string;
    size: number;
    mtime: number;
    sha256: string;
}

export interface HashProgressEvent {
    hashId: string;
    index: number;
    bytes: number;
    size: number;
}

export type HashError = "gone" | "denied" | "uri_not_allowed" | "cancelled" | "failed";

export interface FileHash {
    uri: string;
    sha256: string | null;
    error: HashError | null;
}

export interface MediaSyncPluginApi {
    /** Whether this build carries the transfers. */
    available(): Promise<{ available: boolean }>;
    /** The service's texts (TransferStrings keys), kept for a service running without the WebView. */
    setStrings(o: { strings: Record<string, string> }): Promise<void>;
    setServer(o: ServerKey): Promise<void>;
    forgetServer(o: { server: string }): Promise<void>;
    /** started is false when Android refused the service now: the jobs wait for the next resume. */
    enqueueUpload(o: {
        batchId: string;
        server: string;
        albumId: number;
        albumName: string;
        localAlbumId: string;
        files: UploadFile[];
    }): Promise<{ jobIds: string[]; started: boolean }>;
    enqueueDownload(o: {
        batchId: string;
        server: string;
        albumId: number;
        albumName: string;
        rootUri: string;
        folder: DownloadFolder;
        files: DownloadFile[];
    }): Promise<{ jobIds: string[]; started: boolean }>;
    jobs(o?: { batchId?: string }): Promise<{ jobs: TransferJobInfo[] }>;
    pause(o: { batchId?: string }): Promise<void>;
    resume(o: { server?: string; batchId?: string; automatic?: boolean }): Promise<void>;
    cancel(o: { batchId?: string; jobId?: string }): Promise<void>;
    retry(o: { batchId: string }): Promise<void>;
    clearFinished(o: { batchId: string }): Promise<void>;
    markProcessed(o: { jobIds: string[] }): Promise<void>;
    hashFiles(o: {
        hashId: string;
        files: Array<{ uri: string; size: number; mtime: number }>;
    }): Promise<{ hashes: FileHash[] }>;
    cancelHash(o: { hashId: string }): Promise<void>;
    /** Deletes one media document of a held write tree, after the person confirmed it. */
    deleteLocal(o: { uri: string }): Promise<void>;
    addListener(event: "transferProgress", fn: (e: TransferProgressEvent) => void): Promise<PluginListenerHandle>;
    addListener(event: "transferState", fn: (e: TransferStateEvent) => void): Promise<PluginListenerHandle>;
    addListener(event: "keyNeeded", fn: (e: KeyNeededEvent) => void): Promise<PluginListenerHandle>;
    addListener(event: "batchDone", fn: (e: BatchDoneEvent) => void): Promise<PluginListenerHandle>;
    addListener(event: "hashed", fn: (e: HashedEvent) => void): Promise<PluginListenerHandle>;
    addListener(event: "hashProgress", fn: (e: HashProgressEvent) => void): Promise<PluginListenerHandle>;
}

export const MediaSync = registerPlugin<MediaSyncPluginApi>("MediaSync");

/** Whether the native plugin exists: Android only. */
export function mediaSyncAvailable(): boolean {
    return Capacitor.getPlatform() === "android";
}
