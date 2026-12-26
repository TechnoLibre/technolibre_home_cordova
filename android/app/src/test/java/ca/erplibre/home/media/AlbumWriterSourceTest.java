package ca.erplibre.home.media;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Source check on AlbumWriter, whose DocumentsContract calls need a device.
 * A file is sniffed and named before anything is created, written to a
 * hidden part file renamed once complete (or straight to its name when the
 * provider cannot rename), synced, and deleted on any failure; nothing is
 * opened for truncation; old parts swept are the app's own; the copy's
 * free-space bound comes from the descriptor being written; the free space
 * shown tries StatFs before the roots query; a new album joins the folder
 * of the same folded name.
 */
public class AlbumWriterSourceTest {

    /** Gradle runs unit tests from the module directory. */
    private static final Path WRITER =
        Paths.get("src/main/java/ca/erplibre/home/media/AlbumWriter.java");

    private static String read(Path path) throws IOException {
        return new String(Files.readAllBytes(path), StandardCharsets.UTF_8);
    }

    /** From {@code signature} up to the first line closing a member body. */
    private static String body(String signature) throws IOException {
        String src = read(WRITER);
        int at = src.indexOf(signature);
        assertTrue(signature + " exists", at >= 0);
        return src.substring(at, src.indexOf("\n    }", at));
    }

    private static int at(String src, String needle) {
        int i = src.indexOf(needle);
        assertTrue(needle + " is there", i >= 0);
        return i;
    }

    @Test
    public void writes_a_hidden_part_then_renames() throws IOException {
        String src = read(WRITER);
        assertTrue(src.contains("ImportNames.PART_PREFIX"));
        assertTrue(src.contains("\"application/octet-stream\""));
        assertTrue(src.contains("Document.FLAG_SUPPORTS_RENAME"));
        assertTrue(src.contains("DocumentsContract.renameDocument("));
        assertTrue(src.contains("getFD().sync()"));
        assertTrue(src.contains("MimeTypeMap.getSingleton().getMimeTypeFromExtension("));
        assertTrue("the part name is random", src.contains("SecureRandom"));
        String write = body("Saved write(");
        assertTrue(at(write, "renames(doc)") < at(write, "renameDocument("));
        assertTrue(body("boolean renames(Uri doc)").contains("Document.FLAG_SUPPORTS_RENAME"));
    }

    @Test
    public void deletes_what_it_created_on_any_failure() throws IOException {
        String write = body("Saved write(");
        // nothing exists before the first createDocument: the catches after it delete
        String after = write.substring(at(write, "createDocument("));
        Matcher m = Pattern.compile("catch \\(([^)]*)\\)\\s*\\{([^}]*)\\}").matcher(after);
        int catches = 0;
        while (m.find()) {
            catches++;
            assertTrue("catch (" + m.group(1) + ") deletes what was created",
                m.group(2).contains("deleteQuietly(") || m.group(2).contains("fail("));
        }
        assertTrue("write handles failures", catches > 0);
        String fail = body("private ImportException fail(");
        assertTrue(fail.contains("deleteQuietly("));
        assertTrue(fail.contains("ENOSPC"));
        assertTrue(fail.contains("ImportLimits.NO_SPACE"));
        assertTrue("a failed read is told apart", fail.contains("SKIP_UNREADABLE"));
        assertTrue(body("void deleteQuietly(").contains("DocumentsContract.deleteDocument("));
    }

    @Test
    public void never_overwrites() throws IOException {
        String src = read(WRITER);
        assertFalse(src.contains("\"wt\""));
        assertFalse(src.contains("\"rwt\""));
        assertFalse(src.contains("\"wa\""));
        String write = body("Saved write(");
        assertTrue(at(write, "ImportNames.unique(") < at(write, "createDocument("));
    }

    @Test
    public void sniffs_before_creating() throws IOException {
        String write = body("Saved write(");
        int create = at(write, "createDocument(");
        assertTrue(at(write, "ImportCopy.readHead(") < create);
        assertTrue(at(write, "MediaSniff.of(") < create);
        assertTrue(at(write, "ImportNames.typed(") < create);
        assertTrue(write.contains("SKIP_NOT_MEDIA"));
        assertTrue(write.contains("SKIP_TYPE_MISMATCH"));
        assertTrue(write.contains("SKIP_NAME_TAKEN"));
    }

    @Test
    public void sweeps_only_its_own_old_parts() throws IOException {
        String sweep = body("private void sweep(");
        assertTrue(sweep.contains("startsWith(ImportNames.PART_PREFIX)"));
        assertTrue(sweep.contains("lastModified"));
        assertTrue(sweep.contains("STALE_PART_MS"));
        assertTrue(read(WRITER).contains("STALE_PART_MS = 24L * 60 * 60 * 1000"));
    }

    @Test
    public void the_copy_bound_reads_the_part_descriptor() throws IOException {
        String write = body("Saved write(");
        int open = at(write, "openFileDescriptor(");
        assertTrue(write.substring(open).startsWith("openFileDescriptor(doc, \"w\")"));
        int free = at(write, "freeOf(");
        assertTrue(open < free);
        assertTrue(free < at(write, "ImportCopy.copy("));
        String freeOf = body("static Long freeOf(ParcelFileDescriptor pfd)");
        assertTrue(freeOf.contains("Os.fstat("));
        assertTrue(freeOf.contains("S_ISREG"));
        assertTrue(freeOf.contains("Os.fstatvfs("));
        assertTrue(freeOf.contains("f_bavail"));
        assertTrue(freeOf.contains("f_frsize"));
        assertTrue(freeOf.contains("ErrnoException"));
    }

    @Test
    public void free_bytes_tries_statfs_before_the_roots_query() throws IOException {
        String free = body("Long freeBytes()");
        int roots = at(free, "buildRootsUri(");
        assertTrue(at(free, "FreeSpace.volumeOf(") < roots);
        assertTrue(at(free, "StatFs") < roots);
        assertTrue(free.contains("FreeSpace.of("));
        assertTrue(free.contains("SecurityException"));
    }

    @Test
    public void a_new_album_joins_its_folded_twin() throws IOException {
        String album = body("Folder newAlbum(String name)");
        int exact = at(album, "name.equals(");
        int folded = at(album, "ImportNames.fold(");
        int create = at(album, "createDocument(");
        assertTrue(exact < folded);
        assertTrue(folded < create);
        assertTrue(album.contains("Document.MIME_TYPE_DIR"));
    }

    @Test
    public void an_album_is_resolved_by_its_rel_path() throws IOException {
        String album = body("Folder album(String relPath)");
        assertTrue(album.contains("FolderPath.resolve("));
        assertTrue(album.contains("FolderPath.resolve(children, treeDocId, relPath)"));
        assertTrue(read(WRITER).contains("new DocumentsChildren(resolver, tree)"));
    }

    @Test
    public void only_an_empty_created_folder_is_dropped() throws IOException {
        String drop = body("void dropIfEmpty(Folder f)");
        assertTrue(drop.contains("f.created"));
        assertTrue(drop.contains("isEmpty()"));
        assertTrue(drop.contains("deleteQuietly("));
    }

    @Test
    public void fresh_album_takes_a_free_suffix() throws IOException {
        String fresh = body("Folder freshAlbum(");
        assertTrue(fresh.contains("ImportNames.unique("));
        assertTrue(fresh.indexOf("ImportNames.unique(") < fresh.indexOf("createDocument("));
        assertFalse("never reuses a child", fresh.contains("return new Folder(c.docId"));
        assertTrue(fresh.contains(", true);"));
    }
}
