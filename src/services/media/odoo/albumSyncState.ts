import { fileOrder } from "../naturalOrder";
import type { AlbumStateAnswer, RemoteRemoval, RemoteTrack } from "./mediaOdooApi";
import { nameKey, sendRefusal, type SendRefusal } from "./odooNames";

/**
 * The state of each file of an album against its Odoo album, and the
 * album's summary. Pure: the files of the phone and the album state the
 * server answered go in, nothing is read or written.
 *
 * Files pair by nameKey (NFC, lower case), as Odoo names them:
 * - on both sides with the same SHA-256: synced;
 * - on both sides with another SHA-256 known here: conflict, nothing is
 *   overwritten either way;
 * - on both sides, not hashed here yet: conflict when the sizes differ,
 *   unchecked when they agree (only the hash can tell);
 * - here only, under a name, kind or size Odoo never takes (sendRefusal),
 *   or a file Odoo itself skipped when it was sent (markRefused: its name
 *   taken, its bytes not media), as long as its size and mtime are those
 *   it was sent with: refused, with its reason, counted apart so the album
 *   can read up to date and nothing is offered « to send » that a send
 *   skips;
 * - here only: removed_in_odoo when its SHA-256 has a tombstone (someone
 *   removed that content in Odoo, so it is never offered « to send »),
 *   unchecked when it is not hashed yet and a tombstone bears its name,
 *   to_send otherwise; a truncated tombstone list infers nothing more;
 * - in Odoo only: to_download.
 */

export type FileStatus =
    | "synced" | "to_send" | "to_download" | "conflict" | "removed_in_odoo" | "unchecked" | "refused";

/** A file of the local album; size, mtime and sha256 are null when unknown. */
export interface LocalFile {
    name: string;
    uri: string;
    size: number | null;
    mtime: number | null;
    sha256: string | null;
}

/** Why Odoo does not take a file: predicted here (SendRefusal) or answered by Odoo on a send. */
export type Refusal = SendRefusal | "name_taken";

/** A file Odoo skipped on a send, with the size and mtime it had then. */
export interface OdooSkip {
    name: string;
    size: number;
    mtime: number;
    reason: Refusal;
}

export interface FileState {
    key: string;
    status: FileStatus;
    local: LocalFile | null;
    remote: RemoteTrack | null;
    removal: RemoteRemoval | null;
    /** Why Odoo never takes this file, for status refused only. */
    refusal: Refusal | null;
}

export type AlbumLabel =
    | "not_on_odoo"
    | "only_on_odoo"
    | "up_to_date"
    | "added_here"
    | "newer_on_odoo"
    | "removed_in_odoo"
    | "conflicts"
    | "unchecked"
    | "mixed"
    | "deleted_in_odoo"
    | "unshared";

export interface AlbumSummary {
    label: AlbumLabel;
    synced: number;
    toSend: number;
    toDownload: number;
    conflicts: number;
    removedInOdoo: number;
    unchecked: number;
    /** Files here only that Odoo never takes; they weigh on neither the label nor the bytes to send. */
    refused: number;
    /** The bytes of the files to send, as far as their sizes are known. */
    sendBytes: number;
    downloadBytes: number;
}

type Status = Pick<FileState, "status" | "removal" | "refusal">;

function statusOf(l: LocalFile | null, r: RemoteTrack | null, removals: RemoteRemoval[]): Status {
    if (l && r) {
        if (l.sha256) return plain(l.sha256.toLowerCase() === r.sha256.toLowerCase() ? "synced" : "conflict");
        if (l.size !== null && l.size !== r.size) return plain("conflict");
        return plain("unchecked");
    }
    if (r) return plain("to_download");
    if (!l) return plain("unchecked");
    const refusal = sendRefusal(l.name, l.size);
    if (refusal) return { status: "refused", removal: null, refusal };
    if (l.sha256) {
        const sha = l.sha256.toLowerCase();
        const gone = removals.find((x) => x.sha256.toLowerCase() === sha);
        if (gone) return { status: "removed_in_odoo", removal: gone, refusal: null };
        return plain("to_send");
    }
    const key = nameKey(l.name);
    const named = removals.find((x) => nameKey(x.name) === key);
    if (named) return { status: "unchecked", removal: named, refusal: null };
    return plain("to_send");
}

