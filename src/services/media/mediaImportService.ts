/**
 * The import screen's link to MediaImportPlugin: which library roots an
 * import may write into, the copy of a picked source into an album, and
 * the texts the screen shows for its progress and its refusals.
 *
 * A target is a saf root held with write (writable) and one of its
 * indexed albums, or the name of a new album at its top; the « All phone
 * media » source and the read-only roots are never offered, and the native
 * side refuses them again (uri_not_allowed). After an import that saved at
 * least one file, run() rescans the library and answers the album's id
 * when the index then holds it.
 */

import { v4 as uuidv4 } from "uuid";
import { t } from "../../i18n";
import { formatBytes } from "../../utils/formatBytes";
import type {
    ImportProgress,
    ImportResult,
    ImportSkipReason,
    ImportSource,
    ImportTarget,
    MediaImportPluginApi,
    PendingShare,
} from "../../plugins/mediaImportPlugin";
import { albumIdOf } from "./mediaIds";
import type { MediaLibraryService } from "./mediaLibraryService";
import type { MediaAlbum, MediaLibraryStore, MediaRoot } from "./mediaLibraryStore";
import { naturalCompare, sortedBy } from "./naturalOrder";

/** A root an import may write into, with its albums in natural relPath order. */
export interface TargetRoot {
    root: MediaRoot;
    albums: MediaAlbum[];
}

/** An indexed album of a writable root, or a new album (name as typed) at the root's top. */
export type TargetChoice =
    | { kind: "album"; root: MediaRoot; album: MediaAlbum }
    | { kind: "new"; root: MediaRoot; name: string };

/** A rejection of the plugin, with its code ("failed" when it carried none). */
export class MediaImportError extends Error {
    constructor(readonly code: string) {
        super(code);
        this.name = "MediaImportError";
    }
}

/** UTF-8 bytes a new album's folder name may hold (ImportNames.MAX_FOLDER_BYTES). */
export const MAX_FOLDER_BYTES = 240;
const FAT_FORBIDDEN = "\"*/:<>?\\|";

/** The roots of `roots` an import may write into: saf, held with write. */
export function writableRoots(roots: readonly MediaRoot[]): MediaRoot[] {
    return roots.filter((r) => r.kind === "saf" && r.writable);
}

function forbidden(cp: number): boolean {
    return cp <= 0x1f || cp === 0x7f || FAT_FORBIDDEN.includes(String.fromCodePoint(cp))
        || (cp >= 0xd800 && cp <= 0xdfff);
}

/**
 * The folder name ImportNames.folderName would create for `raw`, or null
 * when it refuses it: spaces trimmed at both ends, then NFC; refused when
 * empty, over MAX_FOLDER_BYTES in UTF-8 (a lone surrogate counts its
 * 3-byte form, as TextEncoder writes U+FFFD), starting with a dot, or
 * holding a control character, a lone surrogate or one of " * / : < > ? \ |.
 * The screen checks the name with it before starting, so a refusal is said
 * where the name is typed.
 */
export function validFolderName(raw: string): string | null {
    const s = raw.replace(/^ +| +$/g, "").normalize("NFC");
    if (s === "" || s.startsWith(".") || new TextEncoder().encode(s).length > MAX_FOLDER_BYTES) return null;
    for (const ch of s) {
        if (forbidden(ch.codePointAt(0) ?? 0)) return null;
    }
    return s;
}

/** The plugin's target for a choice: the album's relPath, or the new album's name. */
export function targetOf(c: TargetChoice): ImportTarget {
    return c.kind === "album"
        ? { rootUri: c.root.uri, relPath: c.album.relPath }
        : { rootUri: c.root.uri, newAlbum: c.name };
}

const SKIP_TEXTS: Record<ImportSkipReason, () => string> = {
    not_media: () => t("media.import.skip.not_media"),
    type_mismatch: () => t("media.import.skip.type_mismatch"),
    name_taken: () => t("media.import.skip.name_taken"),
    too_large: () => t("media.import.skip.too_large"),
    batch_full: () => t("media.import.skip.batch_full"),
    no_space: () => t("media.import.skip.no_space"),
    unreadable: () => t("media.import.skip.unreadable"),
    gone: () => t("media.import.skip.gone"),
    write_failed: () => t("media.import.skip.write_failed"),
    cancelled: () => t("media.import.skip.cancelled"),
};

/** Why a file was left out, as the result list says it. */
export function skipText(reason: ImportSkipReason): string {
    return SKIP_TEXTS[reason]();
}

/**
 * « File i of n: name — done of size » for one progress event; i counts
 * from 1 (index + 1, the screen importing every file of its source), an
 * unknown size reads « — ».
 */
