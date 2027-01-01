package ca.erplibre.home.media;

import java.nio.charset.StandardCharsets;

/**
 * The type of an imported file, read from its first bytes. A file name or
 * an announced MIME is the sender's word: another app, a browser or a
 * computer chooses it, so a page or a script renamed « song.mp3 » would
 * pass a check on names. The head alone decides here; a body that lies
 * after a valid head is the player's to refuse when it is played.
 *
 * of(head, len) reads head[0..len) only and applies this table, first match
 * wins: an ID3v2 tag header → mp3; fLaC → flac; RIFF + WAVE → wav;
 * #!AMR → amr; OggS whose first packet is OpusHead, vorbis or FLAC → opus,
 * ogg, oga; ftyp with an audio, video or generic ISO brand → m4a, m4b, m4v,
 * mov, 3gp, mp4; EBML whose first DocType is webm or matroska → webm, mkv;
 * three MPEG-TS sync bytes 188 apart → ts; an ADTS or MPEG audio frame
 * header → aac, mp3.
 * Anything else, too short a head included, is null. Every extension it
 * answers is one MediaKinds indexes, so the scan lists what an import saves.
 *
 * image(head, len) is the photo album's own table, never consulted by
 * of(): FF D8 FF → jpg; the PNG signature → png; GIF87a or GIF89a → gif;
 * RIFF + WEBP → webp; ftyp whose major brand is an HEVC image brand → heic,
 * or the generic HEIF brands mif1 and msf1 → heif. So a music or video
 * album, which reads of() only, refuses a photo, and the photo album,
 * which reads image() only, refuses audio and video.
 */
final class MediaSniff {

    /** Bytes read from the start of a file before deciding. */
    static final int HEAD_BYTES = 512;

    /** What a format may carry: a container such as MP4 holds either; IMAGE comes from image() only. */
    enum Family { AUDIO, VIDEO, EITHER, IMAGE }

    /** The extension a file of this format is saved under, and its family. */
    static final class Type {
        final String ext;
        final Family family;

        Type(String ext, Family family) {
            this.ext = ext;
            this.family = family;
        }

        @Override
        public String toString() {
            return ext + " " + family;
        }
    }

    private static final int TS_PACKET = 188;

    private static final byte[] ID3 = ascii("ID3");
    private static final byte[] FLAC = ascii("fLaC");
    private static final byte[] RIFF = ascii("RIFF");
    private static final byte[] WAVE = ascii("WAVE");
    private static final byte[] AMR = ascii("#!AMR\n");
    private static final byte[] OGG = ascii("OggS");
    private static final byte[] OPUS_HEAD = ascii("OpusHead");
    private static final byte[] VORBIS = ascii("\u0001vorbis");
    private static final byte[] OGG_FLAC = ascii("\u007fFLAC");
    private static final byte[] FTYP = ascii("ftyp");
    private static final byte[] EBML = {0x1A, 0x45, (byte) 0xDF, (byte) 0xA3};