function plain(status: FileStatus): Status {
    return { status, removal: null, refusal: null };
}

/** Each file of either side, paired by nameKey, in the natural order of their names. */
export function compareAlbum(
    local: LocalFile[],
    state: Pick<AlbumStateAnswer, "tracks" | "removals" | "removalsTruncated">
): FileState[] {
    const locals = new Map<string, LocalFile>();
    for (const l of local) locals.set(nameKey(l.name), l);
    const remotes = new Map<string, RemoteTrack>();
    for (const r of state.tracks) remotes.set(nameKey(r.name), r);
    const keys = new Set([...locals.keys(), ...remotes.keys()]);
    const out: FileState[] = [];
    for (const key of keys) {
        const l = locals.get(key) ?? null;
        const r = remotes.get(key) ?? null;
        out.push({ key, local: l, remote: r, ...statusOf(l, r, state.removals) });
    }
    const shown = (f: FileState) => f.local?.name ?? f.remote?.name ?? f.key;
    return out.sort((a, b) => fileOrder(shown(a), shown(b)));
}

/**
 * files with each file to send that Odoo skipped (skips) turned refused,
 * with Odoo's reason, while its size and mtime are still the ones it was
 * sent with; a file changed since is to send again.
 */
export function markRefused(files: FileState[], skips: OdooSkip[]): FileState[] {
    if (!skips.length) return files;
    return files.map((f) => {
        const l = f.local;
        if (f.status !== "to_send" || !l) return f;
        const skip = skips.find((x) => nameKey(x.name) === f.key && x.size === l.size && x.mtime === l.mtime);
        return skip ? { ...f, status: "refused", removal: null, refusal: skip.reason } : f;
    });
}

/**
 * The album's counts and label. linked: the album has an Odoo album;
 * hasLocal: it is on this phone; gone: the server deleted it or no longer
 * shares it. Precedence: gone, not linked, not here, conflicts, unchecked,
 * all synced, a single kind of change, else mixed.
 */
export function summarize(
    files: FileState[],
    opts: { linked: boolean; hasLocal: boolean; gone: "deleted" | "unshared" | null }
): AlbumSummary {
    const s: AlbumSummary = {
        label: "up_to_date", synced: 0, toSend: 0, toDownload: 0, conflicts: 0, removedInOdoo: 0, unchecked: 0,
        refused: 0, sendBytes: 0, downloadBytes: 0,
    };
    for (const f of files) {
        if (f.status === "synced") s.synced++;
        else if (f.status === "to_send") {
            s.toSend++;
            s.sendBytes += f.local?.size ?? 0;
        } else if (f.status === "to_download") {
            s.toDownload++;
            s.downloadBytes += f.remote?.size ?? 0;
        } else if (f.status === "conflict") s.conflicts++;
        else if (f.status === "removed_in_odoo") s.removedInOdoo++;
        else if (f.status === "refused") s.refused++;
        else s.unchecked++;
    }
    s.label = labelOf(s, opts);
    return s;
}

function labelOf(s: AlbumSummary, opts: { linked: boolean; hasLocal: boolean; gone: "deleted" | "unshared" | null }): AlbumLabel {
    if (opts.gone === "deleted") return "deleted_in_odoo";
    if (opts.gone === "unshared") return "unshared";
    if (!opts.linked) return "not_on_odoo";
    if (!opts.hasLocal) return "only_on_odoo";
    if (s.conflicts > 0) return "conflicts";
    if (s.unchecked > 0) return "unchecked";
    const kinds = [s.toSend > 0, s.toDownload > 0, s.removedInOdoo > 0].filter(Boolean).length;
    if (kinds === 0) return "up_to_date";
    if (kinds > 1) return "mixed";
    if (s.toSend > 0) return "added_here";
    if (s.toDownload > 0) return "newer_on_odoo";
    return "removed_in_odoo";
}
