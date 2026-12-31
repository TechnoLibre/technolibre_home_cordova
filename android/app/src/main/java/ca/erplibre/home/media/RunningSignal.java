package ca.erplibre.home.media;

import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Whether MediaPlaybackService runs, and who is told when it starts: the
 * service calls started() from onCreate and stopped() from onDestroy, on
 * the main looper, and started() runs each watcher there, once, in the
 * order they came. running() may be read from any thread. Free of
 * Android types.
 */
public final class RunningSignal {

    private volatile boolean running;
    private final List<Runnable> watchers = new CopyOnWriteArrayList<>();

    /** Whether the service is created and not yet destroyed. */
    public boolean running() {
        return running;
    }

    /** The service is created: running, then each watcher runs. */
    void started() {
        running = true;
        for (Runnable w : watchers) w.run();
    }

    /** The service is destroyed. */
    void stopped() {
        running = false;
    }

    /** Runs w at each later start, until unwatch; a watcher already there is not added twice. */
    public void watch(Runnable w) {
        if (!watchers.contains(w)) watchers.add(w);
    }

    public void unwatch(Runnable w) {
        watchers.remove(w);
    }
}
