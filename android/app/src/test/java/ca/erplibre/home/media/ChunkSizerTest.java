package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** The adaptive chunk: about 20 s a request, 64 KiB aligned, within [1 MiB, max]. */
public class ChunkSizerTest {

    private static final long MIB = 1_048_576L;

    @Test
    public void starts_at_four_mib_or_the_max() {
        assertEquals(4_194_304L, new ChunkSizer(16 * MIB).next());
        assertEquals(2_097_152L, new ChunkSizer(2 * MIB).next());
    }

    @Test
    public void a_slow_link_aims_at_twenty_seconds() {
        ChunkSizer s = new ChunkSizer(16 * MIB);
        s.record(4_194_304L, 40_000L);
        assertEquals(2_097_152L, s.next());
    }

    @Test
    public void grows_at_most_twice_per_step() {
        ChunkSizer s = new ChunkSizer(16 * MIB);
        s.record(4_194_304L, 1_000L);
        assertEquals(8_388_608L, s.next());
    }

    @Test
    public void stays_between_one_mib_and_the_max() {
        ChunkSizer s = new ChunkSizer(16 * MIB);
        s.record(1_048_576L, 600_000L);
        assertEquals(1_048_576L, s.next());
        ChunkSizer f = new ChunkSizer(16 * MIB);
        for (int i = 0; i < 10; i++) f.record(16 * MIB, 100L);
        assertEquals(16_777_216L, f.next());
    }

    @Test
    public void aligned_to_64_kib() {
        ChunkSizer s = new ChunkSizer(16 * MIB);
        s.record(3_000_000L, 20_000L);
        assertEquals(2_949_120L, s.next());
    }

    @Test
    public void shrink_halves_down_to_one_mib() {
        ChunkSizer s = new ChunkSizer(16 * MIB);
        s.shrink();
        assertEquals(2_097_152L, s.next());
        s.shrink();
        assertEquals(1_048_576L, s.next());
        s.shrink();
        assertEquals(1_048_576L, s.next());
    }

    @Test
    public void cap_below_a_refused_size_is_sticky() {
        ChunkSizer s = new ChunkSizer(16 * MIB);
        s.capBelow(2_097_152L);
        for (int i = 0; i < 10; i++) s.record(s.next(), 10L);
        assertTrue(s.next() <= 1_048_576L);
    }
}
