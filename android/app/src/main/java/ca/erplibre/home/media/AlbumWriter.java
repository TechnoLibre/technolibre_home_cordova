package ca.erplibre.home.media;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.os.StatFs;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.provider.DocumentsContract.Root;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructStatVfs;
import android.webkit.MimeTypeMap;

import java.io.File;
import java.io.FileDescriptor;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Writes imported files into the album folders of one SAF tree, through
 * DocumentsContract under the tree's grant. One writer serves one import:
 * it keeps, per folder, the folded names already there and those it saved.
 *
 * write() never overwrites and never leaves a partial file visible:
 *  1. it reads the file's head and checks it before creating anything:
 *     MediaSniff decides the type (SKIP_NOT_MEDIA), ImportNames.typed the
 *     name (SKIP_TYPE_MISMATCH), ImportNames.unique a free one against the
 *     folder's names (SKIP_NAME_TAKEN);
 *  2. it creates a hidden part file, PART_PREFIX and 16 random hex digits,
 *     as application/octet-stream, the MIME type under which
 *     ExternalStorageProvider keeps a display name exactly. A provider that
 *     cannot rename (no FLAG_SUPPORTS_RENAME) gets the part deleted and the
 *     final name created directly, with the MIME type of its extension;
 *  3. it writes the head then the rest through ImportCopy, flushes and
 *     syncs the descriptor, and closes it;
 *  4. it renames the part to the final name; the display name read back is
 *     the name saved, so a provider that suffixed it on its own is believed;
 *  5. on any failure or cancel at steps 2 to 4 it deletes the document it
 *     created, quietly, and throws ImportException with the code:
 *     ImportCopy.SKIP_CANCELLED, too_large, batch_full, no_space (also for
 *     an IOException naming ENOSPC, as ImportLimits.NO_SPACE),
 *     MediaImportPlugin.SKIP_UNREADABLE when the source fails to read,
 *     else SKIP_WRITE_FAILED.
 *
 * At the first write into a folder, part files older than STALE_PART_MS,
 * left by a copy the process did not survive, are deleted; the prefix is
 * the app's own, so no file of the person's matches it.
 */
final class AlbumWriter {

    /** Skip reason of a head that is no audio or video format the library plays. */
    static final String SKIP_NOT_MEDIA = "not_media";
    /** Skip reason of a name whose media extension contradicts the bytes. */
    static final String SKIP_TYPE_MISMATCH = "type_mismatch";
    /** Skip reason of a name taken with every suffix up to ImportNames.MAX_SUFFIX. */
    static final String SKIP_NAME_TAKEN = "name_taken";
    /** Skip reason of a write the provider refused or failed. */
    static final String SKIP_WRITE_FAILED = "write_failed";

    /** Age past which a part file of the app's own is a leftover. */
    static final long STALE_PART_MS = 24L * 60 * 60 * 1000;

    private static final String PART_MIME = "application/octet-stream";

    private static final SecureRandom RANDOM = new SecureRandom();

    /** An album folder of the tree: its document id and its path from the root. */
    static final class Folder {
        final String docId;
        final String relPath;
        final boolean created;

        Folder(String docId, String relPath, boolean created) {
            this.docId = docId;
            this.relPath = relPath;
            this.created = created;
        }
    }

    /** A file saved: its display name and its size in bytes. */
    static final class Saved {
        final String name;
        final long size;

        Saved(String name, long size) {
            this.name = name;
            this.size = size;
        }
    }

    /** A file not saved, with its skip reason. */
    static final class ImportException extends Exception {
        final String code;

        ImportException(String code, Throwable cause) {
            super(code, cause);
            this.code = code;
        }
    }

    private final ContentResolver resolver;
    private final Uri tree;
    private final String treeDocId;
    private final DocumentsChildren children;

    /** Folded names of each folder written into, by document id: what is there and what this writer saved. */
    private final Map<String, Set<String>> taken = new HashMap<>();

    /** tree: a tree URI held with write; throws IllegalArgumentException for any other URI. */
    AlbumWriter(ContentResolver resolver, Uri tree) {
        this.resolver = resolver;
        this.tree = tree;
        this.treeDocId = DocumentsContract.getTreeDocumentId(tree);
        this.children = new DocumentsChildren(resolver, tree);
    }

    /**
     * The album folder at relPath ("" for the root itself), as TreeWalk
     * named it. Throws FileNotFoundException when no such folder exists;
     * SecurityException (grant withdrawn) propagates.
     */
    Folder album(String relPath) throws IOException {
        return new Folder(FolderPath.resolve(children, treeDocId, relPath), relPath, false);
    }

