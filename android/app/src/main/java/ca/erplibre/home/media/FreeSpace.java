package ca.erplibre.home.media;

import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Where the free space of a library root is read. Pure: no Android type;
 * the caller runs StatFs and the roots query.
 *
 * volumeOf() names the storage volume of an ExternalStorageProvider tree
 * from its document id, whose free space StatFs reads on the volume's
 * directory. of() picks a root from DocumentsContract's roots table, and is
 * the last resort only: a tree grant covers content://<authority>/tree/<id>
 * and its documents, never …/root, and a DocumentsProvider is guarded by
 * MANAGE_DOCUMENTS, so the roots query of ExternalStorageProvider throws
 * SecurityException for the app; other providers may answer it.
 */
final class FreeSpace {

    static final String EXTERNAL_STORAGE = "com.android.externalstorage.documents";
    static final String PRIMARY = "primary";

    /** A removable volume's id, as ExternalStorageProvider prefixes its document ids. */
    private static final Pattern VOLUME_ID = Pattern.compile("^([0-9A-F]{4}-[0-9A-F]{4}):");

    /** One row of the roots table: its document id and its available bytes, null when unknown. */
    static final class Root {
        final String documentId;
        final Long availableBytes;

        Root(String documentId, Long availableBytes) {
            this.documentId = documentId;
            this.availableBytes = availableBytes;
        }
    }

    private FreeSpace() {}

    /**
     * PRIMARY for an ExternalStorageProvider id under « primary: », the
     * volume id for one under « XXXX-XXXX: » (upper-case hex, as the
     * provider names a memory card), else null.
     */
    static String volumeOf(String authority, String treeDocId) {
        if (!EXTERNAL_STORAGE.equals(authority) || treeDocId == null) return null;
        if (treeDocId.startsWith(PRIMARY + ":")) return PRIMARY;
        Matcher m = VOLUME_ID.matcher(treeDocId);
        return m.find() ? m.group(1) : null;
    }

    /**
     * The available bytes of the root that holds treeDocId: a root whose
     * document id equals it, prefixes it before a « / », or ends with « : »
     * and prefixes it; the longest such id wins. Without a match, the only
     * root of a provider that has one; else null. A matching root whose
     * bytes are unknown answers null.
     */
    static Long of(List<Root> roots, String treeDocId) {
        if (roots == null || treeDocId == null) return null;
        Root best = null;
        for (Root r : roots) {
            if (r == null || r.documentId == null || !holds(r.documentId, treeDocId)) continue;
            if (best == null || r.documentId.length() > best.documentId.length()) best = r;
        }
        if (best != null) return best.availableBytes;
        if (roots.size() == 1 && roots.get(0) != null) return roots.get(0).availableBytes;
        return null;
    }

    private static boolean holds(String rootId, String treeDocId) {
        if (rootId.isEmpty()) return false;
        if (rootId.equals(treeDocId)) return true;
        if (!treeDocId.startsWith(rootId)) return false;
        return rootId.endsWith(":") || treeDocId.charAt(rootId.length()) == '/';
    }
}
