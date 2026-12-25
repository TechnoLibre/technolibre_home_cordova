package ca.erplibre.home.media;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The byte copy of one imported file. Pure: no Android type.
 *
 * The bytes go through one buffer of ImportLimits.BUFFER_BYTES, so a file
 * of several GB is never held in memory. ImportLimits.refuse is applied to
 * the bytes of the file written so far, before each buffer is written: a
 * source whose size was unknown, or smaller than it said, stops at the
 * bound with the code refuse() gives before a copy, and nothing past the
 * bound reaches the output. The cancel flag and the thread's interrupt are
 * read before each read.
 */
final class ImportCopy {

    /** Skip reason of a copy stopped by its cancel flag or a thread interrupt. */
    static final String SKIP_CANCELLED = "cancelled";

    private ImportCopy() {}

    /** The bytes of the file written so far, after each buffer. */
    interface Progress {
        void at(long fileBytes);
    }

    /**
     * What a file's copy may not cross: batchBefore, the bytes the import
     * saved before this file; free, the available bytes of the target
     * volume when the file started, null when unknown.
     */
    static final class Bound {
        final long batchBefore;
        final Long free;

        Bound(long batchBefore, Long free) {
            this.batchBefore = batchBefore;
            this.free = free;
        }
    }

    /**
     * A copy stopped on purpose: code is SKIP_CANCELLED or one of
     * ImportLimits.TOO_LARGE, BATCH_FULL, NO_SPACE.
     */
    static final class Stopped extends IOException {
        final String code;

        Stopped(String code) {
            super(code);
            this.code = code;
        }
    }

    /**
     * Reads from in until head is full or the stream ends, and returns the
     * bytes read (0 for an empty stream). The bytes after head stay in in.
     */
    static int readHead(InputStream in, byte[] head) throws IOException {
        int len = 0;
        while (len < head.length) {
            int n = in.read(head, len, head.length - len);
            if (n < 0) break;
            len += n;
        }
        return len;
    }

    /**
     * Copies the rest of in to out, after already bytes of the same file
     * written by the caller (its head), and returns the file's total bytes.
     * Throws Stopped when a bound would be crossed or the copy is cancelled;
     * any other IOException of either stream goes up as is. progress may be
     * null. Neither stream is closed.
     */
    static long copy(InputStream in, OutputStream out, long already, Bound b, AtomicBoolean cancelled,
                     Progress progress) throws IOException {
        String crossed = ImportLimits.refuse(already, b.batchBefore, b.free);
        if (crossed != null) throw new Stopped(crossed);
        byte[] buffer = new byte[ImportLimits.BUFFER_BYTES];
        long total = already;
        while (true) {
            if (cancelled.get() || Thread.currentThread().isInterrupted()) throw new Stopped(SKIP_CANCELLED);
            int n = in.read(buffer);
            if (n < 0) break;
            if (n == 0) continue;
            crossed = ImportLimits.refuse(total + n, b.batchBefore, b.free);
            if (crossed != null) throw new Stopped(crossed);
            out.write(buffer, 0, n);
            total += n;
            if (progress != null) progress.at(total);
        }
        return total;
    }
}