    private static final byte[] JPEG = {(byte) 0xFF, (byte) 0xD8, (byte) 0xFF};
    private static final byte[] PNG = {(byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A};
    private static final byte[] GIF87 = ascii("GIF87a");
    private static final byte[] GIF89 = ascii("GIF89a");
    private static final byte[] WEBP = ascii("WEBP");

    /** Major brands of an HEVC-coded HEIF image or sequence (ISO/IEC 23008-12). */
    private static final String[] HEIC_BRANDS = {"heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs"};
    /** Generic HEIF major brands: an image (mif1) or an image sequence (msf1). */
    private static final String[] HEIF_BRANDS = {"mif1", "msf1"};

    private static final String[] MP4_BRANDS = {
        "isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "dash", "MSNV", "f4v "};

    private MediaSniff() {}

    private static byte[] ascii(String s) {
        return s.getBytes(StandardCharsets.ISO_8859_1);
    }

    /** The type of the file whose first len bytes are head, or null when it is not media. */
    static Type of(byte[] head, int len) {
        if (head == null || len <= 0) return null;
        int n = Math.min(len, head.length);
        if (id3(head, n)) return new Type("mp3", Family.AUDIO);
        if (at(head, n, 0, FLAC)) return new Type("flac", Family.AUDIO);
        if (at(head, n, 0, RIFF) && at(head, n, 8, WAVE)) return new Type("wav", Family.AUDIO);
        if (at(head, n, 0, AMR)) return new Type("amr", Family.AUDIO);
        if (at(head, n, 0, OGG)) return ogg(head, n);
        if (at(head, n, 4, FTYP)) return ftyp(head, n);
        if (at(head, n, 0, EBML)) return ebml(head, n);
        if (n > 2 * TS_PACKET && head[0] == 0x47 && head[TS_PACKET] == 0x47 && head[2 * TS_PACKET] == 0x47) {
            return new Type("ts", Family.VIDEO);
        }
        return mpegAudio(head, n);
    }

    /** The image type of the file whose first len bytes are head, or null when it is no photo format. */
    static Type image(byte[] head, int len) {
        if (head == null || len <= 0) return null;
        int n = Math.min(len, head.length);
        if (at(head, n, 0, JPEG)) return new Type("jpg", Family.IMAGE);
        if (at(head, n, 0, PNG)) return new Type("png", Family.IMAGE);
        if (at(head, n, 0, GIF87) || at(head, n, 0, GIF89)) return new Type("gif", Family.IMAGE);
        if (at(head, n, 0, RIFF) && at(head, n, 8, WEBP)) return new Type("webp", Family.IMAGE);
        if (at(head, n, 4, FTYP) && n >= 12) {
            String brand = new String(head, 8, 4, StandardCharsets.ISO_8859_1);
            for (String b : HEIC_BRANDS) {
                if (b.equals(brand)) return new Type("heic", Family.IMAGE);
            }
            for (String b : HEIF_BRANDS) {
                if (b.equals(brand)) return new Type("heif", Family.IMAGE);
            }
        }
        return null;
    }

    /**
     * An ID3v2 tag header: "ID3", a major version 2, 3 or 4, a revision
     * other than 0xFF, a flags byte, then a size of four syncsafe bytes
     * (each under 0x80). A text that merely starts with the letters ID3
     * fails on the version byte.
     */
    private static boolean id3(byte[] head, int n) {
        if (n < 10 || !at(head, n, 0, ID3)) return false;
        int major = head[3] & 0xFF;
        if (major < 2 || major > 4 || (head[4] & 0xFF) == 0xFF) return false;
        for (int i = 6; i < 10; i++) {
            if ((head[i] & 0x80) != 0) return false;
        }
        return true;
    }

    /** Ogg: the codec of the first packet, which follows the page's segment table. */
    private static Type ogg(byte[] head, int n) {
        if (n < 27) return null;
        int packet = 27 + (head[26] & 0xFF);
        if (n < packet + 8) return null;
        if (at(head, n, packet, OPUS_HEAD)) return new Type("opus", Family.AUDIO);
        if (at(head, n, packet, VORBIS)) return new Type("ogg", Family.AUDIO);
        if (at(head, n, packet, OGG_FLAC)) return new Type("oga", Family.AUDIO);
        return null;
    }

    /** ISO base media file: the major brand of the ftyp box at the start. */
    private static Type ftyp(byte[] head, int n) {
        if (n < 12) return null;
        String brand = new String(head, 8, 4, StandardCharsets.ISO_8859_1);
        switch (brand) {
            case "M4A ":
                return new Type("m4a", Family.AUDIO);
            case "M4B ":
                return new Type("m4b", Family.AUDIO);
            case "M4V ":
            case "M4VH":
            case "M4VP":
                return new Type("m4v", Family.VIDEO);
            case "qt  ":
                return new Type("mov", Family.VIDEO);
            default:
                break;
        }
        if (brand.startsWith("3gp") || brand.startsWith("3g2")) return new Type("3gp", Family.EITHER);
        for (String b : MP4_BRANDS) {
            if (b.equals(brand)) return new Type("mp4", Family.EITHER);
        }
        return null;
    }

    /**
     * EBML: the value of the first DocType element (ID 42 82) found after the
     * magic, whose size is read in its one-byte form (0x80 | length). Another
     * size form, a value cut by the end of the head or another DocType is null.
     */
    private static Type ebml(byte[] head, int n) {
        for (int i = EBML.length; i + 1 < n; i++) {
            if (head[i] != 0x42 || head[i + 1] != (byte) 0x82) continue;
            if (i + 2 >= n) return null;
            int size = head[i + 2] & 0xFF;
            if ((size & 0x80) == 0) return null;
            int length = size & 0x7F;
            if (i + 3 + length > n) return null;
            String docType = new String(head, i + 3, length, StandardCharsets.ISO_8859_1);
            if ("webm".equals(docType)) return new Type("webm", Family.EITHER);
            if ("matroska".equals(docType)) return new Type("mkv", Family.EITHER);
            return null;
        }
        return null;
    }

    /**
     * A raw audio frame header after an 11-bit sync. ADTS (AAC) has layer 00;
     * an MPEG audio frame has a version other than the reserved 01, a layer
     * other than the reserved 00, a bitrate index other than the invalid 1111
     * and a sample rate index other than the reserved 11. FF FE is refused:
     * it is the UTF-16LE byte order mark, which a text editor writes at the
     * start of a text, a subtitle or a playlist, and as an MPEG header it
     * would only name the rare Layer I with CRC. A second frame sync is not
     * required, since a Layer III frame can be longer than HEAD_BYTES.
     */
    private static Type mpegAudio(byte[] head, int n) {
        if (n < 2 || (head[0] & 0xFF) != 0xFF) return null;
        int b1 = head[1] & 0xFF;
        if ((b1 & 0xF6) == 0xF0) return new Type("aac", Family.AUDIO);
        if (n < 3 || b1 == 0xFE) return null;
        int b2 = head[2] & 0xFF;
        if ((b1 & 0xE0) == 0xE0
                && ((b1 >> 3) & 3) != 1
                && ((b1 >> 1) & 3) != 0
                && ((b2 >> 4) & 0xF) != 0xF
                && ((b2 >> 2) & 3) != 3) {
            return new Type("mp3", Family.AUDIO);
        }
        return null;
    }

    /** Whether head[0..n) holds sig at offset. */
    private static boolean at(byte[] head, int n, int offset, byte[] sig) {
        if (offset + sig.length > n) return false;
        for (int i = 0; i < sig.length; i++) {
            if (head[offset + i] != sig[i]) return false;
        }
        return true;
    }
}
