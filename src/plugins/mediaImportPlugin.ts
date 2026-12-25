import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";

/**
 * Bridge of MediaImportPlugin.java (android/app/src/main/java/ca/erplibre/home/media/).
 *
 * The plugin copies audio and video files into an album folder of a
 * library root the app may write. JavaScript never passes a file's URI: a
 * source is named by the sourceId the plugin made when the person picked
 * files, and a target by a root held with read and write plus an album's
 * relPath ("" for the root itself) or the name of a new album at its top.
 * A read-only root and the « All phone media » source are refused with
 * code "uri_not_allowed".
 *
 * pickFiles() opens Android's file picker for audio and video, several
 * files at once, and answers the source, or { source: null } when the
 * picker is closed. Names are cleaned of the characters memory cards
 * refuse ("media" when nothing is left); size is null when the provider
 * does not say. The plugin keeps at most 4 sources and forgets one once
 * its import resolves, or on forgetSource().
 *
 * importFiles() copies natively, one import at a time, each file checked
 * by its bytes (only audio and video pass), under a name never taken (a
 * taken one gets « (2) », « (3) »…), written to a hidden part file renamed
 * once complete, so a cancel or a failure leaves nothing. At most 4 GiB per
 * file, 16 GiB and 500 files per import, 512 MiB always left free. A new
 * album whose folder exists (compared without case) joins it; a new folder
 * that ends empty is deleted. It rejects with code "invalid_arguments",
 * "unknown_source", "uri_not_allowed", "folder_invalid" (a new album name
 * refused: empty, over 240 UTF-8 bytes, a leading dot, or one of
 * " * / : < > ? \ |), "busy" (another import runs), "denied" (grant
 * withdrawn), "gone" (album or root no longer there), "failed"; the source
 * is then kept. pickFiles() rejects "no_picker" when no picker exists.
 *
 * A share from another app (« ERPLibre — media library » in Android's
 * share menu) becomes a "share-" source on the native side, the event
 * mediaShare tells it (retained while nothing listens, so a share made
 * while the app was closed or locked arrives once the listener is added),
 * and takePendingShare() hands it over once, with the count of files left
 * out past 500; { share: null } when there is none any more.
 */

/** A file of a source; index is its place in the source, the key of every answer about it. */
export interface ImportFile {
    index: number;
    name: string;
    size: number | null;
    mime: string | null;
}

export interface ImportSource {
    sourceId: string;
    files: ImportFile[];
}

/** An album of a writable root (relPath "" for the root itself), or a new album at the root's top. */
export type ImportTarget = { rootUri: string; relPath: string } | { rootUri: string; newAlbum: string };

/**
 * Why a file was not saved, each produced on the phone by:
 * AlbumWriter: not_media, type_mismatch, name_taken, write_failed, and
 * no_space when the storage reports itself full; ImportCopy: too_large,
 * batch_full, no_space (the bounds on the bytes written), cancelled;
 * MediaImportPlugin: gone, unreadable, the same three bounds checked from
 * the announced size before a file is opened, and cancelled for the file a
 * cancel stops.
 */
export const IMPORT_SKIP_REASONS = [
    "not_media",
    "type_mismatch",
    "name_taken",
    "too_large",
    "batch_full",
    "no_space",
    "unreadable",
    "gone",
    "write_failed",
    "cancelled",
] as const;

export type ImportSkipReason = (typeof IMPORT_SKIP_REASONS)[number];

/** The codes importFiles(), freeSpace() and pickFiles() reject with. */
export type ImportRejection =
    | "invalid_arguments"
    | "uri_not_allowed"
    | "unknown_source"
    | "gone"
    | "denied"
    | "folder_invalid"
    | "busy"
    | "no_picker"
    | "failed";

export interface ImportSaved {
    index: number;
    name: string;
    savedAs: string;
    size: number;
}

export interface ImportSkipped {
    index: number;
    name: string;
    reason: ImportSkipReason;
}

/**
 * The end of an import. relPath is the album folder written into (for a
 * new album, its folder's name as created or reused); createdFolder is
 * true when the import created that folder and saved into it. cancelled
 * is true when cancelImport() stopped it: the files after the one stopped
 * are in neither list.
 */
export interface ImportResult {
    importId: string;
    relPath: string;
    createdFolder: boolean;
    saved: ImportSaved[];
    skipped: ImportSkipped[];
    cancelled: boolean;
}

/**
 * The copy of one file, at most every 250 ms and once at its end. index is
 * the file's index in the source, count the files of the import; bytes
 * the file's bytes written, size its announced size; doneBytes the bytes of
 * the import written, this file's included; batchBytes the announced total
 * of the import, null when a size is unknown.
 */
export interface ImportProgress {
    importId: string;
    index: number;
    count: number;
    name: string;
    bytes: number;
    size: number | null;
    doneBytes: number;
    batchBytes: number | null;
}

/** A share not yet taken: its source, and the files left out past 500. */
export interface PendingShare extends ImportSource {
    dropped: number;
}

/** The event of a share made ready: its source, how many files it holds, how many were left out. */
export interface MediaShareEvent {
    sourceId: string;
    count: number;
    dropped: number;
}

export interface MediaImportPluginApi {
    pickFiles(): Promise<{ source: ImportSource | null }>;
    /** The free space of rootUri's volume, null when unknown. */
    freeSpace(o: { rootUri: string }): Promise<{ bytes: number | null }>;
    /** Copies the source's files (all, or those of indexes), in index order. */
    importFiles(o: {
        importId: string;
        sourceId: string;
        indexes?: number[];
        target: ImportTarget;
    }): Promise<ImportResult>;
    /** Stops the import importId at its next buffer; an unknown one is no error. */
    cancelImport(o: { importId: string }): Promise<void>;
    /** Forgets the source sourceId; an unknown one is no error. */
    forgetSource(o: { sourceId: string }): Promise<void>;
    /** The share not yet taken, once; null when there is none or its source is gone. */
    takePendingShare(): Promise<{ share: PendingShare | null }>;
    addListener(event: "importProgress", fn: (p: ImportProgress) => void): Promise<PluginListenerHandle>;
    addListener(event: "mediaShare", fn: (s: MediaShareEvent) => void): Promise<PluginListenerHandle>;
}

export const MediaImport = registerPlugin<MediaImportPluginApi>("MediaImport");

/** Whether the native plugin exists: Android only. */
export function mediaImportAvailable(): boolean {
    return Capacitor.getPlatform() === "android";
}