export function progressText(p: ImportProgress, lang: string): string {
    return t("media.import.progress", {
        index: p.index + 1,
        count: p.count,
        name: p.name,
        done: formatBytes(p.bytes, lang),
        size: p.size === null ? "—" : formatBytes(p.size, lang),
    });
}

/** The import's progress in whole percent: by bytes when the total is known, else by files. */
export function progressPercent(p: ImportProgress): number {
    const ratio = p.batchBytes !== null && p.batchBytes > 0
        ? p.doneBytes / p.batchBytes
        : p.count > 0 ? p.index / p.count : 0;
    return Math.max(0, Math.min(100, Math.round(ratio * 100)));
}

/** Logs a failure by its kind only: a message can carry a URI. */
function warn(what: string, e: unknown): void {
    console.warn(`[media] ${what} failed:`, e instanceof Error ? e.name : typeof e);
}

function codeOf(e: unknown): string {
    if (typeof e === "object" && e !== null && "code" in e && typeof e.code === "string" && e.code !== "") {
        return e.code;
    }
    return "failed";
}

export class MediaImportService {
    /** The import under way, null between imports. */
    private running: string | null = null;

    constructor(
        private plugin: MediaImportPluginApi,
        private library: Pick<MediaLibraryService, "rescanAll">,
        private store: Pick<MediaLibraryStore, "listRoots" | "rootAlbums" | "getAlbum">,
    ) {}

    /** The writable saf roots, in the store's order, each with its albums in natural relPath order. */
    async targets(): Promise<TargetRoot[]> {
        const roots = writableRoots(await this.store.listRoots());
        return Promise.all(roots.map(async (root) => ({
            root,
            albums: sortedBy(await this.store.rootAlbums(root.id), (a) => a.relPath, naturalCompare),
        })));
    }

    /** Opens Android's picker; null when it was closed. Rejects MediaImportError("no_picker"). */
    async pick(): Promise<ImportSource | null> {
        try {
            const { source } = await this.plugin.pickFiles();
            return source && source.files.length > 0 ? source : null;
        } catch (e) {
            throw new MediaImportError(codeOf(e));
        }
    }

    /**
     * The share from another app not yet taken, once; null when there is
     * none any more. Rejects a MediaImportError with the plugin's code.
     */
    async takeShare(): Promise<PendingShare | null> {
        try {
            return (await this.plugin.takePendingShare()).share;
        } catch (e) {
            throw new MediaImportError(codeOf(e));
        }
    }

    /** The free bytes of the root's volume, null when unknown. */
    async freeSpace(root: MediaRoot): Promise<number | null> {
        return (await this.plugin.freeSpace({ rootUri: root.uri })).bytes;
    }

    /**
     * Copies every file of the source into the choice, calling onProgress
     * with the events of this import only. Once at least one file is
     * saved, rescans the library (a failed rescan is logged) and answers
     * the album's id when the store then holds it. A rejection of the
     * plugin is thrown as a MediaImportError with its code.
     */
    async run(
        sourceId: string,
        choice: TargetChoice,
        onProgress: (p: ImportProgress) => void,
    ): Promise<{ result: ImportResult; albumId: string | null }> {
        const importId = uuidv4();
        const handle = await this.plugin.addListener("importProgress", (p) => {
            if (p.importId === importId) onProgress(p);
        });
        this.running = importId;
        let result: ImportResult;
        try {
            result = await this.plugin.importFiles({ importId, sourceId, target: targetOf(choice) });
        } catch (e) {
            throw new MediaImportError(codeOf(e));
        } finally {
            if (this.running === importId) this.running = null;
            await handle.remove().catch((e: unknown) => warn("remove listener", e));
        }
        if (result.saved.length === 0) return { result, albumId: null };
        return { result, albumId: await this.albumAfterRescan(choice.root.id, result.relPath) };
    }

    /**
     * Rescans the library after files were saved into relPath of the root
     * rootId (a failed rescan is logged), then answers that album's id when
     * the store holds it, else null.
     */
    async albumAfterRescan(rootId: string, relPath: string): Promise<string | null> {
        try {
            await this.library.rescanAll();
        } catch (e) {
            warn("rescan", e);
        }
        const id = await albumIdOf(rootId, relPath);
        const album = await this.store.getAlbum(id).catch(() => null);
        return album ? id : null;
    }

    /** Stops the import under way at its next buffer; nothing when none runs. */
    async cancel(): Promise<void> {
        const importId = this.running;
        if (importId !== null) await this.plugin.cancelImport({ importId });
    }

    /** Lets the plugin forget a source the screen no longer imports. */
    async forget(sourceId: string): Promise<void> {
        await this.plugin.forgetSource({ sourceId });
    }
}
