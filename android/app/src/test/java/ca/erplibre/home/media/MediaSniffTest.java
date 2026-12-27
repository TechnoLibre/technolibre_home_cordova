package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

/**
 * MediaSniff: the type of a file from its first bytes only. Each head is
 * built here from the bytes of its format; each case names the length its
 * signature needs, so every shorter prefix must answer null.
 */
public class MediaSniffTest {

    /** A head, the type it gives, and the fewest bytes that give it. */
    private static final class Case {
        final String label;
        final byte[] head;
        final int signatureLen;
        final String ext;
        final MediaSniff.Family family;

        Case(String label, byte[] head, int signatureLen, String ext, MediaSniff.Family family) {
            this.label = label;
            this.head = head;
            this.signatureLen = signatureLen;
            this.ext = ext;
            this.family = family;
        }
    }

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

    /** head padded with filler bytes up to MediaSniff.HEAD_BYTES. */
    private static byte[] padded(byte[] head) {
        byte[] out = new byte[Math.max(head.length, MediaSniff.HEAD_BYTES)];
        System.arraycopy(head, 0, out, 0, head.length);
        for (int i = head.length; i < out.length; i++) out[i] = (byte) 0x55;
        return out;
    }

    /** An ID3v2 tag header: "ID3", then version, revision, flags and size bytes. */
    private static byte[] id3(int... rest) {
        return concat(ascii("ID3"), bytes(rest));
    }

    /** An Ogg page header with a one-entry segment table, then the first packet. */
    private static byte[] ogg(byte[] packet) {
        byte[] page = new byte[28];
        System.arraycopy(ascii("OggS"), 0, page, 0, 4);
        page[5] = 0x02;
        page[26] = 1;
        page[27] = (byte) packet.length;
        return concat(page, packet);
    }

    /** An ISO base media head: box size, ftyp, major brand, minor version. */
    private static byte[] ftyp(String brand) {
        return concat(bytes(0, 0, 0, 0x20), ascii("ftyp"), ascii(brand), bytes(0, 0, 2, 0));
    }

    /** An EBML header whose DocType element names docType. */
    private static byte[] ebml(String docType) {
        byte[] value = ascii(docType);
        return concat(
            bytes(0x1A, 0x45, 0xDF, 0xA3, 0x9F),
            bytes(0x42, 0x86, 0x81, 0x01),
            bytes(0x42, 0xF7, 0x81, 0x01),
            bytes(0x42, 0x82, 0x80 | value.length),
            value,
            bytes(0x42, 0x87, 0x81, 0x04));
    }

    /** Three MPEG-TS packets' sync bytes, 188 bytes apart. */
    private static byte[] ts() {
        byte[] out = new byte[MediaSniff.HEAD_BYTES];
        out[0] = 0x47;
        out[188] = 0x47;
        out[376] = 0x47;
        return out;
    }

    private static int ebmlSignatureLen(String docType) {
        return 5 + 4 + 4 + 3 + docType.length();
    }

