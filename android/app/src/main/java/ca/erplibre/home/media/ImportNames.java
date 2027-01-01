package ca.erplibre.home.media;

import java.text.Normalizer;
import java.util.Locale;
import java.util.Set;

/**
 * The names an import saves under. Pure: no Android type.
 *
 * An incoming file name (picked, shared, uploaded) is cleaned: the FAT
 * characters a memory card refuses are replaced by « _ », because the
 * documents provider would replace them itself and the name the app
 * predicts must be the name saved. A new album name typed by the person
 * is refused instead of changed: the person sees the folder that will be
 * created, never a silently different one.
 *
 * Names compare folded (NFC, then lower case): FAT and the shared storage's
 * FUSE layer compare names without case, so « Song.mp3 » and « song.MP3 »
 * are one file there and a suffix keeps both.
 *
 * MAX_NAME_BYTES leaves room under the 255-byte cap of ext4, f2fs and FUSE
 * for the « (999) » suffix unique() may add.
 */
final class ImportNames {

    static final int MAX_NAME_BYTES = 240;
    static final int MAX_FOLDER_BYTES = 240;
    static final int MAX_SUFFIX = 999;
    static final String PART_PREFIX = ".erplibre-part-";

    /** Longest extension, in code points, that a cut keeps whole. */
    private static final int MAX_EXT_CHARS = 16;

    private static final String FAT_FORBIDDEN = "\"*/:<>?\\|";

    private ImportNames() {}

