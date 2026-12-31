package ca.erplibre.home.media;

import java.io.InputStream;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Where the drop page puts what it receives: the one album chosen on the
 * phone before the page opened, a music or video album (KIND_MEDIA) or the
 * phone's photo album (KIND_PHOTOS). The server streams each upload here
 * and holds no file itself; the checks of a phone import (type by the
 * bytes, names kept unique, size and free space bounds) apply in save.
 *
 * The defaults describe a music or video album: names with no extension
 * or a media one, AlbumWriter.SKIP_NOT_MEDIA otherwise.
 */
interface DropSink {

    /** A music or video album: audio and video files. */
    String KIND_MEDIA = "media";
    /** The phone's photo album: images only. */
    String KIND_PHOTOS = "photos";

    /** The album's name, shown on the page. */
    String album();

    /** The free bytes of the album's volume, null when unknown. */
    Long freeBytes();

    /** KIND_MEDIA or KIND_PHOTOS: the page says what it takes from it. */
    default String kind() {
        return KIND_MEDIA;
    }

    /**
     * The skip reason a file of this name gets before its body is read,
     * or null when its bytes decide: a name with no extension passes, one
     * with an extension of another family does not.
     */
    default String refuseName(String name) {
        return ImportNames.extensionOf(name) == null || MediaKinds.kindOf(name, null) != null
            ? null : AlbumWriter.SKIP_NOT_MEDIA;
    }

    /** The extensions the page's own check lets through, sorted. */
    default String[] extensions() {
        return MediaKinds.mediaExtensions();
    }

    /**
     * Writes size bytes read from in under name, or a free variant of it,
     * within the bound b, stopping when cancelled turns true. Throws
     * ImportException with the skip reason when nothing is saved; a part
     * already written is deleted first.
     */
    AlbumWriter.Saved save(String name, InputStream in, long size, ImportCopy.Bound b,
                           AtomicBoolean cancelled, ImportCopy.Progress p)
            throws AlbumWriter.ImportException;
}
