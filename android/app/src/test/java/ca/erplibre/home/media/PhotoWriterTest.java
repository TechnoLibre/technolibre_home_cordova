package ca.erplibre.home.media;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.Test;

/**
 * PhotoWriter and PhotoSink: a received photo goes into the album pending,
 * then published under a free name; anything else is refused before an
 * entry exists, and a failure discards the entry.
 */
public class PhotoWriterTest {

    private final MemoryPhotoStore store = new MemoryPhotoStore();
    private final PhotoWriter writer = new PhotoWriter(store);
    private final ImportCopy.Bound open = new ImportCopy.Bound(0, null);

    private static byte[] jpeg(int size) {
        byte[] b = new byte[size];
        b[0] = (byte) 0xFF;
        b[1] = (byte) 0xD8;
        b[2] = (byte) 0xFF;
        return b;
    }

    private static byte[] mp3(int size) {
        byte[] b = new byte[size];
        b[0] = 'I';
        b[1] = 'D';
        b[2] = '3';
        b[3] = 3;
        return b;
    }

    private AlbumWriter.Saved save(String name, byte[] body) throws AlbumWriter.ImportException {
        return writer.write(name, new ByteArrayInputStream(body), (long) body.length, open, new AtomicBoolean(),
                null);
    }

    private String refusal(String name, byte[] body) {
        try {
            save(name, body);
        } catch (AlbumWriter.ImportException e) {
            return e.code;
        }
        fail(name + " was saved");
        return null;
    }

    @Test
    public void a_photo_is_written_pending_then_published_with_its_bytes() throws Exception {
        byte[] body = jpeg(200_000);
        boolean[] pendingWhileWriting = {false};
        ImportCopy.Progress p = bytes -> {
            MemoryPhotoStore.Entry e = store.created.get(0);
            pendingWhileWriting[0] = e.pending && !store.published.containsValue(e);
        };
        AlbumWriter.Saved s = writer.write("IMG_0001.JPG", new ByteArrayInputStream(body), (long) body.length, open,
                new AtomicBoolean(), p);
        assertTrue("invisible while written", pendingWhileWriting[0]);
        assertEquals("IMG_0001.JPG", s.name);
        assertEquals(body.length, s.size);
        MemoryPhotoStore.Entry e = store.published.get("IMG_0001.JPG");
        assertFalse(e.pending);
        assertEquals("image/jpeg", e.mime);
        assertArrayEquals(body, e.bytes.toByteArray());
        assertEquals(0, store.leftovers());
    }

    @Test
    public void names_stay_unique_against_the_album_and_the_batch() throws Exception {
        store.existing.add("img.jpg");
        assertEquals("IMG (2).jpg", save("IMG.jpg", jpeg(100)).name);
        assertEquals("IMG (3).jpg", save("IMG.jpg", jpeg(100)).name);
        assertEquals("scan.jpg", save("scan", jpeg(100)).name);
        assertEquals("the album's names are read once", 1, store.namesRead);
    }

    @Test
    public void a_name_the_store_changed_is_believed() throws Exception {
        store.renameTo = "IMG (1).jpg";
        assertEquals("IMG (1).jpg", save("IMG.jpg", jpeg(100)).name);
        store.renameTo = null;
        assertEquals("IMG (1) (2).jpg", save("IMG (1).jpg", jpeg(100)).name);
    }

    @Test
    public void audio_video_and_other_files_are_refused_before_any_entry() {
        assertEquals(PhotoWriter.SKIP_NOT_IMAGE, refusal("song.jpg", mp3(4_000)));
        assertEquals(PhotoWriter.SKIP_NOT_IMAGE,
                refusal("page", "<!DOCTYPE html><html></html>".getBytes(StandardCharsets.UTF_8)));
        assertEquals(PhotoWriter.SKIP_NOT_IMAGE, refusal("empty.jpg", new byte[0]));
        assertEquals(AlbumWriter.SKIP_TYPE_MISMATCH, refusal("photo.png", jpeg(100)));
        assertTrue(store.created.isEmpty());
    }

