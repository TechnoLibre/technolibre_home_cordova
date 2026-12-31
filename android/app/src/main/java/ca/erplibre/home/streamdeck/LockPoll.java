package ca.erplibre.home.streamdeck;

/**
 * Reads the phone's lock every {@link #PERIOD_MS} while the app watches
 * it ({@link #watch}) and the screen is on ({@link #screen}): no
 * broadcast tells a lock with the screen on (lockdown, a trusted device
 * gone, a remote lock), ACTION_USER_PRESENT tells only the unlock. The
 * first reading of each poll goes to the listener, then each locked
 * reading and each unlocked one that differs from the one before: the
 * listener's side may hold another word than this poll's last reading
 * (an unlock sent by the broadcast, a lock come back within one period),
 * and a locked reading sent again corrects it. {@link #resync} makes the
 * next reading go out whatever it is. The screen off stops the poll, the
 * app counting the screen off as locked. A timer of a poll stopped since
 * reads nothing. Free of Android types; the state is held under the
 * instance monitor, and the listener runs outside it, on the
 * scheduler's thread.
 */
final class LockPoll {

    /** Time between two readings, which bounds how long a lock with the
     *  screen on goes unseen. */
    static final long PERIOD_MS = 1000L;

    /** A started timer. */
    interface Timer { void cancel(); }

    /** Starts {@code task} after {@code delayMs}. */
    interface Scheduler { Timer schedule(Runnable task, long delayMs); }

    /** Whether the phone is locked now. */
    interface Reader { boolean locked(); }

    /** A reading to send. */
    interface Listener { void changed(boolean locked); }

    private final Reader reader;
    private final Scheduler scheduler;
    private final Listener listener;
    private boolean watched;
    private boolean screenOn;
    /** The pending timer, null while the poll is stopped. */
    private Timer timer;
    /** Grows at each start and stop: a timer of an older poll is a no-op. */
    private long gen;
    /** The last reading sent by this poll, null before its first and
     *  after a resync. */
    private Boolean last;

    LockPoll(Reader reader, Scheduler scheduler, Listener listener) {
        this.reader = reader;
        this.scheduler = scheduler;
        this.listener = listener;
    }

    /** The app starts or stops watching the lock. */
    synchronized void watch(boolean on) {
        watched = on;
        update();
    }

    /** The screen went on or off. */
    synchronized void screen(boolean on) {
        screenOn = on;
        update();
    }

    /** The listener was told the lock from elsewhere: the next reading
     *  is sent, even one equal to the last. */
    synchronized void resync() {
        last = null;
    }

    /** Starts the poll when it should run and does not, stops it in the
     *  other case. */
    private void update() {
        boolean run = watched && screenOn;
        if (run == (timer != null)) return;
        gen++;
        if (!run) {
            timer.cancel();
            timer = null;
            return;
        }
        last = null;
        schedule(0L);
    }

    private void schedule(long delayMs) {
        final long g = gen;
        timer = scheduler.schedule(() -> tick(g), delayMs);
    }

    private void tick(long g) {
        boolean locked;
        synchronized (this) {
            if (g != gen || timer == null) return;
            locked = reader.locked();
            boolean send = locked || last == null || last != locked;
            last = locked;
            schedule(PERIOD_MS);
            if (!send) return;
        }
        listener.changed(locked);
    }
}
