package ca.erplibre.home.media;

import java.util.HashMap;
import java.util.Map;

/**
 * The tokens that tie a start of MediaKeyActivity to the plugin call that
 * asked for it. A token is a number begin gives, pending until the
 * activity says it arrived or the plugin says the wait expired, whichever
 * comes first; the other one then finds it closed. So an activity that
 * Android creates after the plugin gave up (and sent the album another
 * way) runs nothing, and an album is never sent twice.
 *
 * Tokens count up from 1 for the process's life; 0, the value of a
 * missing extra, is never given. No Android type is used, so the class is
 * tested on the JVM; its methods are synchronized, as the plugin's thread
 * and the main looper both reach it.
 */
final class StartWait {

    private static final StartWait SHARED = new StartWait();

    /** The pending tokens, each with what its arrival runs (null for nothing). */
    private final Map<Long, Runnable> pending = new HashMap<>();
    private long last;

    /** The instance MediaPlayerPlugin and MediaKeyActivity share. */
    static StartWait shared() {
        return SHARED;
    }

    /** A fresh token, pending; onArrived (null for nothing) runs at its arrival, on arrived's thread. */
    synchronized long begin(Runnable onArrived) {
        long token = ++last;
        pending.put(token, onArrived);
        return token;
    }

    /**
     * True once for a pending token, which it closes, after running what
     * begin was given; false for a token expired, already arrived, or
     * never given.
     */
    boolean arrived(long token) {
        Runnable run;
        synchronized (this) {
            if (!pending.containsKey(token)) return false;
            run = pending.remove(token);
        }
        if (run != null) run.run();
        return true;
    }

    /**
     * True for a still pending token, which it closes, so a later arrived
     * is false and runs nothing; false for a token arrived, expired, or
     * never given.
     */
    synchronized boolean expire(long token) {
        if (!pending.containsKey(token)) return false;
        pending.remove(token);
        return true;
    }
}
