package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/** SHA-256 read from a stream in 64 KiB buffers, cancellable, with progress. */
public class StreamHashTest {

    private static final class Counting extends FilterInputStream {
        int maxRead;

        Counting(InputStream in) {
            super(in);
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            maxRead = Math.max(maxRead, len);
            return super.read(b, off, len);
        }
    }

    @Test
    public void hashes_the_empty_stream_and_abc() throws Exception {
        AtomicBoolean no = new AtomicBoolean(false);
        assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            StreamHash.sha256(new ByteArrayInputStream(new byte[0]), no, null));
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            StreamHash.sha256(new ByteArrayInputStream("abc".getBytes(StandardCharsets.US_ASCII)), no, null));
    }

    @Test
    public void reads_in_64_kib_buffers() throws Exception {
        Counting c = new Counting(new ByteArrayInputStream(new byte[200_000]));
        StreamHash.sha256(c, new AtomicBoolean(false), null);
        assertTrue(c.maxRead > 0 && c.maxRead <= 65_536);
    }

    @Test
    public void stops_when_cancelled() throws Exception {
        final AtomicBoolean flag = new AtomicBoolean(false);
        try {
            StreamHash.sha256(new ByteArrayInputStream(new byte[200_000]), flag, new StreamHash.Progress() {
                @Override
                public void at(long bytes) {
                    flag.set(true);
                }
            });
            fail();
        } catch (StreamHash.Cancelled expected) {
            // the flag set inside the progress call stops the read
        }
    }

    @Test
    public void progress_reports_bytes_read() throws Exception {
        final List<Long> seen = new ArrayList<>();
        StreamHash.sha256(new ByteArrayInputStream(new byte[150_000]), new AtomicBoolean(false), new StreamHash.Progress() {
            @Override
            public void at(long bytes) {
                seen.add(bytes);
            }
        });
        assertEquals(150_000L, (long) seen.get(seen.size() - 1));
        for (int i = 1; i < seen.size(); i++) assertTrue(seen.get(i) > seen.get(i - 1));
    }

    @Test
    public void hex_is_lower_case() {
        assertEquals("00ff10", StreamHash.hex(new byte[] {0, (byte) 0xff, 0x10}));
    }
}
