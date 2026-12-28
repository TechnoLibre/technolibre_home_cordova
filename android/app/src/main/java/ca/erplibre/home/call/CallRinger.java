package ca.erplibre.home.call;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

/**
 * The one entry that rings an incoming call, for the page (CallPlugin,
 * reportIncoming) and for native code that rings with no page loaded. It
 * claims the line (CallRegistry), holds the call (CallSession), hands it
 * to the backend, and arms its ring of CallRingTimeout.RING_MS; a refusal
 * rolls back the line and the session it claimed. A line held by another
 * call, by this one included, is left as it is.
 *
 * The ring timeout and the launch answer are process-wide: a ring no page
 * follows ends as missed through the backend of the context given last,
 * whether a plugin ever loaded or not. The owner of a ring is the plugin
 * instance whose page reported it, null for native code: at expiry the
 * call is left only to that same instance while it listens.
 *
 * The platform work (channels, backend, main-looper post, the listening
 * page) goes through {@link Platform}, so that the JVM tests run it.
 */
final class CallRinger {

    /** What ringing needs from Android. */
    interface Platform {
        /** Creates the call notification channels. */
        void ensureChannels();

        /** The process's backend, null when there is none. */
        CallBackend backend();

        /** Runs r on the main looper after ms. */
        void postDelayed(Runnable r, long ms);

        /** The loaded plugin when a page listens to its events, else null. */
        Object listener();
    }

    /** The Answer that created the activity, for the page's boot (takeLaunchAnswer). */
    static final CallLaunchAnswer launchAnswer = new CallLaunchAnswer();
    /** The ring of the incoming call, or the wait of its answer, ended as missed when no page follows it. */
    static final CallRingTimeout ringTimeout = new CallRingTimeout();

    private static volatile Platform platform;

    private CallRinger() {}

    /** Android's platform over the application context of c; a null c changes nothing. */
    static void attach(Context c) {
        if (c != null) use(new AndroidPlatform(c.getApplicationContext()));
    }

    /** Sets the platform; null leaves nothing to ring with. */
    static void use(Platform p) {
        platform = p;
    }

    /**
     * Rings callId through the backend of app's process; see
     * {@link #ring}. app also serves every later expiry.
     */
    static boolean ringIncoming(Context app, String callId, String name, CallLabels labels, boolean silent,
            String odooUrl, String db, String sid, Object owner) {
        attach(app);
        return ring(callId, name, labels, silent, odooUrl, db, sid, owner);
    }

    /**
     * Claims the free line for callId and rings it, silent or not, owned by
     * owner; the session is kept only when odooUrl, db and sid are all
     * given. False, with nothing changed, when the line is taken or there
     * is no platform or backend; false, rolled back, when the backend
     * refuses the call.
     */
    static boolean ring(String callId, String name, CallLabels labels, boolean silent,
            String odooUrl, String db, String sid, Object owner) {
        Platform p = platform;
        CallBackend b = p == null ? null : p.backend();
        if (callId == null || b == null) return false;
        p.ensureChannels();
        if (!CallRegistry.get().begin(callId)) return false;
        CallSession.hold(callId, name, labels, true, silent, odooUrl, db, sid);
        boolean ok;
        try {
            ok = b.reportIncoming(callId, silent);
        } catch (RuntimeException e) {
            ok = false;
        }
        if (!ok) {
            CallSession.drop(callId);
            CallRegistry.get().end(callId);
            return false;
        }
        endUnfollowed(ringTimeout.ring(callId, owner), callId, CallRingTimeout.RING_MS);
        return true;
    }

    /** What the page's report of an invitation gets: ok, or ended when native code already ended it. */
    static final class Report {
        final boolean ok;
        final boolean ended;

        Report(boolean ok, boolean ended) {
            this.ok = ok;
            this.ended = ended;
        }
    }

    /**
     * The page reports an invitation (CallPlugin.reportIncoming), inviting
     * its inviting session or null when the page gave none. An invitation
     * ended in this process is refused as ended, with nothing changed. A
     * free line rings it, owned by owner; the call already holding the line
     * rings again from the start, owned by owner (the page reloaded while
     * it rings). The invitation is then the page's in the ledger while
     * ownerLoaded (owner is the loaded plugin); a report that reaches an
     * instance already destroyed leaves it to native code.
     */
    static Report report(String callId, String name, CallLabels labels, boolean silent,
            String odooUrl, String db, String sid, Long inviting, Object owner, boolean ownerLoaded) {
        CallInvitations.Key key = inviting == null ? null : CallInvitations.Key.of(callId, inviting);
        CallInvitations ledger = CallInvitations.get();
        if (ledger.endedKey(key)) return new Report(false, true);
        boolean ok = ring(callId, name, labels, silent, odooUrl, db, sid, owner);
        if (!ok) {
            Platform p = platform;
            boolean same = p != null && p.backend() != null && callId != null
                && callId.equals(CallRegistry.get().current());
            if (!same) return new Report(false, false);
            endUnfollowed(ringTimeout.ringAgain(callId, owner), callId, CallRingTimeout.RING_MS);
        }
        ledger.ringing(key, ownerLoaded ? CallInvitations.Owner.PAGE : CallInvitations.Owner.NATIVE);
        return new Report(true, false);
    }

    /**
     * Ends as cancelled the invitation native code rings by itself in
     * callId, the call held now, when native code read it at or below
     * atMostBusId: a page's load as of that bus id no longer holds it, so
     * the caller hung up while no page heard. False, with nothing changed,
     * for another call, an invitation a page reported or answered, or one
     * read later than atMostBusId, which the page's bus replay decides.
     */
    static boolean endNativeRing(String callId, long atMostBusId) {
        if (callId == null || !callId.equals(CallSession.currentId())) return false;
        CallInvitations ledger = CallInvitations.get();
        CallInvitations.Entry e = ledger.entry(ledger.keyOf(callId));
        if (e == null || e.state != CallInvitations.State.RINGING || e.owner != CallInvitations.Owner.NATIVE
                || e.busId > atMostBusId) return false;
        Platform p = platform;
        CallBackend b = p == null ? null : p.backend();
        if (b == null) return false;
        ringTimeout.stop(callId);
        b.end(callId, "cancelled");
        return true;
    }

    /**
     * After ms, ends callId as missed through the backend when its ring or
     * wait `token` (0: none armed) still runs, the call is still held, and
     * its owner is not the page listening then (CallRingTimeout.expire).
     */
    static void endUnfollowed(long token, String callId, long ms) {
        Platform p = platform;
        if (token == 0 || p == null) return;
        p.postDelayed(() -> {
            if (!ringTimeout.expire(token, CallSession.currentId(), p.listener())) return;
            CallBackend b = p.backend();
            if (b != null) b.end(callId, "missed");
        }, ms);
    }

    /** The platform of an application context: its channels, its backend, the main looper. */
    private static final class AndroidPlatform implements Platform {
        private final Context app;

        AndroidPlatform(Context app) {
            this.app = app;
        }

        @Override
        public void ensureChannels() {
            CallNotifier.ensureChannels(app);
        }

        @Override
        public CallBackend backend() {
            return CallBackend.shared(app);
        }

        @Override
        public void postDelayed(Runnable r, long ms) {
            new Handler(Looper.getMainLooper()).postDelayed(r, ms);
        }

        @Override
        public Object listener() {
            return CallPlugin.listener();
        }
    }
}
