package ca.erplibre.home.streamdeck;

import android.os.SystemClock;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

import ca.erplibre.home.audio.LevelFrame;
import ca.erplibre.home.audio.PlaybackLevels;
import ca.erplibre.home.streamdeck.leds.NeoLedDriver;

/**
 * The Neo LED driver on its own daemon thread ("neo-leds"), its targets
 * the open sessions with touch points, its music the player's
 * PlaybackLevels.SHARED, whose first frame after a quiet spell refreshes
 * it: a LED write is a blocking control transfer, kept off the plugin and
 * main threads. Once stopped, every call is dropped, no LED is written
 * any more and the analysis is no longer wanted.
 */
final class NeoLedThread {

    /** How long stop waits for an update under way to end. */
    static final long STOP_WAIT_MS = 200;

    private final ScheduledExecutorService thread = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "neo-leds");
        t.setDaemon(true);
        return t;
    });
    /** The update scheduled on thread; touched on thread only. */
    private ScheduledFuture<?> scheduled;
    final NeoLedDriver driver;
    /** Set by stop; a write after it is refused. */
    private volatile boolean stopped;

    NeoLedThread(SessionRegistry<DeckSession> registry) {
        driver = new NeoLedDriver(
            () -> targets(registry),
            SystemClock::elapsedRealtime,
            (task, delayMs) -> {
                if (scheduled != null) scheduled.cancel(false);
                scheduled = null;
                if (delayMs < 0) return;
                try {
                    scheduled = thread.schedule(task, delayMs, TimeUnit.MILLISECONDS);
                } catch (RejectedExecutionException e) {
                    // stopped: the plugin is going away
                }
            },
            task -> {
                try {
                    thread.execute(task);
                } catch (RejectedExecutionException e) {
                    // stopped: the plugin is going away
                }
            },
            new NeoLedDriver.Levels() {
                @Override public LevelFrame latest(long nowMs) { return PlaybackLevels.SHARED.latest(nowMs); }
                @Override public long nextDue() { return PlaybackLevels.SHARED.nextDue(); }
                @Override public void want(boolean on) { PlaybackLevels.SHARED.want(on); }
                @Override public void offset(long ms) { PlaybackLevels.SHARED.setOffsetMs(ms); }
            });
        PlaybackLevels.SHARED.setListener(driver::refresh);
    }

    /** Drops every call from now on, and waits up to STOP_WAIT_MS for an
     *  update under way: an interrupt does not end a control transfer, and
     *  a write landing after the caller's own black would leave a LED lit. */
    void stop() {
        stopped = true;
        PlaybackLevels.SHARED.setListener(null);
        PlaybackLevels.SHARED.want(false);
        thread.shutdownNow();
        try {
            thread.awaitTermination(STOP_WAIT_MS, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /** The open sessions of decks with touch points, by serial; their
     *  writes fail once stopped. */
    private List<NeoLedDriver.Target> targets(SessionRegistry<DeckSession> registry) {
        List<NeoLedDriver.Target> out = new ArrayList<>();
        for (DeckSession s : registry.sessions()) {
            if (!s.isOpen() || s.spec().touchPoints <= 0) continue;
            out.add(new NeoLedDriver.Target() {
                @Override public String id() { return s.serial(); }
                @Override public void write(int index, int rgb) throws Exception {
                    if (stopped) throw new IllegalStateException("neo_leds_stopped");
                    s.setTouchPointColor(index, rgb);
                }
            });
        }
        return out;
    }
}
