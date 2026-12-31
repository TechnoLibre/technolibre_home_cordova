import { describe, expect, it, vi } from "vitest";

import type { Note, NoteEntry } from "../models/note";
import type { PickKind, PickedFile } from "../plugins/noteFilePlugin";
import type { ReceivedPhoto } from "../plugins/receivedPhotosPlugin";
import {
    ThumbQueue,
    addPhotosToNote,
    pickedOf,
    thumbPath,
    webShowable,
} from "../services/gallery/receivedPhotos";
import type { AddToNoteDeps } from "../services/gallery/receivedPhotos";
import { copyPickedIntoApp } from "../services/note/noteFileCopy";
import { fileRefFromPicked } from "../services/note/noteFileEntry";

const NOW = new Date("2026-03-04T05:06:07.000Z");

function photo(id: string, over: Partial<ReceivedPhoto> = {}): ReceivedPhoto {
    return {
        id,
        uri: `content://media/external_primary/images/media/${id}`,
        name: `IMG_${id}.jpg`,
        mimeType: "image/jpeg",
        size: 1000,
        addedAt: 1_700_000_000_000,
        modifiedAt: 1_700_000_001_000,
        width: 4000,
        height: 3000,
        ...over,
    };
}

/** The note entry service's linked entry, as getNewLinkedEntry makes it. */
function linkedEntry(ids: () => string) {
    return (kind: PickKind, picked: PickedFile, now: Date): NoteEntry => {
        expect(kind).toBe("image");
        return { id: ids(), type: "photo", params: { ...fileRefFromPicked(picked, now), source: "gallery" } };
    };
}

function deps(stored: Note[] = []): AddToNoteDeps & {
    added: Note[];
    edited: Array<[string, Note]>;
    copies: Array<{ id: string; path: string; to: string }>;
} {
    let n = 0;
    const ids = () => `id${++n}`;
    const added: Note[] = [];
    const edited: Array<[string, Note]> = [];
    const copies: Array<{ id: string; path: string; to: string }> = [];
    return {
        added,
        edited,
        copies,
        newNote: (id) => ({ id, title: "", date: "", entries: [], archived: false, pinned: false, done: false, tags: [] }) as unknown as Note,
        newId: ids,
        newLinkedEntry: linkedEntry(ids),
        copyIn: async (o) => {
            copies.push(o);
            return { uri: `file:///ext/${o.to}`, bytes: 1000 };
        },
        getNote: async (id) => {
            const found = stored.find((s) => s.id === id);
            return found ? (JSON.parse(JSON.stringify(found)) as Note) : null;
        },
        addNote: async (note) => {
            added.push(note);
        },
        editNote: async (id, note) => {
            edited.push([id, note]);
        },
        now: () => NOW,
    };
}

