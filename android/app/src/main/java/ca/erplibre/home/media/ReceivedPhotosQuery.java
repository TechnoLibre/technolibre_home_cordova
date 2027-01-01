package ca.erplibre.home.media;

/**
 * The MediaStore query of the photos the drop page received: the album
 * « Pictures/ERPLibre » itself, not its sub-folders (the NFC transfer's
 * « Reçus » lives there), newest first. Pure: no Android type.
 *
 * From API 29 the rows are selected by RELATIVE_PATH and by
 * OWNER_PACKAGE_NAME, the app's own: a phone whose person granted the
 * library's read permission would otherwise list another app's files put
 * in the same folder. Below API 29 MediaStore has no owner column: the
 * rows are selected by their path (DATA) under the public folder, one
 * level deep, so every image in Pictures/ERPLibre is listed, whoever put
 * it there. The storage grant the album needed to be written also lets
 * the app read it.
 */
final class ReceivedPhotosQuery {

    /** At most this many photos are listed, newest first. */
    static final int LIMIT = 2000;

    /** DATE_ADDED then _ID, both descending: a batch received in one second keeps its order. */
    static final String SORT = "date_added DESC, _id DESC";

    final String selection;
    final String[] args;

    private ReceivedPhotosQuery(String selection, String[] args) {
        this.selection = selection;
        this.args = args;
    }

    /**
     * The query on a phone of API sdk, for the app packageName; legacyDir is
     * the absolute path of Pictures/ERPLibre, read below API 29 only.
     */
    static ReceivedPhotosQuery of(int sdk, String packageName, String legacyDir) {
        if (sdk >= MediaStorePhotos.SCOPED_SDK) {
            return new ReceivedPhotosQuery("relative_path=? AND owner_package_name=?",
                new String[] {MediaStorePhotos.RELATIVE_PATH, packageName});
        }
        String dir = legacyDir.endsWith("/") ? legacyDir : legacyDir + "/";
        return new ReceivedPhotosQuery("_data LIKE ? ESCAPE '\\' AND _data NOT LIKE ? ESCAPE '\\'",
            new String[] {like(dir) + "%", like(dir) + "%/%"});
    }

    /** s with the LIKE wildcards « % » and « _ » and the escape « \\ » escaped. */
    static String like(String s) {
        return s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
    }
}
