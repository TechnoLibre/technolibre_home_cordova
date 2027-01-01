/**
 * The gallery's « Photos reçues »: the photos the drop page wrote into the
 * phone's photo album, their thumbnails, and « Ajouter à une note ».
 *
 * A photo added to a note becomes a photo entry exactly as a picked
 * picture without a lasting permission does (NoteEntrySubservice.
 * getNewLinkedEntry, then copyPickedIntoApp): the file is copied by
 * NoteFile.copyIn into notes/<noteId>/<entryId>-<name>, and the entry
 * points at the copy (linked false, copiedAt, originalUri the MediaStore
 * URI), so the note keeps its photo when the album's file goes.
 */

import type { Note, NoteEntry } from "../../models/note";
import type { PickKind, PickedFile } from "../../plugins/noteFilePlugin";
import type { ReceivedPhoto } from "../../plugins/receivedPhotosPlugin";
import { copyPickedIntoApp } from "../note/noteFileCopy";

/** Long edge, in px, of a mosaic thumbnail. */
export const THUMB_EDGE = 384;
/** Long edge, in px, of the viewer's JPEG of a photo the WebView cannot show (HEIC/HEIF). */
export const VIEW_EDGE = 2048;

/** The formats Android's WebView shows itself; HEIC and HEIF go through a JPEG made natively. */
const WEB_SHOWABLE: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

/** Whether the WebView can show a photo of this MIME type directly. */
export function webShowable(mimeType: string): boolean {
    return WEB_SHOWABLE.has(mimeType.trim().toLowerCase());
}

/**
 * The path, relative to the external files folder, of the JPEG made for p:
 * the mosaic's thumbnail, or the viewer's copy of a photo the WebView
 * cannot show. modifiedAt is in the name, so a photo replaced in the album
 * gets a new file rather than a stale one.
 */
export function thumbPath(p: ReceivedPhoto, kind: "thumb" | "view"): string {
    const id = p.id.replace(/[^0-9A-Za-z]/g, "_");
    return `gallery/received/${id}-${p.modifiedAt}${kind === "view" ? "-view" : ""}.jpg`;
}

/** A received photo as the system picker would have handed it: no lasting permission, so it is copied. */
export function pickedOf(p: ReceivedPhoto): PickedFile {
    return {
        uri: p.uri,
        name: p.name || `${p.id}.jpg`,
        mimeType: p.mimeType,
        size: p.size,
        lastModified: p.modifiedAt || null,
        persisted: false,
    };
}

/** Where « Ajouter à une note » puts the photos. */
export type NoteTarget = { kind: "new"; title: string } | { kind: "existing"; noteId: string };

/** What addPhotosToNote uses of the notes and the device. */
export interface AddToNoteDeps {
    /** A new note of id (NoteService.getNewNote). */
    newNote(id: string): Note;
    newId(): string;
    /** NoteEntrySubservice.getNewLinkedEntry. */
    newLinkedEntry(kind: PickKind, picked: PickedFile, now: Date): NoteEntry;
    /** NoteFile.copyIn. */
    copyIn(o: { id: string; path: string; to: string }): Promise<{ uri: string; bytes: number }>;
    /** The stored note, null when there is none. */
    getNote(id: string): Promise<Note | null>;
    /** Stores a new note (NoteCrudSubservice.add). */
    addNote(note: Note): Promise<void>;
    /** Stores an existing note (NoteCrudSubservice.edit). */
    editNote(id: string, note: Note): Promise<void>;
    now?: () => Date;
}

/**
 * Copies photos, in their order, into the target note as photo entries
 * (see the module comment) and stores the note once every copy is done;
 * returns the note's id. A new note takes title and today's date. Every
 * copy is made before anything is stored: a copy that fails rejects with
 * the note unchanged (or not created). An existing note is read again just
 * before it is stored, so an edit made meanwhile is kept; one that is gone
 * rejects. No photo rejects too.
 */
export async function addPhotosToNote(
    photos: readonly ReceivedPhoto[],
    target: NoteTarget,
    deps: AddToNoteDeps,
): Promise<string> {
    if (photos.length === 0) throw new Error("no photo");
    const now = deps.now?.() ?? new Date();
    let noteId: string;
    let fresh: Note | null = null;
    if (target.kind === "new") {
        fresh = deps.newNote(deps.newId());
        fresh.title = target.title;
        fresh.date = now.toISOString();
        noteId = fresh.id;
    } else {
        if (!(await deps.getNote(target.noteId))) throw new Error("note gone");
        noteId = target.noteId;
    }
    const entries: NoteEntry[] = [];
    for (const p of photos) {
        const entry = deps.newLinkedEntry("image", pickedOf(p), now);
        entry.params = await copyPickedIntoApp(deps.copyIn, noteId, entry, `gallery-${p.id}-${entry.id}`, now);
        entries.push(entry);
    }
    if (fresh) {
        fresh.entries.push(...entries);
        await deps.addNote(fresh);
        return noteId;
    }
    const stored = await deps.getNote(noteId);
    if (!stored) throw new Error("note gone");
    stored.entries = [...(stored.entries ?? []), ...entries];
    await deps.editNote(noteId, stored);
    return noteId;
}

/**
 * Runs the thumbnail jobs it is given, at most `parallel` at a time, each
 * key once: a tile scrolled into view twice asks once. A job that rejects
 * is forgotten, so a later request tries again.
 */
export class ThumbQueue {
    private readonly waiting: Array<() => Promise<void>> = [];
    private readonly known = new Set<string>();
    private running = 0;

    constructor(private readonly parallel = 2) {}

    /** Queues job under key, unless key was already asked. */
    request(key: string, job: () => Promise<void>): void {
        if (this.known.has(key)) return;
        this.known.add(key);
        this.waiting.push(async () => {
            try {
                await job();
            } catch {
                this.known.delete(key);
            }
        });
        this.pump();
    }

    /** Drops the jobs not yet started. */
    clear(): void {
        this.waiting.length = 0;
    }

    private pump(): void {
        while (this.running < this.parallel && this.waiting.length) {
            const next = this.waiting.shift()!;
            this.running++;
            void next().finally(() => {
                this.running--;
                this.pump();
            });
        }
    }
}
