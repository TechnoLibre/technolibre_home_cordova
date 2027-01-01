package ca.erplibre.home.media;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** PhotoKinds: the names and MIME types of the photo album. */
public class PhotoKindsTest {

    private static MediaSniff.Type image(String ext) {
        return new MediaSniff.Type(ext, MediaSniff.Family.IMAGE);
    }

    @Test
    public void the_album_takes_photo_extensions_and_bare_names() {
        assertArrayEquals(new String[] {"gif", "heic", "heif", "jpe", "jpeg", "jpg", "png", "webp"},
                PhotoKinds.extensions());
        assertTrue(PhotoKinds.imageOrBare("IMG_0001.JPG"));
        assertTrue(PhotoKinds.imageOrBare("scan.heic"));
        assertTrue(PhotoKinds.imageOrBare("no extension"));
        assertTrue("1.5 is no extension", PhotoKinds.imageOrBare("Photo 1.5"));
        assertFalse(PhotoKinds.imageOrBare("song.mp3"));
        assertFalse(PhotoKinds.imageOrBare("clip.mp4"));
        assertFalse(PhotoKinds.imageOrBare("page.html"));
        assertFalse(PhotoKinds.imageOrBare("drawing.svg"));
    }

    @Test
    public void a_name_is_kept_when_it_agrees_with_the_bytes() {
        assertEquals("IMG.JPG", PhotoKinds.typed("IMG.JPG", image("jpg")));
        assertEquals("IMG.jpeg", PhotoKinds.typed("IMG.jpeg", image("jpg")));
        assertEquals("a.png", PhotoKinds.typed("a.png", image("png")));
        assertEquals("a.heic", PhotoKinds.typed("a.heic", image("heif")));
        assertEquals("a.heif", PhotoKinds.typed("a.heif", image("heic")));
    }

    @Test
    public void a_name_without_a_photo_extension_takes_the_bytes_one() {
        assertEquals("scan.jpg", PhotoKinds.typed("scan", image("jpg")));
        assertEquals("Photo 1.5.png", PhotoKinds.typed("Photo 1.5", image("png")));
        assertEquals("notes.txt.webp", PhotoKinds.typed("notes.txt", image("webp")));
    }

    @Test
    public void a_contradicting_name_or_a_non_image_type_is_refused() {
        assertNull(PhotoKinds.typed("a.png", image("jpg")));
        assertNull(PhotoKinds.typed("a.gif", image("heic")));
        assertNull(PhotoKinds.typed("a.jpg", new MediaSniff.Type("mp3", MediaSniff.Family.AUDIO)));
        assertNull(PhotoKinds.typed(null, image("jpg")));
    }

    @Test
    public void the_mime_type_follows_the_bytes() {
        assertEquals("image/jpeg", PhotoKinds.mimeOf("jpg"));
        assertEquals("image/png", PhotoKinds.mimeOf("png"));
        assertEquals("image/gif", PhotoKinds.mimeOf("gif"));
        assertEquals("image/webp", PhotoKinds.mimeOf("webp"));
        assertEquals("image/heic", PhotoKinds.mimeOf("heic"));
        assertEquals("image/heif", PhotoKinds.mimeOf("heif"));
    }

    @Test
    public void a_music_album_refuses_a_photo_name_before_its_body() {
        DropSink music = new DropSink() {
            @Override
            public String album() {
                return "A";
            }

            @Override
            public Long freeBytes() {
                return null;
            }

            @Override
            public AlbumWriter.Saved save(String name, java.io.InputStream in, long size, ImportCopy.Bound b,
                                          java.util.concurrent.atomic.AtomicBoolean c, ImportCopy.Progress p) {
                return null;
            }
        };
        assertEquals(DropSink.KIND_MEDIA, music.kind());
        assertEquals(AlbumWriter.SKIP_NOT_MEDIA, music.refuseName("IMG.jpg"));
        assertNull(music.refuseName("song.mp3"));
        assertNull(music.refuseName("bare"));
        assertArrayEquals(MediaKinds.mediaExtensions(), music.extensions());
    }
}
