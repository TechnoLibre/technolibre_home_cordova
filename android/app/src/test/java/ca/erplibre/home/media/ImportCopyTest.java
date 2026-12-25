package ca.erplibre.home.media;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * ImportCopy over in-memory streams: fixed buffers, the three bounds on
 * the bytes written so far, the cancel flag read before each buffer, and
 * a head read up to 512 bytes over short reads.
 */
public class ImportCopyTest {

    /** A source that counts its reads and the largest one asked. */
    private static final class Counting extends InputStream {
        private final InputStream in;
        int reads;
        int largest;

        Counting(byte[] bytes) {
            this.in = new ByteArrayInputStream(bytes);
        }

        @Override
        public int read() throws IOException {
            reads++;
            largest = Math.max(largest, 1);
            return in.read();
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            reads++;
            largest = Math.max(largest, len);
            return in.read(b, off, len);
        }
    }

    /** A source that gives at most chunk bytes per read. */
    private static final class Trickle extends InputStream {
        private final InputStream in;
        private final int chunk;

        Trickle(byte[] bytes, int chunk) {
            this.in = new ByteArrayInputStream(bytes);
            this.chunk = chunk;
        }

        @Override
        public int read() throws IOException {
            return in.read();
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            return in.read(b, off, Math.min(len, chunk));
        }
    }

    private static byte[] bytes(int n) {
        byte[] b = new byte[n];
        for (int i = 0; i < n; i++) b[i] = (byte) (i * 31 + 7);
        return b;
    }

    private static final AtomicBoolean NOT_CANCELLED = new AtomicBoolean(false);

    private static String stopCode(InputStream in, long already, ImportCopy.Bound b) {
        try {
            ImportCopy.copy(in, new ByteArrayOutputStream(), already, b, NOT_CANCELLED, null);
            fail("the copy stops");
            return null;
        } catch (ImportCopy.Stopped s) {
            return s.code;
        } catch (IOException e) {
            throw new AssertionError(e);
        }
    }

    @Test
    public void copies_in_fixed_buffers_and_stops_at_each_bound() throws IOException {
        byte[] source = bytes(3 * ImportLimits.BUFFER_BYTES + 7);
        Counting in = new Counting(source);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        List<Long> seen = new ArrayList<>();
        long total = ImportCopy.copy(in, out, 0, new ImportCopy.Bound(0, null), NOT_CANCELLED, seen::add);
        assertEquals(source.length, total);
        assertArrayEquals(source, out.toByteArray());
        assertTrue("reads of at most one buffer", in.largest <= ImportLimits.BUFFER_BYTES);
        assertEquals(Long.valueOf(source.length), seen.get(seen.size() - 1));

        // already counts toward the file's own bound
        long nearMax = ImportLimits.MAX_FILE_BYTES - 10;
        assertEquals(ImportLimits.TOO_LARGE, stopCode(new ByteArrayInputStream(bytes(20)), nearMax,
            new ImportCopy.Bound(0, null)));
        assertEquals(ImportLimits.BATCH_FULL, stopCode(new ByteArrayInputStream(bytes(200)), 0,
            new ImportCopy.Bound(ImportLimits.MAX_BATCH_BYTES - 100, null)));
        assertEquals(ImportLimits.NO_SPACE, stopCode(new ByteArrayInputStream(bytes(200)), 0,
            new ImportCopy.Bound(0, ImportLimits.RESERVE_BYTES + 100)));
        // exactly at a bound passes
        ByteArrayOutputStream exact = new ByteArrayOutputStream();
        assertEquals(100, ImportCopy.copy(new ByteArrayInputStream(bytes(100)), exact, 0,
            new ImportCopy.Bound(0, ImportLimits.RESERVE_BYTES + 100), NOT_CANCELLED, null));
    }

    @Test
    public void a_bound_crossed_writes_nothing_past_it() {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try {
            ImportCopy.copy(new ByteArrayInputStream(bytes(200)), out, 0,
                new ImportCopy.Bound(0, ImportLimits.RESERVE_BYTES + 100), NOT_CANCELLED, null);
            fail("the copy stops");
        } catch (ImportCopy.Stopped s) {
            assertTrue(out.size() <= 100);
        } catch (IOException e) {
            throw new AssertionError(e);
        }
    }

    @Test
    public void cancel_stops_before_the_next_buffer() {
        byte[] source = bytes(3 * ImportLimits.BUFFER_BYTES);
        Counting in = new Counting(source);
        AtomicBoolean cancelled = new AtomicBoolean(false);
        try {
            ImportCopy.copy(in, new ByteArrayOutputStream(), 0, new ImportCopy.Bound(0, null), cancelled,
                done -> cancelled.set(true));
            fail("the copy stops");
        } catch (ImportCopy.Stopped s) {
            assertEquals(ImportCopy.SKIP_CANCELLED, s.code);
            assertEquals("one buffer read, none after the flag", 1, in.reads);
        } catch (IOException e) {
            throw new AssertionError(e);
        }
    }

    @Test
    public void an_interrupt_stops_like_a_cancel() {
        Thread.currentThread().interrupt();
        try {
            ImportCopy.copy(new ByteArrayInputStream(bytes(10)), new ByteArrayOutputStream(), 0,
                new ImportCopy.Bound(0, null), NOT_CANCELLED, null);
            fail("the copy stops");
        } catch (ImportCopy.Stopped s) {
            assertEquals(ImportCopy.SKIP_CANCELLED, s.code);
        } catch (IOException e) {
            throw new AssertionError(e);
        } finally {
            Thread.interrupted();
        }
    }

    @Test
    public void read_head_fills_up_to_512_or_the_end() throws IOException {
        byte[] head = new byte[MediaSniff.HEAD_BYTES];
        assertEquals(10, ImportCopy.readHead(new Trickle(bytes(10), 4), head));
        assertArrayEquals(bytes(10), Arrays.copyOf(head, 10));

        byte[] big = bytes(2000);
        InputStream in = new Trickle(big, 100);
        assertEquals(MediaSniff.HEAD_BYTES, ImportCopy.readHead(in, head));
        assertArrayEquals(Arrays.copyOf(big, MediaSniff.HEAD_BYTES), head);
        assertEquals("the rest stays in the stream", big[MediaSniff.HEAD_BYTES] & 0xFF, in.read());

        assertEquals(0, ImportCopy.readHead(new ByteArrayInputStream(new byte[0]), head));
    }
}