    /**
     * The name an incoming file is saved under, or null when nothing is
     * left of it. Takes the part after the last « / » or « \ », normalizes
     * to NFC, replaces each forbidden character (and a lone surrogate, which
     * UTF-8 cannot carry) by « _ », drops leading dots and spaces (a hidden
     * name is never scanned) and trailing ones, then cuts the name to
     * MAX_NAME_BYTES in UTF-8, keeping an extension of at most 16 characters
     * and never splitting a surrogate pair.
     */
    static String clean(String raw) {
        if (raw == null) return null;
        int cut = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
        String s = Normalizer.normalize(raw.substring(cut + 1), Normalizer.Form.NFC);
        StringBuilder b = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); ) {
            int cp = s.codePointAt(i);
            i += Character.charCount(cp);
            if (forbidden(cp)) {
                b.append('_');
            } else {
                b.appendCodePoint(cp);
            }
        }
        s = strip(b.toString(), true);
        if (s.isEmpty()) return null;
        if (utf8Length(s) > MAX_NAME_BYTES) {
            int dot = s.lastIndexOf('.');
            if (dot > 0 && s.codePointCount(dot + 1, s.length()) <= MAX_EXT_CHARS) {
                s = fit(s.substring(0, dot), s.substring(dot), MAX_NAME_BYTES);
            } else {
                s = strip(fit(s, "", MAX_NAME_BYTES), true);
            }
        }
        return s.isEmpty() ? null : s;
    }

    /**
     * The folder name of a new album typed by the person: trimmed of spaces
     * and normalized to NFC, or null when it is empty, longer than
     * MAX_FOLDER_BYTES in UTF-8 (ext4, f2fs and FUSE cap a name at 255
     * bytes, so a bound in UTF-16 units would let a long non-ASCII name
     * through to a failed createDocument), holds a forbidden character,
     * starts with a dot (hidden, so never scanned), or is « . » or « .. ».
     */
    static String folderName(String raw) {
        if (raw == null) return null;
        String s = Normalizer.normalize(strip(raw, false), Normalizer.Form.NFC);
        if (s.isEmpty() || MediaKinds.hidden(s) || utf8Length(s) > MAX_FOLDER_BYTES) return null;
        for (int i = 0; i < s.length(); ) {
            int cp = s.codePointAt(i);
            if (forbidden(cp)) return null;
            i += Character.charCount(cp);
        }
        return s;
    }

    /**
     * The name a file of type t is saved under: name itself when its
     * extension agrees with t (a container of either family agrees with an
     * audio or video extension), name plus t's extension when it has no
     * media extension, or null when its extension contradicts the bytes.
     */
    static String typed(String name, MediaSniff.Type t) {
        if (name == null || t == null) return null;
        String kind = MediaKinds.kindOf(name, null);
        if (kind == null) return fit(name, "." + t.ext, MAX_NAME_BYTES);
        if (t.family == MediaSniff.Family.EITHER) return name;
        if (t.family == MediaSniff.Family.AUDIO && MediaKinds.AUDIO.equals(kind)) return name;
        if (t.family == MediaSniff.Family.VIDEO && MediaKinds.VIDEO.equals(kind)) return name;
        return null;
    }

    /** name with « .ext » appended, its base cut by whole code points to hold in MAX_NAME_BYTES. */
    static String withExtension(String name, String ext) {
        if (name == null || ext == null) return null;
        return fit(name, "." + ext, MAX_NAME_BYTES);
    }

    /**
     * The lower-cased extension of name, or null when it has none: an
     * extension is 1 to 16 ASCII letters or digits, one of them a letter,
     * after the last dot that is not the first character, so
     * « Track 1.5 remix » has none.
     */
    static String extensionOf(String name) {
        if (name == null) return null;
        int dot = name.lastIndexOf('.');
        if (dot <= 0) return null;
        String ext = name.substring(dot + 1);
        if (!ext.matches("[A-Za-z0-9]{1,16}") || !ext.matches(".*[A-Za-z].*")) return null;
        return ext.toLowerCase(Locale.ROOT);
    }

    /** s as the storage compares it: NFC, then lower case. */
    static String fold(String s) {
        if (s == null) return null;
        return Normalizer.normalize(s, Normalizer.Form.NFC).toLowerCase(Locale.ROOT);
    }

    /**
     * name when its fold is not in takenFolded, else « base (n).ext » for
     * the first free n from 2 to MAX_SUFFIX, else null. The extension starts
     * at the last dot; a name whose only dot is its first character has
     * none. The set is not changed: the caller adds the fold of each name it
     * saves, so twins of one batch get distinct names.
     */
    static String unique(String name, Set<String> takenFolded) {
        if (name == null) return null;
        if (!takenFolded.contains(fold(name))) return name;
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int n = 2; n <= MAX_SUFFIX; n++) {
            String candidate = base + " (" + n + ")" + ext;
            if (!takenFolded.contains(fold(candidate))) return candidate;
        }
        return null;
    }

    /** FAT's forbidden characters, the C0 controls, DEL and a lone surrogate. */
    private static boolean forbidden(int cp) {
        return cp <= 0x1F || cp == 0x7F || FAT_FORBIDDEN.indexOf(cp) >= 0
            || (cp >= Character.MIN_SURROGATE && cp <= Character.MAX_SURROGATE);
    }

    /** s without leading and trailing spaces, and dots too when dots is true. */
    private static String strip(String s, boolean dots) {
        int start = 0;
        int end = s.length();
        while (start < end && stripped(s.charAt(start), dots)) start++;
        while (end > start && stripped(s.charAt(end - 1), dots)) end--;
        return s.substring(start, end);
    }

    private static boolean stripped(char c, boolean dots) {
        return c == ' ' || (dots && c == '.');
    }

    /** base cut by whole code points so that base + ext holds in max UTF-8 bytes. */
    private static String fit(String base, String ext, int max) {
        int budget = max - utf8Length(ext);
        int used = 0;
        int end = 0;
        while (end < base.length()) {
            int cp = base.codePointAt(end);
            int size = utf8Length(cp);
            if (used + size > budget) break;
            used += size;
            end += Character.charCount(cp);
        }
        return base.substring(0, end) + ext;
    }

    private static int utf8Length(String s) {
        int total = 0;
        for (int i = 0; i < s.length(); ) {
            int cp = s.codePointAt(i);
            total += utf8Length(cp);
            i += Character.charCount(cp);
        }
        return total;
    }

    /** UTF-8 bytes of one code point; a lone surrogate counts as its 3-byte form. */
    private static int utf8Length(int cp) {
        if (cp < 0x80) return 1;
        if (cp < 0x800) return 2;
        if (cp < 0x10000) return 3;
        return 4;
    }
}