describe("received photos", () => {
    it("the WebView shows JPEG, PNG, WebP and GIF itself; HEIC and HEIF go through a JPEG", () => {
        for (const m of ["image/jpeg", "image/png", "image/webp", "image/gif", " IMAGE/JPEG "]) expect(webShowable(m)).toBe(true);
        for (const m of ["image/heic", "image/heif", "video/mp4"]) expect(webShowable(m)).toBe(false);
    });

    it("thumbnails are named by id and modification time", () => {
        expect(thumbPath(photo("42"), "thumb")).toBe("gallery/received/42-1700000001000.jpg");
        expect(thumbPath(photo("42"), "view")).toBe("gallery/received/42-1700000001000-view.jpg");
        expect(thumbPath(photo("../x"), "thumb")).toBe("gallery/received/___x-1700000001000.jpg");
    });

    it("a received photo is handed over as a picked file without a lasting permission", () => {
        expect(pickedOf(photo("7"))).toEqual({
            uri: "content://media/external_primary/images/media/7",
            name: "IMG_7.jpg",
            mimeType: "image/jpeg",
            size: 1000,
            lastModified: 1_700_000_001_000,
            persisted: false,
        });
    });

    it("« Nouvelle note »: one note with a photo entry exactly as a copied picked photo", async () => {
        const d = deps();
        const id = await addPhotosToNote([photo("7")], { kind: "new", title: "Photo reçue — IMG_7.jpg" }, d);
        expect(id).toBe("id1");
        expect(d.added).toHaveLength(1);
        const note = d.added[0];
        expect(note.title).toBe("Photo reçue — IMG_7.jpg");
        expect(note.date).toBe(NOW.toISOString());
        expect(note.entries).toHaveLength(1);

        // The same entry the note's own « picked, no lasting permission » path makes
        const reference = linkedEntry(() => "id2")("image", pickedOf(photo("7")), NOW);
        reference.params = await copyPickedIntoApp(
            async (o) => ({ uri: `file:///ext/${o.to}`, bytes: 1000 }), "id1", reference, "x", NOW);
        expect(note.entries[0]).toEqual(reference);
        expect(note.entries[0].params).toMatchObject({
            path: "file:///ext/notes/id1/id2-IMG_7.jpg",
            linked: false,
            originalUri: "content://media/external_primary/images/media/7",
            copiedAt: NOW.toISOString(),
            source: "gallery",
            mimeType: "image/jpeg",
        });
        expect(d.copies[0].path).toBe("content://media/external_primary/images/media/7");
    });

    it("an existing note gets the photos appended, read again before it is stored", async () => {
        const existing = { id: "n1", title: "Chantier", date: "2026-01-01", entries: [{ id: "t", type: "text", params: { text: "a", readonly: false } }] } as unknown as Note;
        const d = deps([existing]);
        const id = await addPhotosToNote([photo("1"), photo("2")], { kind: "existing", noteId: "n1" }, d);
        expect(id).toBe("n1");
        expect(d.added).toEqual([]);
        expect(d.edited).toHaveLength(1);
        const [editedId, note] = d.edited[0];
        expect(editedId).toBe("n1");
        expect(note.title).toBe("Chantier");
        expect(note.entries.map((e) => e.type)).toEqual(["text", "photo", "photo"]);
        expect(d.copies.map((c) => c.to)).toEqual(["notes/n1/id1-IMG_1.jpg", "notes/n1/id2-IMG_2.jpg"]);
    });

    it("a copy that fails stores nothing", async () => {
        const d = deps();
        let calls = 0;
        d.copyIn = vi.fn(async (o) => {
            if (++calls === 2) throw new Error("ENOSPC");
            return { uri: `file:///ext/${o.to}`, bytes: 1 };
        });
        await expect(addPhotosToNote([photo("1"), photo("2")], { kind: "new", title: "x" }, d)).rejects.toThrow();
        expect(d.added).toEqual([]);
        expect(d.edited).toEqual([]);
    });

    it("a note gone, or no photo, is refused", async () => {
        await expect(addPhotosToNote([photo("1")], { kind: "existing", noteId: "nope" }, deps())).rejects.toThrow();
        await expect(addPhotosToNote([], { kind: "new", title: "x" }, deps())).rejects.toThrow();
    });

    it("the thumbnail queue runs two at a time, each key once, and retries a failed one", async () => {
        const q = new ThumbQueue(2);
        let running = 0;
        let peak = 0;
        const done: string[] = [];
        const job = (k: string, fail = false) => async () => {
            running++;
            peak = Math.max(peak, running);
            await new Promise((r) => setTimeout(r, 5));
            running--;
            if (fail) throw new Error("x");
            done.push(k);
        };
        q.request("a", job("a"));
        q.request("b", job("b"));
        q.request("c", job("c", true));
        q.request("a", job("a-again"));
        await new Promise((r) => setTimeout(r, 40));
        expect(peak).toBe(2);
        expect(done.sort()).toEqual(["a", "b"]);
        q.request("c", job("c"));
        await new Promise((r) => setTimeout(r, 20));
        expect(done).toContain("c");
    });
});