    private static List<Case> cases() {
        List<Case> c = new ArrayList<>();
        MediaSniff.Family audio = MediaSniff.Family.AUDIO;
        MediaSniff.Family video = MediaSniff.Family.VIDEO;
        MediaSniff.Family either = MediaSniff.Family.EITHER;
        c.add(new Case("ID3v2.4", padded(id3(4, 0, 0, 0, 0, 0x02, 0x01)), 10, "mp3", audio));
        c.add(new Case("ID3v2.3", padded(id3(3, 0, 0x40, 0, 0, 0x10, 0x7F)), 10, "mp3", audio));
        c.add(new Case("ID3v2.2", padded(id3(2, 0, 0, 0x7F, 0x7F, 0x7F, 0x7F)), 10, "mp3", audio));
        c.add(new Case("fLaC", padded(concat(ascii("fLaC"), bytes(0, 0, 0, 0x22))), 4, "flac", audio));
        c.add(new Case("RIFF/WAVE", padded(concat(ascii("RIFF"), bytes(0x24, 0, 0, 0), ascii("WAVEfmt "))),
            12, "wav", audio));
        c.add(new Case("AMR", padded(ascii("#!AMR\n")), 6, "amr", audio));
        c.add(new Case("Ogg Opus", padded(ogg(ascii("OpusHead"))), 36, "opus", audio));
        c.add(new Case("Ogg Vorbis", padded(ogg(concat(bytes(0x01), ascii("vorbis"), bytes(0)))), 36, "ogg", audio));
        c.add(new Case("Ogg FLAC", padded(ogg(concat(bytes(0x7F), ascii("FLAC"), bytes(1, 0, 0)))), 36, "oga", audio));
        c.add(new Case("ftyp M4A", padded(ftyp("M4A ")), 12, "m4a", audio));
        c.add(new Case("ftyp M4B", padded(ftyp("M4B ")), 12, "m4b", audio));
        c.add(new Case("ftyp M4V", padded(ftyp("M4V ")), 12, "m4v", video));
        c.add(new Case("ftyp M4VH", padded(ftyp("M4VH")), 12, "m4v", video));
        c.add(new Case("ftyp M4VP", padded(ftyp("M4VP")), 12, "m4v", video));
        c.add(new Case("ftyp qt", padded(ftyp("qt  ")), 12, "mov", video));
        c.add(new Case("ftyp 3gp5", padded(ftyp("3gp5")), 12, "3gp", either));
        c.add(new Case("ftyp 3g2a", padded(ftyp("3g2a")), 12, "3gp", either));
        for (String brand : new String[] {
            "isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "dash", "MSNV", "f4v "}) {
            c.add(new Case("ftyp " + brand, padded(ftyp(brand)), 12, "mp4", either));
        }
        c.add(new Case("EBML webm", padded(ebml("webm")), ebmlSignatureLen("webm"), "webm", either));
        c.add(new Case("EBML matroska", padded(ebml("matroska")), ebmlSignatureLen("matroska"), "mkv", either));
        c.add(new Case("MPEG-TS", ts(), 377, "ts", video));
        c.add(new Case("ADTS", padded(bytes(0xFF, 0xF1, 0x50, 0x80)), 2, "aac", audio));
        c.add(new Case("MPEG audio", padded(bytes(0xFF, 0xFB, 0x90, 0x64)), 3, "mp3", audio));
        c.add(new Case("MPEG-2 audio", padded(bytes(0xFF, 0xF3, 0x64, 0xC4)), 3, "mp3", audio));
        c.add(new Case("MPEG-1 Layer I", padded(bytes(0xFF, 0xFF, 0x90, 0x00)), 3, "mp3", audio));
        return c;
    }

    @Test
    public void each_signature_gives_its_type() {
        for (Case k : cases()) {
            MediaSniff.Type t = MediaSniff.of(k.head, k.head.length);
            assertNotNull(k.label, t);
            assertEquals(k.label, k.ext, t.ext);
            assertEquals(k.label, k.family, t.family);
            MediaSniff.Type exact = MediaSniff.of(k.head, k.signatureLen);
            assertNotNull(k.label + " at its signature length", exact);
            assertEquals(k.label + " at its signature length", k.ext, exact.ext);
        }
    }

    @Test
    public void ogg_with_another_codec_is_not_media() {
        byte[] theora = padded(ogg(concat(bytes(0x80), ascii("theora"), bytes(3, 2))));
        assertNull(MediaSniff.of(theora, theora.length));
    }

    @Test
    public void html_svg_text_and_images_are_not_media() {
        List<byte[]> heads = new ArrayList<>();
        heads.add(ascii("<!DOCTYPE html><html><head><title>x</title></head></html>"));
        heads.add(ascii("<svg xmlns=\"http://www.w3.org/2000/svg\"><script>x()</script></svg>"));
        heads.add(ascii("<?xml version=\"1.0\"?><svg/>"));
        heads.add(ascii("#!/bin/sh\necho hello\n"));
        heads.add(ascii("%PDF-1.7\n%âãÏÓ\n"));
        heads.add(bytes(0x50, 0x4B, 0x03, 0x04, 0x14, 0, 0, 0));
        heads.add(bytes(0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46));
        heads.add(bytes(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D));
        heads.add(ascii("GIF89a\u0001\u0000\u0001\u0000"));
        heads.add(ftyp("heic"));
        heads.add(ftyp("avif"));
        heads.add(concat(ascii("RIFF"), bytes(0x24, 0, 0, 0), ascii("AVI LIST")));
        heads.add(ebml("other"));
        heads.add("Une note en texte, accentuée, sur deux lignes.\nFin.\n".getBytes(StandardCharsets.UTF_8));
        heads.add(utf16leWithBom("<html><script>alert(1)</script></html>"));
        heads.add(utf16leWithBom("hello text"));
        heads.add(utf16leWithBom("1\r\n00:00:01,000 --> 00:00:02,000\r\n"));
        heads.add(concat(bytes(0xFE, 0xFF), "<html>".getBytes(StandardCharsets.UTF_16BE)));
        heads.add(ascii("ID3 tags explained: a note on how a player reads them.\n"));
        for (byte[] h : heads) {
            assertNull(new String(h, StandardCharsets.ISO_8859_1), MediaSniff.of(h, h.length));
            byte[] p = padded(h);
            assertNull(new String(h, StandardCharsets.ISO_8859_1), MediaSniff.of(p, p.length));
        }
    }

    /** A text as a Windows editor saves it in UTF-16LE: FF FE, then two bytes per unit. */
    private static byte[] utf16leWithBom(String text) {
        return concat(bytes(0xFF, 0xFE), text.getBytes(StandardCharsets.UTF_16LE));
    }

    @Test
    public void id3_needs_a_valid_tag_header() {
        byte[] version5 = padded(id3(5, 0, 0, 0, 0, 0, 0));
        assertNull(MediaSniff.of(version5, version5.length));
        byte[] revisionFF = padded(id3(3, 0xFF, 0, 0, 0, 0, 0));
        assertNull(MediaSniff.of(revisionFF, revisionFF.length));
        byte[] sizeNotSyncsafe = padded(id3(4, 0, 0, 0, 0x80, 0, 0));
        assertNull(MediaSniff.of(sizeNotSyncsafe, sizeNotSyncsafe.length));
    }

    @Test
    public void short_heads_answer_null() {
        for (Case k : cases()) {
            for (int len = 0; len < k.signatureLen; len++) {
                assertNull(k.label + " cut to " + len, MediaSniff.of(k.head, len));
            }
        }
        byte[] ts = ts();
        assertNull(MediaSniff.of(ts, 376));
        assertNull(MediaSniff.of(new byte[0], 0));
        assertNull(MediaSniff.of(null, 0));
    }

    @Test
    public void a_len_outside_the_array_is_clamped() {
        byte[] ts = ts();
        byte[] cut = new byte[376];
        System.arraycopy(ts, 0, cut, 0, cut.length);
        assertNull(MediaSniff.of(cut, 512));
        assertNull(MediaSniff.of(ts, -1));
    }

    @Test
    public void mpeg_bad_bitrate_is_not_mp3() {
        byte[] head = padded(bytes(0xFF, 0xFB, 0xF0, 0x64));
        assertNull(MediaSniff.of(head, head.length));
        byte[] reservedLayer = padded(bytes(0xFF, 0xE1, 0x90, 0x64));
        assertNull(MediaSniff.of(reservedLayer, reservedLayer.length));
        byte[] reservedVersion = padded(bytes(0xFF, 0xEB, 0x90, 0x64));
        assertNull(MediaSniff.of(reservedVersion, reservedVersion.length));
        byte[] reservedSampleRate = padded(bytes(0xFF, 0xFB, 0x9C, 0x64));
        assertNull(MediaSniff.of(reservedSampleRate, reservedSampleRate.length));
        byte[] layerOneWithCrc = padded(bytes(0xFF, 0xFE, 0x90, 0x00));
        assertNull(MediaSniff.of(layerOneWithCrc, layerOneWithCrc.length));
        byte[] mpeg2Adts = padded(bytes(0xFF, 0xF9, 0x50, 0x80));
        MediaSniff.Type adts = MediaSniff.of(mpeg2Adts, mpeg2Adts.length);
        assertNotNull(adts);
        assertEquals("aac", adts.ext);
    }

    @Test
    public void every_ext_is_indexed_by_the_scan() {
        for (Case k : cases()) {
            MediaSniff.Type t = MediaSniff.of(k.head, k.head.length);
            String kind = MediaKinds.kindOf("x." + t.ext, null);
            assertNotNull(k.label + " ." + t.ext, kind);
            if (t.family == MediaSniff.Family.AUDIO) {
                assertEquals(k.label, MediaKinds.AUDIO, kind);
            } else if (t.family == MediaSniff.Family.VIDEO) {
                assertEquals(k.label, MediaKinds.VIDEO, kind);
            } else {
                assertTrue(k.label, MediaKinds.AUDIO.equals(kind) || MediaKinds.VIDEO.equals(kind));
            }
        }
    }
}
