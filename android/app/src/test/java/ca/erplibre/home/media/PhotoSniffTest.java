package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import org.junit.Test;

/**
 * MediaSniff.image: the photo formats from their first bytes, the IMAGE
 * family that only the photo album reads; of() stays audio and video only.
 */
public class PhotoSniffTest {

    private static byte[] ascii(String s) {
        return s.getBytes(StandardCharsets.ISO_8859_1);
    }

    private static byte[] bytes(int... values) {
        byte[] out = new byte[values.length];
        for (int i = 0; i < values.length; i++) out[i] = (byte) values[i];
        return out;
    }

    private static byte[] concat(byte[]... parts) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] p : parts) out.write(p, 0, p.length);
        return out.toByteArray();
    }

    private static byte[] padded(byte[] head) {
        byte[] out = new byte[MediaSniff.HEAD_BYTES];
        System.arraycopy(head, 0, out, 0, head.length);
        for (int i = head.length; i < out.length; i++) out[i] = 0x55;
        return out;
    }

    static byte[] jpeg() {
        return bytes(0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0);
    }

    static byte[] png() {
        return bytes(0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D);
    }

    private static byte[] ftyp(String brand) {
        return concat(bytes(0, 0, 0, 0x18), ascii("ftyp"), ascii(brand), bytes(0, 0, 0, 0));
    }

    private static void assertImage(String label, byte[] head, int signatureLen, String ext) {
        MediaSniff.Type t = MediaSniff.image(padded(head), MediaSniff.HEAD_BYTES);
        assertEquals(label, ext + " IMAGE", String.valueOf(t));
        assertEquals(label + " exact", ext + " IMAGE", String.valueOf(MediaSniff.image(head, signatureLen)));
        assertNull(label + " shorter", MediaSniff.image(head, signatureLen - 1));
        assertNull(label + " is no audio or video", MediaSniff.of(padded(head), MediaSniff.HEAD_BYTES));
    }

    @Test
    public void each_photo_format_by_its_signature() {
        assertImage("jpeg", jpeg(), 3, "jpg");
        assertImage("png", png(), 8, "png");
        assertImage("gif87", ascii("GIF87a"), 6, "gif");
        assertImage("gif89", ascii("GIF89a"), 6, "gif");
        assertImage("webp", concat(ascii("RIFF"), bytes(0, 0, 0, 0), ascii("WEBPVP8 ")), 12, "webp");
        assertImage("heic", ftyp("heic"), 12, "heic");
        assertImage("heix", ftyp("heix"), 12, "heic");
        assertImage("hevc", ftyp("hevc"), 12, "heic");
        assertImage("mif1", ftyp("mif1"), 12, "heif");
        assertImage("msf1", ftyp("msf1"), 12, "heif");
    }

    @Test
    public void audio_video_and_other_files_are_no_photo() {
        byte[] mp3 = concat(ascii("ID3"), bytes(3, 0, 0, 0, 0, 0, 0));
        byte[] wav = concat(ascii("RIFF"), bytes(0, 0, 0, 0), ascii("WAVE"));
        assertNull(MediaSniff.image(padded(mp3), MediaSniff.HEAD_BYTES));
        assertNull(MediaSniff.image(padded(wav), MediaSniff.HEAD_BYTES));
        assertNull(MediaSniff.image(padded(ftyp("isom")), MediaSniff.HEAD_BYTES));
        assertNull(MediaSniff.image(padded(ftyp("M4A ")), MediaSniff.HEAD_BYTES));
        assertNull("AVIF is not taken", MediaSniff.image(padded(ftyp("avif")), MediaSniff.HEAD_BYTES));
        assertNull(MediaSniff.image(padded(ascii("<svg xmlns=")), MediaSniff.HEAD_BYTES));
        assertNull(MediaSniff.image(padded(ascii("GIF88a")), MediaSniff.HEAD_BYTES));
        assertNull(MediaSniff.image(null, 10));
        assertNull(MediaSniff.image(jpeg(), 0));
    }

    @Test
    public void the_photo_album_reads_image_and_the_music_album_reads_of() {
        // A WAV is a RIFF too: the photo table must not take it for a WebP, nor of() a WebP for a WAV
        byte[] webp = concat(ascii("RIFF"), bytes(0, 0, 0, 0), ascii("WEBPVP8 "));
        assertNull(MediaSniff.of(padded(webp), MediaSniff.HEAD_BYTES));
        byte[] mp4 = ftyp("isom");
        assertEquals("mp4 EITHER", String.valueOf(MediaSniff.of(padded(mp4), MediaSniff.HEAD_BYTES)));
        assertNull(MediaSniff.of(padded(ftyp("heic")), MediaSniff.HEAD_BYTES));
    }
}
