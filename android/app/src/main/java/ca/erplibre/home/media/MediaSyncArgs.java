package ca.erplibre.home.media;

import java.util.Locale;
import java.util.Random;
import java.util.regex.Pattern;

/**
 * The checks MediaSyncPlugin applies to what JavaScript hands it, with no
 * Android type. A server key names its server as JavaScript composes the
 * id of a sync configuration (url|username|database, the URL as the app
 * stored it) and carries that URL as normalizeOdooUrl gives it, so that a
 * key can never be filed under another server. A
 * download's file name comes from a server: it must be a name the import
 * keeps as it is (ImportNames.clean), not hidden, not one of the app's own
 * parts, and of a media kind, so that a server can never make the phone
 * write outside the album or plant a file the library does not read.
 */
final class MediaSyncArgs {

    private static final Pattern HEX64 = Pattern.compile("[0-9a-f]{64}");
    private static final char[] HEX = "0123456789abcdef".toCharArray();

    /** The prefix of the app's own hidden files in an album: download and import parts. */
    static final String OWN_PREFIX = ".erplibre-";

    private MediaSyncArgs() {}

    /** Whether s is a SHA-256 in 64 lower-case hex digits. */
    static boolean sha256(String s) {
        return s != null && HEX64.matcher(s).matches();
    }

    /**
     * Whether server is the id of a sync configuration, rawUrl|username|db,
     * whose rawUrl (the URL as the app stored it) normalizes to url, with
     * url itself normalized and uid a user.
     */
    static boolean serverKey(String server, String url, String username, String db, long uid) {
        if (server == null || url == null || username == null || db == null) return false;
        if (username.isEmpty() || db.isEmpty() || uid <= 0) return false;
        if (!url.equals(normalizeUrl(url)) || url.indexOf("://") == url.length() - 3) return false;
        String tail = "|" + username + "|" + db;
        if (!server.endsWith(tail)) return false;
        return url.equals(normalizeUrl(server.substring(0, server.length() - tail.length())));
    }

    /** url as normalizeOdooUrl (src/utils/odooUrl.ts) gives it: trimmed, no trailing slash, https:// when it names no scheme. */
    static String normalizeUrl(String url) {
        String s = url.trim();
        int end = s.length();
        while (end > 0 && s.charAt(end - 1) == '/') end--;
        s = s.substring(0, end);
        String lower = s.toLowerCase(Locale.ROOT);
        if (lower.startsWith("http://") || lower.startsWith("https://")) return s;
        return "https://" + s;
    }

    /** Whether a name from a server may be written into an album as it is. */
    static boolean downloadName(String name) {
        if (name == null || name.isEmpty() || !name.equals(ImportNames.clean(name))) return false;
        if (MediaKinds.hidden(name) || name.startsWith(OWN_PREFIX)) return false;
        return MediaKinds.kindOf(name, null) != null;
    }

    /** Whether one file of a download is a track, a size the phone takes, a SHA-256 and a plain media name. */
    static boolean downloadFile(long trackId, long size, String sha, String name) {
        return trackId > 0 && size >= 0 && size <= ImportLimits.MAX_FILE_BYTES && sha256(sha) && downloadName(name);
    }

    /** A job id: 16 lower-case hex digits from r. */
    static String jobId(Random r) {
        byte[] b = new byte[8];
        r.nextBytes(b);
        char[] out = new char[16];
        for (int i = 0; i < 8; i++) {
            out[2 * i] = HEX[(b[i] >> 4) & 0xf];
            out[2 * i + 1] = HEX[b[i] & 0xf];
        }
        return new String(out);
    }
}
