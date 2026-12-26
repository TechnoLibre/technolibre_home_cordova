package ca.erplibre.home.media;

/**
 * Waits between tries when a server is unreachable or answers 5xx: 2 s,
 * doubled each try, capped at a minute, and MAX_ATTEMPTS tries before the
 * job fails "unreachable". A server that answers busy is retried every
 * BUSY_MS, at most MAX_BUSY times. No Android type.
 */
final class TransferBackoff {

    static final int MAX_ATTEMPTS = 8;
    static final long BUSY_MS = 2_000L;
    static final int MAX_BUSY = 30;

    private static final long FIRST_MS = 2_000L;
    private static final long CAP_MS = 60_000L;

    private TransferBackoff() {}

    /** The wait before try attempt + 1, attempt counting from 1. */
    static long delayMs(int attempt) {
        int shift = Math.max(0, Math.min(attempt - 1, 20));
        return Math.min(CAP_MS, FIRST_MS << shift);
    }

    static boolean exhausted(int attempt) {
        return attempt > MAX_ATTEMPTS;
    }
}
