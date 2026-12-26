package ca.erplibre.home.media;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Where a download writes one file: a part kept between runs, then renamed
 * to its final name once its SHA-256 matched. length is what the part holds
 * now; read reads it from byte 0 (the resume re-hashes it); openAt answers
 * a stream writing at offset, whose flush and close sync, and throws
 * NotSeekable when the provider cannot position; durable says whether the
 * last stream openAt answered writes a regular file, whose sync reaches
 * storage (true while none was opened); truncate empties it; freeBytes is
 * the free space of its volume, null when unknown. commit
 * renames it to exactly name and answers the name saved; a name already
 * taken in the folder, or a provider that saves another name, throws
 * Conflict once the part or the renamed document is deleted. delete removes
 * the part quietly.
 */
interface PartSink {

    /** The provider cannot write at an offset: the part starts over. */
    final class NotSeekable extends IOException {
        NotSeekable() {
            super("not seekable");
        }
    }

    /** The final name is taken (by the folded name) in the folder: nothing was renamed. */
    final class Conflict extends IOException {
        Conflict() {
            super("conflict");
        }
    }

    long length() throws IOException;

    InputStream read() throws IOException;

    OutputStream openAt(long offset) throws IOException;

    boolean durable();

    void truncate() throws IOException;

    Long freeBytes();

    String commit(String name) throws IOException;

    void delete();
}
