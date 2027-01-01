package ca.erplibre.home.media;

import java.io.IOException;
import java.io.InputStream;

/**
 * The local file an upload reads. size is -1 when unknown. lastModified is
 * the value the library index stores for the file (a tree document's
 * COLUMN_LAST_MODIFIED, a MediaStore item's DATE_MODIFIED in ms), so it
 * compares with the job's mtime. openAt answers a stream positioned at
 * offset; it throws FileNotFoundException when the file is gone, and lets
 * a SecurityException through when the read grant is gone.
 */
interface FileSource {
    long size();

    long lastModified();

    InputStream openAt(long offset) throws IOException;
}