    /**
     * The folder of a new album at the root's top, name being a name
     * ImportNames.folderName accepted. A child folder of exactly that name
     * is reused, else the first whose ImportNames.fold equals the name's:
     * FAT and FUSE compare without case, so « album a » joins « Album A »
     * rather than the provider making « album a (1) ». Otherwise the folder
     * is created (created: true). relPath is the display name read back.
     */
    Folder newAlbum(String name) throws IOException {
        if (name == null || !name.equals(ImportNames.folderName(name))) {
            throw new IllegalArgumentException("folder name not checked");
        }
        List<TreeWalk.Child> listed = children.list(treeDocId);
        for (TreeWalk.Child c : listed) {
            if (c.dir && c.docId != null && name.equals(c.name)) return new Folder(c.docId, c.name, false);
        }
        String folded = ImportNames.fold(name);
        for (TreeWalk.Child c : listed) {
            if (c.dir && c.docId != null && c.name != null && folded.equals(ImportNames.fold(c.name))) {
                return new Folder(c.docId, c.name, false);
            }
        }
        Uri made = DocumentsContract.createDocument(resolver, documentUri(treeDocId), Document.MIME_TYPE_DIR, name);
        if (made == null) throw new IOException("cannot create the album folder");
        String shown = displayName(made);
        return new Folder(DocumentsContract.getDocumentId(made), shown != null ? shown : name, true);
    }

    /**
     * The folder of a new album at the root's top, always created
     * (created: true): a child of the same folded name makes it take the
     * first free « name (n) », so a download into a new folder never mixes
     * with an album already there. name is a name ImportNames.folderName
     * accepted; relPath is the display name read back.
     */
    Folder freshAlbum(String name) throws IOException {
        if (name == null || !name.equals(ImportNames.folderName(name))) {
            throw new IllegalArgumentException("folder name not checked");
        }
        Set<String> folded = new HashSet<>();
        for (TreeWalk.Child c : children.list(treeDocId)) {
            if (c.name != null) folded.add(ImportNames.fold(c.name));
        }
        String free = name.indexOf('.') < 0 ? ImportNames.unique(name, folded) : suffixed(name, folded);
        if (free == null) throw new IOException("no free album name");
        Uri made = DocumentsContract.createDocument(resolver, documentUri(treeDocId), Document.MIME_TYPE_DIR, free);
        if (made == null) throw new IOException("cannot create the album folder");
        String shown = displayName(made);
        return new Folder(DocumentsContract.getDocumentId(made), shown != null ? shown : free, true);
    }

    /** « name (n) » for the first free n, the whole name kept: a folder has no extension. */
    private static String suffixed(String name, Set<String> takenFolded) {
        if (!takenFolded.contains(ImportNames.fold(name))) return name;
        for (int n = 2; n <= ImportNames.MAX_SUFFIX; n++) {
            String candidate = name + " (" + n + ")";
            if (!takenFolded.contains(ImportNames.fold(candidate))) return candidate;
        }
        return null;
    }

    /**
     * The available bytes of the tree's volume, shown before a copy, or null
     * when unknown. First StatFs on the volume FreeSpace.volumeOf names,
     * then the provider's roots table (FreeSpace.of), which
     * ExternalStorageProvider refuses to the app: a tree grant covers
     * neither …/root nor MANAGE_DOCUMENTS.
     */
    Long freeBytes() {
        String authority = tree.getAuthority();
        String volume = FreeSpace.volumeOf(authority, treeDocId);
        if (volume != null) {
            try {
                File dir = FreeSpace.PRIMARY.equals(volume)
                    ? Environment.getExternalStorageDirectory() : new File("/storage", volume);
                return new StatFs(dir.getPath()).getAvailableBytes();
            } catch (RuntimeException e) {
                // the volume is not mounted where expected: the roots table may answer
            }
        }
        String[] columns = {Root.COLUMN_DOCUMENT_ID, Root.COLUMN_AVAILABLE_BYTES};
        try (Cursor c = resolver.query(DocumentsContract.buildRootsUri(authority), columns, null, null, null)) {
            if (c == null) return null;
            List<FreeSpace.Root> roots = new ArrayList<>();
            while (c.moveToNext()) {
                roots.add(new FreeSpace.Root(c.isNull(0) ? null : c.getString(0), c.isNull(1) ? null : c.getLong(1)));
            }
            return FreeSpace.of(roots, treeDocId);
        } catch (SecurityException e) {
            // the provider guards its roots table: unknown, never a block
            return null;
        } catch (RuntimeException e) {
            // a provider without a roots table
            return null;
        }
    }

