package ca.erplibre.home.streamdeck.leds;

import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executor;

/**
 * Writes the touch point LEDs of every connected Neo from the app's last
 * config and the flashes it asked (NeoLedMix). Every update runs on
 * {@code executor}, one at a time, and writes to a Neo only the LEDs whose
 * colour changed since the last write that went through, so a steady
 * state costs no USB transfer. Writes to one Neo are at least
 * MIN_WRITE_INTERVAL_MS apart (at most 20 a second): a change that comes
 * sooner is written by an update scheduled for then. A write that fails
 * leaves that LED unknown and ends the round for that Neo, which is tried
 * again after a delay doubling from 2 * MIN_WRITE_INTERVAL_MS up to
 * MAX_RETRY_MS, so a Neo that refuses the writes costs one transfer every
 * few seconds rather than one per update. connected forgets what a
 * Neo showed: a replugged one starts dark under the same id. The only
 * scheduled update is the next one due (a flash's end, a throttled
 * change or retry); none is scheduled while nothing is due.
 */
public final class NeoLedDriver {

    /** The shortest time between two writes to one Neo. */
    public static final long MIN_WRITE_INTERVAL_MS = 50;
    /** The longest wait before trying a Neo whose writes fail again. */
    public static final long MAX_RETRY_MS = 5000;

    /** A connected Neo. */
    public interface Target {
        /** Stable while the Neo stays connected. */
        String id();
        /** Colours LED index; throws when the transfer fails. */
        void write(int index, int rgb) throws Exception;
    }

    /** The Neos connected now. */
    public interface Targets {
        List<Target> list();
    }

    /** Monotonic milliseconds. */
    public interface Clock {
        long now();
    }

    /** Runs task after delayMs, replacing the task scheduled before;
     *  a negative delay only cancels that task. */
    public interface Scheduler {
        void schedule(Runnable task, long delayMs);
    }

    private final Targets targets;
    private final Clock clock;
    private final Scheduler scheduler;
    private final Executor executor;

    // Read and written on the executor only.
    private NeoLedConfig config = NeoLedConfig.OFF;
    private final long[] flashUntil = new long[NeoLedMix.LEDS];
    /** Per Neo, the colour of each LED as last written, -1 unknown. */
    private final Map<String, int[]> written = new HashMap<>();
    /** Per Neo, when the next write may go. */
    private final Map<String, Long> nextWriteAt = new HashMap<>();
    /** Per Neo, the rounds in a row that ended on a failed write. */
    private final Map<String, Integer> failedRounds = new HashMap<>();

    public NeoLedDriver(Targets targets, Clock clock, Scheduler scheduler, Executor executor) {
        this.targets = targets;
        this.clock = clock;
        this.scheduler = scheduler;
        this.executor = executor;
    }

    /** Applies cfg to every Neo. */
    public void setConfig(NeoLedConfig cfg) {
        executor.execute(() -> {
            config = cfg;
            update();
        });
    }

    /** Flashes LED index for the config's flashMs; an index out of range changes nothing. */
    public void flash(int index) {
        executor.execute(() -> {
            if (index < 0 || index >= NeoLedMix.LEDS) return;
            flashUntil[index] = clock.now() + config.flashMs;
            update();
        });
    }

    /** Writes what changed, a Neo connected since included. */
    public void refresh() {
        executor.execute(this::update);
    }

    /** The Neo id was just opened: forgets what it showed, which a
     *  replugged Neo lost, then writes every colour to it. */
    public void connected(String id) {
        executor.execute(() -> {
            written.remove(id);
            nextWriteAt.remove(id);
            failedRounds.remove(id);
            update();
        });
    }

    private void update() {
        long now = clock.now();
        int[] want = NeoLedMix.colours(config, flashUntil, now);
        long nextIn = -1;
        Set<String> seen = new HashSet<>();
        for (Target t : targets.list()) {
            String id = t.id();
            seen.add(id);
            int[] last = written.get(id);
            if (last != null && last[0] == want[0] && last[1] == want[1]) continue;
            Long at = nextWriteAt.get(id);
            if (at != null && now < at) {
                nextIn = earliest(nextIn, at - now);
                continue;
            }
            int[] rec = last == null ? new int[] {-1, -1} : last.clone();
            boolean failed = false;
            for (int i = 0; i < NeoLedMix.LEDS && !failed; i++) {
                if (rec[i] == want[i]) continue;
                try {
                    t.write(i, want[i]);
                    rec[i] = want[i];
                } catch (Exception e) {
                    rec[i] = -1;
                    failed = true;
                }
            }
            written.put(id, rec);
            long wait = MIN_WRITE_INTERVAL_MS;
            if (failed) {
                int n = failedRounds.merge(id, 1, Integer::sum);
                wait = retryDelay(n);
                nextIn = earliest(nextIn, wait);
            } else {
                failedRounds.remove(id);
            }
            nextWriteAt.put(id, now + wait);
        }
        written.keySet().retainAll(seen);
        nextWriteAt.keySet().retainAll(seen);
        failedRounds.keySet().retainAll(seen);
        long flashEnd = NeoLedMix.nextFlashEnd(flashUntil, now);
        if (flashEnd >= 0) nextIn = earliest(nextIn, flashEnd - now);
        if (nextIn < 0) scheduler.schedule(null, -1);
        else scheduler.schedule(() -> executor.execute(this::update), nextIn);
    }

    /** The wait after the nth failed round in a row: 2^n *
     *  MIN_WRITE_INTERVAL_MS, at most MAX_RETRY_MS. */
    static long retryDelay(int n) {
        return Math.min(MAX_RETRY_MS, MIN_WRITE_INTERVAL_MS << Math.min(n, 16));
    }

    /** The sooner of two delays, -1 standing for none. */
    private static long earliest(long a, long b) {
        if (a < 0) return b;
        if (b < 0) return a;
        return Math.min(a, b);
    }
}
