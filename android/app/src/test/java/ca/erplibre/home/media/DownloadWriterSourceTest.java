package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Assume;
import org.junit.Test;

import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.SyncFailedException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Arrays;
import java.util.List;

/**
 * Source check on DownloadWriter, whose DocumentsContract calls need a
 * device: hidden parts named by the job, opened rw and positioned on a
 * regular file, restarted with rwt, renamed to the exact name, never over
 * a taken one, swept only when no live job names them, and owned by the
 * document id the job recorded, never by a name. syncPart runs here: on a
 * pipe (a mkfifo, needing a POSIX host) its fsync failure is skipped.
 */
public class DownloadWriterSourceTest {

    private static final Path WRITER = Paths.get("src/mediaodoo/java/ca/erplibre/home/media/DownloadWriter.java");

    private static String read() throws IOException {
        return new String(Files.readAllBytes(WRITER), StandardCharsets.UTF_8);
    }

    private static String body(String src, String signature) {
        int at = src.indexOf(signature);
        assertTrue(signature + " exists", at >= 0);
        return src.substring(at, src.indexOf("\n        }", at));
    }

    @Test
    public void parts_are_hidden_and_named_by_the_job() throws IOException {
        assertEquals(".erplibre-dl-", DownloadWriter.PART_PREFIX);
        assertFalse(".erplibre-dl-x".startsWith(ImportNames.PART_PREFIX));
        assertTrue(read().contains("PART_PREFIX + j.id"));
    }

    @Test
    public void resume_opens_rw_on_a_regular_file() throws IOException {
        String open = body(read(), "public OutputStream openAt(");
        assertTrue(open.contains("openFileDescriptor("));
        assertTrue(open.contains("\"rw\""));
        assertTrue(open.contains("Os.fstat"));
        assertTrue(open.contains("S_ISREG"));
        assertTrue(open.contains("getChannel().position("));
        assertTrue(open.contains("new NotSeekable()"));
    }

    @Test
    public void restart_truncates_with_rwt() throws IOException {
        assertTrue(body(read(), "public void truncate(").contains("\"rwt\""));
    }

    @Test
    public void a_part_is_synced_before_it_counts() throws IOException {
        String src = read();
        assertTrue(src.contains("fd.sync()"));
        assertTrue(body(src, "public void flush(").contains("syncPart(out.getFD(), regular)"));
        assertTrue(body(src, "public void close(").contains("syncPart(out.getFD(), regular)"));
        assertTrue(body(src, "public OutputStream openAt(").contains("new Synced(out, pfd, regular)"));
    }

    @Test
    public void a_provider_error_is_thrown_and_a_pipe_reads_not_durable() throws IOException {
        String src = read();
        assertTrue(body(src, "public void flush(").contains("pfd.checkError()"));
        String close = body(src, "public void close(");
        assertTrue(close.indexOf("pfd.checkError()") < close.indexOf("pfd.close()"));
        assertTrue(body(src, "public OutputStream openAt(").contains("this.regular = regular"));
        assertTrue(body(src, "public boolean durable(").contains("return regular"));
    }

    @Test
    public void sync_of_a_regular_file_passes() throws IOException {
        Path f = Files.createTempFile("part", ".bin");
        try (FileOutputStream out = new FileOutputStream(f.toFile())) {
            out.write(new byte[] {1, 2, 3});
            DownloadWriter.syncPart(out.getFD(), true);
        } finally {
            Files.deleteIfExists(f);
        }
    }

