package ca.erplibre.home.audio;

import java.util.ArrayDeque;

/**
 * The playback analysis as its readers see it: frames queued until the
 * audio they describe is heard (LevelFrame.dueAt), the newest due one
 * being the current one for STALE_MS, so a pause leaves no frame after
 * that. A frame published after STALE_MS without one, or the first one
 * after a clear, tells the listener, which wakes a reader idle since the
 * music stopped or the queue was flushed. wanted says whether
 * a reader wants frames: the analysis runs only then. Thread-safe: the
 * audio thread publishes, readers read.
 */
public final class PlaybackLevels {

    /** How long the current frame stays current without a newer one. */
    public static final long STALE_MS = 500;
    /** Frames queued at most: the newest are kept. */
    static final int MAX_QUEUED = 64;

    /** The one the media player feeds and the deck reads. */
    public static final PlaybackLevels SHARED = new PlaybackLevels();

    private final ArrayDeque<LevelFrame> queue = new ArrayDeque<>();
    private LevelFrame current;
    private long lastPublishAt = Long.MIN_VALUE;
    private volatile boolean wanted;
    private volatile Runnable listener;

    /** Whether a reader wants frames. */
    public boolean wanted() { return wanted; }

    /** A reader wants frames, or no longer. */
    public void want(boolean on) { wanted = on; }

    /** Runs on the publishing thread when a frame follows a quiet spell; null for none. */
    public void setListener(Runnable r) { listener = r; }

    /** Queues f, published at nowMs. */
    public void publish(LevelFrame f, long nowMs) {
        boolean quiet;
        synchronized (this) {
            quiet = lastPublishAt == Long.MIN_VALUE || nowMs - lastPublishAt > STALE_MS;
            lastPublishAt = nowMs;
            queue.addLast(f);
            while (queue.size() > MAX_QUEUED) queue.removeFirst();
        }
        Runnable r = listener;
        if (quiet && r != null) r.run();
    }

    /** The newest frame due by nowMs, null when none or when it is older than STALE_MS. */
    public synchronized LevelFrame latest(long nowMs) {
        while (!queue.isEmpty() && queue.peekFirst().dueAt <= nowMs) current = queue.removeFirst();
        if (current == null || nowMs - current.dueAt > STALE_MS) return null;
        return current;
    }

    /** When the next queued frame is due, -1 when none is queued. */
    public synchronized long nextDue() {
        LevelFrame f = queue.peekFirst();
        return f == null ? -1 : f.dueAt;
    }

    /** Drops every frame: the audio queued is not heard (a seek, a new
     *  track). The next frame counts as following a quiet spell, so it
     *  wakes a reader that found no frame since. */
    public synchronized void clear() {
        queue.clear();
        current = null;
        lastPublishAt = Long.MIN_VALUE;
    }
}
