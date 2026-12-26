package ca.erplibre.home.media;

import android.content.ContentResolver;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.webkit.MimeTypeMap;

import java.io.FileDescriptor;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.SyncFailedException;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * The folders and parts of downloads from Odoo in one SAF tree held with
 * write. A part is the hidden document PART_PREFIX + the job id, created
 * as application/octet-stream (under which ExternalStorageProvider keeps a
 * display name exactly), kept between runs and renamed once verified. Its
 * prefix differs from ImportNames.PART_PREFIX: the import deletes its own
 * parts after 24 h, which would take a download paused for a day; download
 * parts are swept instead when no live job names them. A provider that
 * cannot rename (no FLAG_SUPPORTS_RENAME) gets the part created under the
 * final name, visible while it downloads (the job's partName). Either way
 * the job records the id of the document it created (partId): a resume
 * reopens that document and a cancel deletes it, never a child found by a
 * name, which may be a file the person or another job put there since.
 * Folders come from AlbumWriter: an existing album by its path, or a new
 * one that takes a free « name (n) ».
 */
final class DownloadWriter {

    static final String PART_PREFIX = ".erplibre-dl-";

    private static final String PART_MIME = "application/octet-stream";

    private final ContentResolver resolver;
    private final AlbumWriter writer;
    private final DocumentsChildren children;

    DownloadWriter(ContentResolver r, Uri tree) {
        this.resolver = r;
        this.writer = new AlbumWriter(r, tree);
        this.children = new DocumentsChildren(r, tree);
    }

    /** The album folder at relPath, or a new folder for newAlbum when it is not null. */
    AlbumWriter.Folder folder(String relPath, String newAlbum) throws IOException {
        if (newAlbum != null) return writer.freshAlbum(newAlbum);
        return writer.album(relPath);
    }

    /** The child of listed that is the document j recorded creating (partId); null when none or gone. */
    static TreeWalk.Child partOf(List<TreeWalk.Child> listed, TransferJob j) {
        if (j.partId == null) return null;
        for (TreeWalk.Child c : listed) {
            if (!c.dir && j.partId.equals(c.docId)) return c;
        }
        return null;
    }

    /** The hidden part named after j's id, which only j creates. */
    private static TreeWalk.Child hiddenPartOf(List<TreeWalk.Child> listed, TransferJob j) {
        String hidden = PART_PREFIX + j.id;
        for (TreeWalk.Child c : listed) {
            if (!c.dir && c.docId != null && hidden.equals(c.name)) return c;
        }
        return null;
    }

    /**
     * The part of job j in folder f: the document j recorded (partId), or
     * the hidden part named after j's id when it was created but not yet
     * recorded, else a new one, recorded in j. On a provider without
     * rename, a final name already taken throws PartSink.Conflict before
     * anything is created.
     */
    PartSink part(AlbumWriter.Folder f, TransferJob j) throws IOException {
        List<TreeWalk.Child> listed = children.list(f.docId);
        TreeWalk.Child owned = partOf(listed, j);
        if (owned == null && j.partId == null) {
            owned = hiddenPartOf(listed, j);
            if (owned != null) {
                j.partId = owned.docId;
                j.partName = null;
            }
        }
        if (owned != null) return new SafPartSink(f, writer.documentUri(owned.docId), j.partName == null);
        j.forgetPart();
        Uri folder = writer.documentUri(f.docId);
        Uri doc = DocumentsContract.createDocument(resolver, folder, PART_MIME, PART_PREFIX + j.id);
        if (doc == null) throw new IOException("cannot create the part file");
        if (writer.renames(doc)) {
            j.partId = DocumentsContract.getDocumentId(doc);
            return new SafPartSink(f, doc, true);
        }
        writer.deleteQuietly(doc);
        if (taken(listed, j.name, null)) throw new PartSink.Conflict();
        doc = DocumentsContract.createDocument(resolver, folder, mimeOf(j.name), j.name);
        if (doc == null) throw new IOException("cannot create the file");
        String shown = writer.displayName(doc);
        if (shown != null && !shown.equals(j.name)) {
            writer.deleteQuietly(doc);
            throw new PartSink.Conflict();
        }
        j.partId = DocumentsContract.getDocumentId(doc);
        j.partName = j.name;
        return new SafPartSink(f, doc, false);
    }

    /** Deletes the part j recorded in folder f, by its document id only, and forgets it; nothing is created. */
    void drop(AlbumWriter.Folder f, TransferJob j) {
        if (j.partId == null) return;
        try {
            TreeWalk.Child c = partOf(children.list(f.docId), j);
            if (c != null) writer.deleteQuietly(writer.documentUri(c.docId));
            j.forgetPart();
        } catch (IOException | RuntimeException e) {
            // a folder that cannot be listed keeps the part until the next sweep
        }
    }

    /** Deletes the download parts of f that no live job names. */
    void sweep(AlbumWriter.Folder f, Set<String> liveJobIds) {
        try {
            for (TreeWalk.Child c : children.list(f.docId)) {
                if (c.dir || c.docId == null || c.name == null || !c.name.startsWith(PART_PREFIX)) continue;
                if (!liveJobIds.contains(c.name.substring(PART_PREFIX.length()))) {
                    writer.deleteQuietly(writer.documentUri(c.docId));
                }
            }
        } catch (IOException | RuntimeException e) {
            // a folder that cannot be listed keeps its parts until the next sweep
        }
    }

    /** Whether a child of listed other than the document except has name's folded name. */
    private static boolean taken(List<TreeWalk.Child> listed, String name, String exceptDocId) {
        String folded = ImportNames.fold(name);
        for (TreeWalk.Child c : listed) {
            if (c.name == null || (exceptDocId != null && exceptDocId.equals(c.docId))) continue;
            if (folded.equals(ImportNames.fold(c.name))) return true;
        }
        return false;
    }

    private static String mimeOf(String name) {
        int dot = name.lastIndexOf('.');
        String ext = dot >= 0 ? name.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return mime != null ? mime : PART_MIME;
    }

    /** A part document of the tree, through descriptors of the provider. */
    private final class SafPartSink implements PartSink {
        final AlbumWriter.Folder folder;
        Uri doc;
        final boolean hidden;
        /** Whether the last stream opened is on a regular file; true while none was. */
        boolean regular = true;

        SafPartSink(AlbumWriter.Folder folder, Uri doc, boolean hidden) {
            this.folder = folder;
            this.doc = doc;
            this.hidden = hidden;
        }

        @Override
        public long length() throws IOException {
            try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(doc, "r")) {
                if (pfd == null) throw new FileNotFoundException("no descriptor");
                return Os.fstat(pfd.getFileDescriptor()).st_size;
            } catch (ErrnoException e) {
                throw new IOException(e.getMessage(), e);
            }
        }

        @Override
        public InputStream read() throws IOException {
            InputStream in = resolver.openInputStream(doc);
            if (in == null) throw new FileNotFoundException("no stream");
            return in;
        }

        /** "rw" on a regular file, positioned; a provider answering a pipe cannot resume. */
        @Override
        public OutputStream openAt(long offset) throws IOException {
            ParcelFileDescriptor pfd = resolver.openFileDescriptor(doc, offset == 0 ? "rwt" : "rw");
            if (pfd == null) throw new FileNotFoundException("no descriptor");
            boolean regular;
            try {
                regular = OsConstants.S_ISREG(Os.fstat(pfd.getFileDescriptor()).st_mode);
            } catch (ErrnoException e) {
                regular = false;
            }
            if (!regular && offset > 0) {
                pfd.close();
                throw new NotSeekable();
            }
            FileOutputStream out = new FileOutputStream(pfd.getFileDescriptor());
            if (regular) out.getChannel().position(offset);
            this.regular = regular;
            return new Synced(out, pfd, regular);
        }

        @Override
        public boolean durable() {
            return regular;
        }

        @Override
        public void truncate() throws IOException {
            ParcelFileDescriptor pfd = resolver.openFileDescriptor(doc, "rwt");
            if (pfd == null) throw new FileNotFoundException("no descriptor");
            pfd.close();
        }

        @Override
        public Long freeBytes() {
            try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(doc, "r")) {
                return pfd == null ? null : AlbumWriter.freeOf(pfd);
            } catch (IOException | RuntimeException e) {
                return null;
            }
        }

        /**
         * Renames the part to exactly name, the folder listed fresh: in an
         * album the file name is the track's identity, so a « (2) » twin
         * would read as a conflict and a new file to send forever.
         */
        @Override
        public String commit(String name) throws IOException {
            if (!hidden) return name;
            String partId = DocumentsContract.getDocumentId(doc);
            if (taken(children.list(folder.docId), name, partId)) {
                writer.deleteQuietly(doc);
                throw new Conflict();
            }
            Uri renamed = DocumentsContract.renameDocument(resolver, doc, name);
            if (renamed == null) throw new IOException("cannot rename the part file");
            doc = renamed;
            String shown = writer.displayName(renamed);
            if (shown != null && !shown.equals(name)) {
                writer.deleteQuietly(renamed);
                throw new Conflict();
            }
            return name;
        }

        @Override
        public void delete() {
            writer.deleteQuietly(doc);
        }
    }

    /**
     * Syncs fd to storage. A descriptor that is not a regular file (a pipe
     * or socket a provider answered) refuses fsync with EINVAL
     * (SyncFailedException): that failure is ignored there, since nothing
     * can be synced through it; the part then reads not durable, and
     * RangeDownloader reads back and hashes the bytes the provider stored
     * before the commit. On a regular file it is thrown.
     */
    static void syncPart(FileDescriptor fd, boolean regular) throws IOException {
        try {
            fd.sync();
        } catch (SyncFailedException e) {
            if (regular) throw e;
        }
    }

    /**
     * A part stream whose flush syncs the descriptor, and whose close syncs
     * then closes it (syncPart); both then throw the error the provider
     * reported on its side of a pipe or socket (checkError), which is silent
     * on a plain file.
     */
    private static final class Synced extends OutputStream {
        private final FileOutputStream out;
        private final ParcelFileDescriptor pfd;
        private final boolean regular;

        Synced(FileOutputStream out, ParcelFileDescriptor pfd, boolean regular) {
            this.out = out;
            this.pfd = pfd;
            this.regular = regular;
        }

        @Override
        public void write(int b) throws IOException {
            out.write(b);
        }

        @Override
        public void write(byte[] b, int off, int len) throws IOException {
            out.write(b, off, len);
        }

        @Override
        public void flush() throws IOException {
            out.flush();
            syncPart(out.getFD(), regular);
            pfd.checkError();
        }

        @Override
        public void close() throws IOException {
            try {
                out.flush();
                syncPart(out.getFD(), regular);
                pfd.checkError();
            } finally {
                out.close();
                pfd.close();
            }
        }
    }
}