    @Test
    public void sync_of_a_pipe_is_skipped_and_of_a_regular_file_thrown() throws Exception {
        Path dir = Files.createTempDirectory("fifo");
        Path fifo = dir.resolve("part");
        Process mk;
        try {
            mk = new ProcessBuilder("mkfifo", fifo.toString()).start();
        } catch (IOException e) {
            Assume.assumeNoException("mkfifo is needed", e);
            return;
        }
        Assume.assumeTrue("mkfifo made the pipe", mk.waitFor() == 0);
        Thread reader = new Thread(() -> {
            try (FileInputStream in = new FileInputStream(fifo.toFile())) {
                byte[] buf = new byte[64];
                while (in.read(buf) >= 0) {
                    // Drains the pipe until the writer closes it
                }
            } catch (IOException ignored) {
                // The writer side decides the outcome
            }
        });
        reader.start();
        try (FileOutputStream out = new FileOutputStream(fifo.toFile())) {
            out.write(new byte[] {1, 2, 3});
            DownloadWriter.syncPart(out.getFD(), false);
            try {
                DownloadWriter.syncPart(out.getFD(), true);
                fail("fsync of a pipe fails with EINVAL; on a regular descriptor that failure is thrown");
            } catch (SyncFailedException expected) {
                // A descriptor said regular whose fsync fails is a write failure
            }
        } finally {
            reader.join(5000);
            Files.deleteIfExists(fifo);
            Files.deleteIfExists(dir);
        }
    }

    @Test
    public void commit_never_overwrites() throws IOException {
        String src = read();
        assertFalse(src.contains("ImportNames.unique("));
        assertFalse(src.contains("DocumentsContract.deleteDocument("));
        String commit = body(src, "public String commit(");
        assertTrue(commit.contains("taken(children.list("));
        assertTrue(commit.indexOf("taken(") < commit.indexOf("renameDocument("));
        assertTrue(commit.contains("!shown.equals(name)"));
        assertTrue(src.contains("ImportNames.fold("));
    }

    @Test
    public void sweep_takes_only_parts_without_a_live_job() throws IOException {
        int at = read().indexOf("void sweep(");
        String sweep = read().substring(at, read().indexOf("\n    }", at));
        assertTrue(sweep.contains("startsWith(PART_PREFIX)"));
        assertTrue(sweep.contains("!liveJobIds.contains("));
    }

    @Test
    public void folders_come_from_album_writer() throws IOException {
        String src = read();
        assertTrue(src.contains("writer.freshAlbum("));
        assertTrue(src.contains("writer.album("));
    }

    @Test
    public void a_provider_without_rename_writes_the_final_name() throws IOException {
        String src = read();
        assertTrue(src.contains("writer.renames(doc)"));
        assertTrue(src.contains("j.partName = j.name"));
        int part = src.indexOf("PartSink part(");
        String p = src.substring(part, src.indexOf("\n    }", part));
        assertTrue(p.indexOf("taken(listed, j.name") < p.indexOf("createDocument(resolver, folder, mimeOf("));
    }
    @Test
    public void a_part_is_owned_by_its_document_id_never_by_a_name() {
        TransferJob j = new TransferJob("00000000000000aa", "b1", TransferJob.DOWN, "s1", 3L);
        j.name = "01.flac";
        List<TreeWalk.Child> listed = Arrays.asList(
            new TreeWalk.Child("primary:Live/01.flac", "01.flac", null, null, null, false),
            new TreeWalk.Child("primary:Live/.erplibre-dl-00000000000000aa", ".erplibre-dl-00000000000000aa", null, null,
                null, false));
        assertNull("nothing recorded", DownloadWriter.partOf(listed, j));
        j.partName = "01.flac";
        assertNull("a name alone owns nothing", DownloadWriter.partOf(listed, j));
        j.partId = "primary:Live/01.flac";
        assertSame(listed.get(0), DownloadWriter.partOf(listed, j));
        j.partId = "primary:Live/gone.flac";
        assertNull(DownloadWriter.partOf(listed, j));
    }

    @Test
    public void drop_deletes_the_recorded_document_and_forgets_it() throws IOException {
        String src = read();
        int at = src.indexOf("void drop(");
        String drop = src.substring(at, src.indexOf("\n    }", at));
        assertTrue(drop.contains("if (j.partId == null) return;"));
        assertTrue(drop.contains("partOf(children.list("));
        assertTrue(drop.contains("j.forgetPart()"));
        assertFalse(drop.contains("c.name"));
        int part = src.indexOf("PartSink part(");
        String p = src.substring(part, src.indexOf("\n    }", part));
        assertTrue(p.contains("j.partId = DocumentsContract.getDocumentId(doc)"));
        assertFalse(p.contains("j.partName != null ? j.partName"));
    }
}