    /**
     * The available bytes of the filesystem pfd writes to, or null. The
     * copy's no_space bound reads it on the part being written, so the
     * reserve holds on every provider that writes to a real file, the ones
     * whose roots query the app may not run included. A descriptor that is
     * not a regular file (a provider answering a pipe would report the pipe
     * filesystem's figures) or a failed call answers null.
     */
    static Long freeOf(ParcelFileDescriptor pfd) {
        try {
            FileDescriptor fd = pfd.getFileDescriptor();
            if (!OsConstants.S_ISREG(Os.fstat(fd).st_mode)) return null;
            StructStatVfs vfs = Os.fstatvfs(fd);
            return vfs.f_bavail * vfs.f_frsize;
        } catch (ErrnoException e) {
            return null;
        }
    }

    /**
     * Saves in as a file of folder f under a name derived from name, and
     * answers the name saved and its size. size, the size the source
     * announces (null when unknown), is not relied on: the bounds apply to
     * the bytes written. b, cancelled and progress go to ImportCopy.copy;
     * b.free is used when the part's descriptor gives no free space. in is
     * not closed. Throws ImportException with the skip reason, among them
     * MediaImportPlugin.SKIP_UNREADABLE when reading in fails.
     */
    Saved write(Folder f, String name, InputStream in, Long size, ImportCopy.Bound b, AtomicBoolean cancelled,
                ImportCopy.Progress progress) throws ImportException {
        byte[] head = new byte[MediaSniff.HEAD_BYTES];
        int len;
        Source source = new Source(in);
        try {
            len = ImportCopy.readHead(source, head);
        } catch (IOException e) {
            throw new ImportException(MediaImportPlugin.SKIP_UNREADABLE, e);
        }
        MediaSniff.Type type = MediaSniff.of(head, len);
        if (type == null) throw new ImportException(SKIP_NOT_MEDIA, null);
        String typed = ImportNames.typed(name, type);
        if (typed == null) throw new ImportException(SKIP_TYPE_MISMATCH, null);
        Set<String> names;
        try {
            names = namesOf(f);
        } catch (IOException | RuntimeException e) {
            throw new ImportException(SKIP_WRITE_FAILED, e);
        }
        String finalName = ImportNames.unique(typed, names);
        if (finalName == null) throw new ImportException(SKIP_NAME_TAKEN, null);

        Uri folder = documentUri(f.docId);
        Uri doc = null;
        try {
            doc = DocumentsContract.createDocument(resolver, folder, PART_MIME, partName());
            if (doc == null) throw new IOException("cannot create the part file");
            boolean partMode = renames(doc);
            if (!partMode) {
                deleteQuietly(doc);
                doc = DocumentsContract.createDocument(resolver, folder, mimeOf(finalName), finalName);
                if (doc == null) throw new IOException("cannot create the file");
            }
            long written;
            try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(doc, "w")) {
                if (pfd == null) throw new IOException("no descriptor");
                Long free = freeOf(pfd);
                ImportCopy.Bound bound = new ImportCopy.Bound(b.batchBefore, free != null ? free : b.free);
                FileOutputStream out = new FileOutputStream(pfd.getFileDescriptor());
                out.write(head, 0, len);
                written = ImportCopy.copy(source, out, len, bound, cancelled, progress);
                out.flush();
                out.getFD().sync();
                out.close();
            }
            String saved;
            if (partMode) {
                Uri renamed = DocumentsContract.renameDocument(resolver, doc, finalName);
                if (renamed == null) throw new IOException("cannot rename the part file");
                doc = renamed;
                String shown = displayName(renamed);
                saved = shown != null ? shown : finalName;
            } else {
                String shown = displayName(doc);
                saved = shown != null ? shown : finalName;
            }
            names.add(ImportNames.fold(saved));
            return new Saved(saved, written);
        } catch (IOException | RuntimeException e) {
            throw fail(doc, e);
        }
    }

    /**
     * Deletes f when this writer created it and it holds nothing: a new
     * album the import saved no file into does not stay behind. A folder
     * that cannot be listed is kept.
     */
    void dropIfEmpty(Folder f) {
        if (f == null || !f.created) return;
        try {
            if (children.list(f.docId).isEmpty()) deleteQuietly(documentUri(f.docId));
        } catch (IOException | RuntimeException e) {
            // kept: a folder whose content is unknown is never deleted
        }
    }

    /** A read of the source that failed, told apart from a failed write. */
    static final class SourceFailed extends IOException {
        SourceFailed(IOException cause) {
            super(cause.getMessage(), cause);
        }
    }

    /** The source stream, whose read failures throw SourceFailed; PhotoWriter reads through it too. */
    static final class Source extends FilterInputStream {
        Source(InputStream in) {
            super(in);
        }

        @Override
        public int read() throws IOException {
            try {
                return super.read();
            } catch (IOException e) {
                throw new SourceFailed(e);
            }
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            try {
                return super.read(b, off, len);
            } catch (IOException e) {
                throw new SourceFailed(e);
            }
        }

        @Override
        public void close() {
            // the caller closes the stream it opened
        }
    }

    /** Deletes doc when there is one, then the skip reason of e. */
    private ImportException fail(Uri doc, Exception e) {
        if (doc != null) deleteQuietly(doc);
        String code;
        if (e instanceof ImportCopy.Stopped) {
            code = ((ImportCopy.Stopped) e).code;
        } else if (e instanceof SourceFailed) {
            code = MediaImportPlugin.SKIP_UNREADABLE;
        } else if (e.getMessage() != null && e.getMessage().contains("ENOSPC")) {
            code = ImportLimits.NO_SPACE;
        } else {
            code = SKIP_WRITE_FAILED;
        }
        return new ImportException(code, e);
    }

    /**
     * The folded names of f's children, read once per folder and swept of
     * old part files then; the set this writer adds its saved names to.
     */
    Set<String> namesOf(Folder f) throws IOException {
        Set<String> names = taken.get(f.docId);
        if (names != null) return names;
        List<TreeWalk.Child> listed = children.list(f.docId);
        sweep(listed);
        names = new HashSet<>();
        for (TreeWalk.Child c : listed) {
            if (c.name != null) names.add(ImportNames.fold(c.name));
        }
        taken.put(f.docId, names);
        return names;
    }

    /** Deletes the children named with the app's part prefix whose last change is older than STALE_PART_MS. */
    private void sweep(List<TreeWalk.Child> listed) {
        long now = System.currentTimeMillis();
        for (TreeWalk.Child c : listed) {
            if (c.dir || c.docId == null || c.name == null || !c.name.startsWith(ImportNames.PART_PREFIX)) continue;
            if (c.lastModified != null && now - c.lastModified > STALE_PART_MS) deleteQuietly(documentUri(c.docId));
        }
    }

    /** Whether the provider can rename doc, read from its COLUMN_FLAGS; false when unknown. */
    boolean renames(Uri doc) {
        String[] columns = {Document.COLUMN_FLAGS};
        try (Cursor c = resolver.query(doc, columns, null, null, null)) {
            return c != null && c.moveToFirst() && !c.isNull(0)
                && (c.getInt(0) & Document.FLAG_SUPPORTS_RENAME) != 0;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** COLUMN_DISPLAY_NAME of doc, or null when the provider gives none. */
    String displayName(Uri doc) {
        String[] columns = {Document.COLUMN_DISPLAY_NAME};
        try (Cursor c = resolver.query(doc, columns, null, null, null)) {
            if (c == null || !c.moveToFirst() || c.isNull(0)) return null;
            return c.getString(0);
        } catch (RuntimeException e) {
            return null;
        }
    }

    void deleteQuietly(Uri doc) {
        try {
            DocumentsContract.deleteDocument(resolver, doc);
        } catch (FileNotFoundException | RuntimeException e) {
            // already gone, or the grant is: nothing more can be done
        }
    }

    Uri documentUri(String docId) {
        return DocumentsContract.buildDocumentUriUsingTree(tree, docId);
    }

    /** PART_PREFIX and 16 lower-case hex digits. */
    private static String partName() {
        byte[] b = new byte[8];
        RANDOM.nextBytes(b);
        StringBuilder s = new StringBuilder(ImportNames.PART_PREFIX);
        for (byte x : b) s.append(String.format(Locale.ROOT, "%02x", x & 0xFF));
        return s.toString();
    }

    /** The MIME type of name's extension, application/octet-stream when unknown. */
    private static String mimeOf(String name) {
        int dot = name.lastIndexOf('.');
        String ext = dot >= 0 ? name.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return mime != null ? mime : PART_MIME;
    }
}
