package ca.erplibre.home.media;

import java.io.InputStream;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The drop page's photo target: the phone's photo album, written through
 * PhotoWriter. It takes names with no extension or a photo one
 * (PhotoKinds), and the bytes decide (MediaSniff.image), so audio and
 * video are refused with PhotoWriter.SKIP_NOT_IMAGE.
 */
final class PhotoSink implements DropSink {

    private final PhotoWriter writer;
    private final String album;

    /** album: the folder the page names, such as « Pictures/ERPLibre ». */
    PhotoSink(PhotoWriter writer, String album) {
        this.writer = writer;
        this.album = album;
    }

    @Override
    public String album() {
        return album;
    }

    @Override
    public Long freeBytes() {
        try {
            return writer.freeBytes();
        } catch (RuntimeException e) {
            return null;
        }
    }

    @Override
    public String kind() {
        return KIND_PHOTOS;
    }

    @Override
    public String refuseName(String name) {
        return PhotoKinds.imageOrBare(name) ? null : PhotoWriter.SKIP_NOT_IMAGE;
    }

    @Override
    public String[] extensions() {
        return PhotoKinds.extensions();
    }

    @Override
    public AlbumWriter.Saved save(String name, InputStream in, long size, ImportCopy.Bound b, AtomicBoolean cancelled,
                                  ImportCopy.Progress p) throws AlbumWriter.ImportException {
        return writer.write(name, in, size, b, cancelled, p);
    }
}
