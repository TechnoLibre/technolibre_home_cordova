package ca.erplibre.home.streamdeck;

import static org.junit.Assert.*;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;

/**
 * LockPoll reads the lock every PERIOD_MS while it is watched and the
 * screen is on, and sends the first reading, each change and each locked
 * reading, and the next reading after a resync; and a
 * source check on StreamDeckPlugin, which needs a Capacitor bridge to
 * run: watchLock drives the watch, the screen broadcasts and load drive
 * the screen, each change reaches JS as lockChanged, and handleOnDestroy
 * stops the poll.
 */
public class LockPollTest {

    /** A scheduler whose timers run when the test says. */
    private static final class FakeScheduler implements LockPoll.Scheduler {
        final List<Runnable> pending = new ArrayList<>();
        final List<Long> delays = new ArrayList<>();

        @Override
        public LockPoll.Timer schedule(Runnable task, long delayMs) {
            pending.add(task);
            delays.add(delayMs);
            return () -> pending.remove(task);
        }

        /** Runs the timers pending now, not the ones they start. */
        void runPending() {
            for (Runnable r : new ArrayList<>(pending)) {
                pending.remove(r);
                r.run();
            }
        }
    }

    private final FakeScheduler scheduler = new FakeScheduler();
    private boolean locked = false;
    private int reads = 0;
    private final List<Boolean> sent = new ArrayList<>();
    private final LockPoll poll = new LockPoll(
        () -> { reads++; return locked; }, scheduler, sent::add);

    @Test
    public void nothing_is_read_until_watched_with_the_screen_on() {
        poll.watch(true);
        scheduler.runPending();
        poll.watch(false);
        poll.screen(true);
        scheduler.runPending();
        assertEquals(0, reads);
        assertTrue(sent.isEmpty());
    }

    @Test
    public void the_first_reading_is_sent_then_the_changes() {
        poll.screen(true);
        poll.watch(true);
        scheduler.runPending();
        assertEquals(List.of(false), sent);
        scheduler.runPending();
        assertEquals(List.of(false), sent);
        // Locked with the screen on: no broadcast says it, the poll does.
        locked = true;
        scheduler.runPending();
        assertEquals(List.of(false, true), sent);
        assertEquals(Long.valueOf(LockPoll.PERIOD_MS), scheduler.delays.get(scheduler.delays.size() - 1));
    }

    @Test
    public void every_locked_reading_is_sent() {
        poll.screen(true);
        poll.watch(true);
        locked = true;
        scheduler.runPending();
        scheduler.runPending();
        scheduler.runPending();
        // An unlock sent from elsewhere, locked again within one period:
        // the next reading still tells it.
        assertEquals(List.of(true, true, true), sent);
        locked = false;
        scheduler.runPending();
        scheduler.runPending();
        assertEquals(List.of(true, true, true, false), sent);
    }

    @Test
    public void a_resync_sends_the_next_reading_even_unchanged() {
        poll.screen(true);
        poll.watch(true);
        scheduler.runPending();
        poll.resync();
        scheduler.runPending();
        scheduler.runPending();
        assertEquals(List.of(false, false), sent);
    }

    @Test
    public void a_resync_of_a_stopped_poll_starts_nothing() {
        poll.resync();
        assertTrue(scheduler.pending.isEmpty());
        assertEquals(0, reads);
    }

    @Test
    public void the_screen_off_stops_the_poll_and_the_screen_on_starts_it_anew() {
        poll.screen(true);
        poll.watch(true);
        scheduler.runPending();
        poll.screen(false);
        assertTrue(scheduler.pending.isEmpty());
        int before = reads;
        scheduler.runPending();
        assertEquals(before, reads);
        poll.screen(true);
        scheduler.runPending();
        // A new poll sends its first reading again.
        assertEquals(List.of(false, false), sent);
    }

    @Test
    public void the_watch_off_stops_the_poll() {
        poll.screen(true);
        poll.watch(true);
        scheduler.runPending();
        poll.watch(false);
        assertTrue(scheduler.pending.isEmpty());
        locked = true;
        scheduler.runPending();
        assertEquals(List.of(false), sent);
    }

    @Test
    public void a_tick_started_before_a_stop_reads_nothing() {
        poll.screen(true);
        poll.watch(true);
        Runnable first = scheduler.pending.get(0);
        poll.watch(false);
        first.run();
        assertEquals(0, reads);
        assertTrue(sent.isEmpty());
    }

    @Test
    public void the_plugin_drives_the_poll_and_sends_each_change_as_lock_changed() throws IOException {
        String src = new String(Files.readAllBytes(
            Paths.get("src/main/java/ca/erplibre/home/streamdeck/StreamDeckPlugin.java")), StandardCharsets.UTF_8);
        assertTrue(src.contains("public void watchLock(PluginCall call)"));
        assertTrue(src.contains("lockPoll.watch("));
        assertTrue(src.contains("lockPoll.screen(on)"));
        assertTrue(src.contains("screenOn = screenOnNow();"));
        assertTrue(src.contains("lockPoll.screen(screenOn)"));
        assertTrue(src.contains("lockPoll.watch(false)"));
        assertTrue(src.contains("emitter.emit(\"lockChanged\", ev)"));
    }
}
