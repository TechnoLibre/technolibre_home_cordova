package ca.erplibre.home.media;

/**
 * The size of the next chunk or range of a transfer. It aims at TARGET_MS
 * (20 s) per request, so that a link 1.5 times slower still answers within
 * the 30 s a request may take; it grows at most twofold a step, stays
 * between MIN and the max (the server's chunk size, or its range cap), and
 * is aligned to ALIGN (64 KiB), the read buffer. capBelow lowers the max
 * for good after a proxy refused a body of that size, so record never grows
 * back over it. No Android type.
 */
final class ChunkSizer {

    static final long MIN = 1_048_576L;
    static final long START = 4_194_304L;
    static final long ALIGN = 65_536L;
    static final long TARGET_MS = 20_000L;

    private long max;
    private long next;

    ChunkSizer(long max) {
        this.max = max;
        this.next = Math.min(START, max);
    }

    long next() {
        return next;
    }

    /** Sizes the next request from the rate of the last one: bytes moved in elapsedMs. */
    void record(long bytes, long elapsedMs) {
        long aimed = align(bytes * TARGET_MS / Math.max(elapsedMs, 1L));
        next = clamp(Math.min(aimed, 2 * next));
    }

    void shrink() {
        next = clamp(align(next / 2));
    }

    /** Caps the max under a refused body size, for the rest of this sizer's life. */
    void capBelow(long refused) {
        max = Math.max(Math.min(MIN, max), align(refused / 2));
        next = Math.min(next, max);
    }

    private long clamp(long n) {
        long lo = Math.min(MIN, max);
        return Math.max(lo, Math.min(n, max));
    }

    private static long align(long n) {
        return n / ALIGN * ALIGN;
    }
}
