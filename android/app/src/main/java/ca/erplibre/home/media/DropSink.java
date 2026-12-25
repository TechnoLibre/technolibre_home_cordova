package ca.erplibre.home.media;

import java.io.InputStream;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Where the drop page puts what it receives: the one album chosen on the
 * phone before the page opened. The server streams each upload here and
 * holds no file itself; the checks of a phone import (type by the bytes,
 * names kept unique, size and free space bounds) apply in save.
 */
interface DropSink {

    /** The album's name, shown on the page. */
    String album();

    /** The free bytes of the album's volume, null when unknown. */
    Long freeBytes();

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
