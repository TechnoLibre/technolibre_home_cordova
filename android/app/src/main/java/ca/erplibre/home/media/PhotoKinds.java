package ca.erplibre.home.media;

import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

/**
 * The names and the MIME types of the photo album's files. Pure: no
 * Android type.
 *
 * The album takes the formats MediaSniff.image recognises: JPEG, PNG,
 * WebP, HEIC/HEIF and GIF. A name's extension is ImportNames.extensionOf,
 * the rule the music albums' drop check applies too.
 */
final class PhotoKinds {

    /** Each extension the album takes, and the MediaSniff.image ext it stands for. */
    private static final Map<String, String> EXT_TYPE = new HashMap<>();
    /** The MIME type of each MediaSniff.image ext. */
    private static final Map<String, String> MIME = new HashMap<>();

    static {
        EXT_TYPE.put("jpg", "jpg");
        EXT_TYPE.put("jpeg", "jpg");
        EXT_TYPE.put("jpe", "jpg");
        EXT_TYPE.put("png", "png");
        EXT_TYPE.put("gif", "gif");
        EXT_TYPE.put("webp", "webp");
        // HEIC is HEIF coded in HEVC: either extension names either brand
        EXT_TYPE.put("heic", "heif");
        EXT_TYPE.put("heif", "heif");
        MIME.put("jpg", "image/jpeg");
        MIME.put("png", "image/png");
        MIME.put("gif", "image/gif");
        MIME.put("webp", "image/webp");
        MIME.put("heic", "image/heic");
        MIME.put("heif", "image/heif");
    }

    private PhotoKinds() {}

    /** Every extension the album takes, sorted: the page's file check and its picker. */
    static String[] extensions() {
        String[] all = EXT_TYPE.keySet().toArray(new String[0]);
        Arrays.sort(all);
        return all;
    }

    /** Whether name has no extension, or one the album takes. */
    static boolean imageOrBare(String name) {
        String ext = ImportNames.extensionOf(name);
        return ext == null || EXT_TYPE.containsKey(ext);
    }

    /** The MIME type of a MediaSniff.image ext, image/jpeg for an unknown one. */
    static String mimeOf(String ext) {
        String mime = MIME.get(ext);
        return mime != null ? mime : "image/jpeg";
    }

    /**
     * The name an image of type t is saved under: name itself when its
     * extension agrees with t (heic and heif agree with either HEIF type),
     * name plus t's extension when it has none the album takes, or null
     * when its extension contradicts the bytes or t is no image type.
     */
    static String typed(String name, MediaSniff.Type t) {
        if (name == null || t == null || t.family != MediaSniff.Family.IMAGE) return null;
        String ext = ImportNames.extensionOf(name);
        String stands = ext == null ? null : EXT_TYPE.get(ext);
        if (stands == null) return ImportNames.withExtension(name, t.ext);
        String wanted = "heic".equals(t.ext) ? "heif" : t.ext;
        return stands.equals(wanted) ? name : null;
    }
}