    @Test
    public void a_file_past_the_free_space_is_discarded() {
        store.pendingFree = ImportLimits.RESERVE_BYTES + 1_000;
        assertEquals(ImportLimits.NO_SPACE, refusal("big.jpg", jpeg(5_000)));
        assertEquals(1, store.created.size());
        assertTrue(store.created.get(0).discarded);
        assertTrue(store.published.isEmpty());
        assertEquals(0, store.leftovers());
    }

    @Test
    public void the_bound_falls_back_on_the_album_free_space() {
        ImportCopy.Bound tight = new ImportCopy.Bound(0, ImportLimits.RESERVE_BYTES + 10L);
        try {
            writer.write("a.jpg", new ByteArrayInputStream(jpeg(1_000)), 1_000L, tight, new AtomicBoolean(), null);
            fail("saved");
        } catch (AlbumWriter.ImportException e) {
            assertEquals(ImportLimits.NO_SPACE, e.code);
        }
        assertEquals(0, store.leftovers());
    }

    @Test
    public void a_cancel_discards_the_entry() {
        AtomicBoolean cancelled = new AtomicBoolean();
        ImportCopy.Progress p = bytes -> cancelled.set(true);
        try {
            writer.write("a.jpg", new ByteArrayInputStream(jpeg(300_000)), 300_000L, open, cancelled, p);
            fail("saved");
        } catch (AlbumWriter.ImportException e) {
            assertEquals(ImportCopy.SKIP_CANCELLED, e.code);
        }
        assertTrue(store.created.get(0).discarded);
        assertTrue(store.published.isEmpty());
    }

    @Test
    public void a_source_that_fails_is_unreadable_and_discarded() {
        byte[] head = jpeg(MediaSniff.HEAD_BYTES);
        InputStream broken = new InputStream() {
            int at;

            @Override
            public int read() throws IOException {
                if (at < head.length) return head[at++] & 0xFF;
                throw new IOException("reset");
            }
        };
        try {
            writer.write("a.jpg", broken, null, open, new AtomicBoolean(), null);
            fail("saved");
        } catch (AlbumWriter.ImportException e) {
            assertEquals(MediaImportPlugin.SKIP_UNREADABLE, e.code);
        }
        assertTrue(store.created.get(0).discarded);
    }

    @Test
    public void a_publish_that_fails_discards_the_entry() {
        store.failPublish = true;
        assertEquals(AlbumWriter.SKIP_WRITE_FAILED, refusal("a.jpg", jpeg(100)));
        assertTrue(store.created.get(0).discarded);
        assertTrue(store.published.isEmpty());
    }

    @Test
    public void the_photo_sink_takes_photos_only() throws Exception {
        PhotoSink sink = new PhotoSink(writer, "Pictures/ERPLibre");
        assertEquals(DropSink.KIND_PHOTOS, sink.kind());
        assertEquals("Pictures/ERPLibre", sink.album());
        assertArrayEquals(PhotoKinds.extensions(), sink.extensions());
        assertNull(sink.refuseName("IMG.HEIC"));
        assertNull(sink.refuseName("bare"));
        assertEquals(PhotoWriter.SKIP_NOT_IMAGE, sink.refuseName("song.mp3"));
        assertEquals(PhotoWriter.SKIP_NOT_IMAGE, sink.refuseName("clip.mp4"));
        store.free = 123L;
        assertEquals(Long.valueOf(123L), sink.freeBytes());
        AlbumWriter.Saved s = sink.save("a.jpg", new ByteArrayInputStream(jpeg(10)), 10, open, new AtomicBoolean(),
                null);
        assertEquals(Arrays.asList("a.jpg"), Arrays.asList(store.published.keySet().toArray(new String[0])));
        assertEquals(10, s.size);
    }
}
