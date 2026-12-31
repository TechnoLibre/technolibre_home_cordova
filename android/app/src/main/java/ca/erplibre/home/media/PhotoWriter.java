package ca.erplibre.home.media;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Writes received photos into the phone's photo album through a Store.
 * Pure: the Store is MediaStorePhotos on the phone and a map in the tests.
 * One writer serves one drop page opening: it reads the album's names once
 * and adds each name it saves.
 *
 * write() never overwrites and never leaves a half-written photo visible:
 *  1. it reads the file's head and checks it before creating anything:
 *     MediaSniff.image decides the type (SKIP_NOT_IMAGE: audio, video or
 *     any other file), PhotoKinds.typed the name
 *     (AlbumWriter.SKIP_TYPE_MISMATCH), ImportNames.unique a free one
 *     against the album's folded names (AlbumWriter.SKIP_NAME_TAKEN);
 *  2. it creates the entry pending (hidden from the gallery and other
 *     apps), with the MIME type of the bytes;
 *  3. it writes the head then the rest through ImportCopy, within the
 *     bound b (the free space the pending entry's descriptor gives, else
 *     b.free), and closes the stream;
 *  4. it publishes the entry, whose name read back is the name saved: a
 *     store that renamed it on its own is believed;
 *  5. on any failure or cancel at steps 2 to 4 it discards the entry and
 *     throws ImportException with the code AlbumWriter's write gives for
 *     the same failure.
 */
final class PhotoWriter {

    /** Skip reason of a head that is no photo format the album takes. */
    static final String SKIP_NOT_IMAGE = "not_image";

    /** The photo album: its names and its new entries. */
    interface Store {
        /** The display names of the album's files the app can see. */
        Set<String> names() throws IOException;

        /** A new entry named name, of MIME type mime, pending until published. */
        Pending create(String name, String mime) throws IOException;

        /** The free bytes of the album's volume, null when unknown. */
        Long freeBytes();
    }

    /** An entry being written: invisible until publish() succeeds. */
    interface Pending {
        /** The stream the bytes go to; the writer closes it before publish(). */
        OutputStream open() throws IOException;

        /** The free bytes of the volume the entry is written to, null when unknown; read after open(). */
        Long free();

        /** Makes the entry visible and answers its display name, null when the store gives none. */
        String publish() throws IOException;

        /** Deletes the entry, quietly. */
        void discard();
    }

    private final Store store;
    /** Folded names of the album: what was there and what this writer saved; null until read. */
    private Set<String> taken;

    PhotoWriter(Store store) {
        this.store = store;
    }

    Long freeBytes() {
        return store.freeBytes();
    }

    /**
     * Saves in as a new photo under a name derived from name, and answers
     * the name saved and its size. size, the size the source announces
     * (null when unknown), is not relied on: the bounds apply to the bytes
     * written. in is not closed. Throws ImportException with the skip
     * reason.
     */
    AlbumWriter.Saved write(String name, InputStream in, Long size, ImportCopy.Bound b, AtomicBoolean cancelled,
                            ImportCopy.Progress progress) throws AlbumWriter.ImportException {
        byte[] head = new byte[MediaSniff.HEAD_BYTES];
        int len;
        AlbumWriter.Source source = new AlbumWriter.Source(in);
        try {
            len = ImportCopy.readHead(source, head);
        } catch (IOException e) {
            throw new AlbumWriter.ImportException(MediaImportPlugin.SKIP_UNREADABLE, e);
        }
        MediaSniff.Type type = MediaSniff.image(head, len);
        if (type == null) throw new AlbumWriter.ImportException(SKIP_NOT_IMAGE, null);
        String typed = PhotoKinds.typed(name, type);
        if (typed == null) throw new AlbumWriter.ImportException(AlbumWriter.SKIP_TYPE_MISMATCH, null);
        Set<String> names;
        try {
            names = taken();
        } catch (IOException | RuntimeException e) {
            throw new AlbumWriter.ImportException(AlbumWriter.SKIP_WRITE_FAILED, e);
        }
        String finalName = ImportNames.unique(typed, names);
        if (finalName == null) throw new AlbumWriter.ImportException(AlbumWriter.SKIP_NAME_TAKEN, null);

        Pending pending = null;
        try {
            pending = store.create(finalName, PhotoKinds.mimeOf(type.ext));
            if (pending == null) throw new IOException("no entry");
            long written;
            try (OutputStream out = pending.open()) {
                Long free = pending.free();
                ImportCopy.Bound bound = new ImportCopy.Bound(b.batchBefore, free != null ? free : b.free);
                out.write(head, 0, len);
                written = ImportCopy.copy(source, out, len, bound, cancelled, progress);
                out.flush();
            }
            String shown = pending.publish();
            String saved = shown != null && !shown.isEmpty() ? shown : finalName;
            names.add(ImportNames.fold(saved));
            return new AlbumWriter.Saved(saved, written);
        } catch (IOException | RuntimeException e) {
            if (pending != null) pending.discard();
            throw new AlbumWriter.ImportException(codeOf(e), e);
        }
    }

    private Set<String> taken() throws IOException {
        if (taken != null) return taken;
        Set<String> folded = new HashSet<>();
        for (String n : store.names()) {
            if (n != null) folded.add(ImportNames.fold(n));
        }
        taken = folded;
        return folded;
    }

    /** The skip reason of a failure after the entry was asked for, as AlbumWriter names it. */
    static String codeOf(Exception e) {
        if (e instanceof ImportCopy.Stopped) return ((ImportCopy.Stopped) e).code;
        if (e instanceof AlbumWriter.SourceFailed) return MediaImportPlugin.SKIP_UNREADABLE;
        if (e.getMessage() != null && e.getMessage().contains("ENOSPC")) return ImportLimits.NO_SPACE;
        return AlbumWriter.SKIP_WRITE_FAILED;
    }
}
