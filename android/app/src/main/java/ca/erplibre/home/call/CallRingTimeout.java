package ca.erplibre.home.call;

/**
 * The ring timeout of an incoming call, for the invitation no page
 * follows: the page's own ring timer (callMachine RING_MS) dies with the
 * page, and an invitation left ringing would only end on Decline.
 *
 * One call at a time. Its ring lasts RING_MS. An answer that no page has
 * taken yet (a Telecom answer with the app closed, the Answer of the
 * notification before the boot takes it) turns the ring into a wait of
 * FOLLOW_MS for a page to take the call. Each ring or wait has its token,
 * so the timer of an earlier one does nothing to a later one; a state the
 * page sets, the call's end, or the boot taking the launch answer stops it.
 *
 * Each ring or wait has an owner, the plugin instance whose page reported
 * the call or received the answer (null: none loaded). At expiry the call
 * is left to the page only while that same instance listens; a page that
 * loaded later and never reported the call, or never got the answer, has
 * no timer of its own for it, so the call ends.
 */
final class CallRingTimeout {

    /** How long an invitation rings before it is missed, as the page's ring timer. */
    static final long RING_MS = 30_000L;
    /** How long an answer waits for a page to take its call, as the page's `waiting` timer. */
    static final long FOLLOW_MS = 60_000L;

    private String callId;
    private boolean answered;
    private Object owner;
    private long token;
    private long next;

    /** Starts the ring of callId, owned by owner, replacing any other; its token, for expire. */
    synchronized long ring(String callId, Object owner) {
        this.callId = callId;
        this.answered = false;
        this.owner = owner;
        token = ++next;
        return token;
    }

    /**
     * A page reports the ringing callId again (a page reloaded while it
     * rings): the ring starts over, owned by that page. 0, and nothing
     * changes, when callId does not ring.
     */
    synchronized long ringAgain(String callId, Object owner) {
        if (!holds(callId) || answered) return 0;
        return ring(callId, owner);
    }

    /**
     * An answer of callId, which no page has taken yet: the ring becomes a
     * wait of FOLLOW_MS for a page, owned by owner. 0, and nothing changes,
     * when callId neither rings nor waits.
     */
    synchronized long answer(String callId, Object owner) {
        if (!holds(callId)) return 0;
        answered = true;
        this.owner = owner;
        token = ++next;
        return token;
    }

    /** The answer of callId, kept while no plugin was loaded, reaches owner: the wait is that page's. */
    synchronized void handTo(String callId, Object owner) {
        if (answered && holds(callId)) this.owner = owner;
    }

    /** Stops the ring or wait of callId; one of another call goes on. */
    synchronized void stop(String callId) {
        if (holds(callId)) clear();
    }

    /**
     * At the end of the ring or wait `ringToken`: whether its call ends as
     * missed, which is when it still runs, is still the call held now
     * (current), and the page listening now (listener, null for none) is
     * not its owner. It stops either way; a token already stopped or
     * replaced is false.
     */
    synchronized boolean expire(long ringToken, String current, Object listener) {
        if (ringToken == 0 || ringToken != token) return false;
        String ringing = callId;
        Object page = owner;
        clear();
        return ringing != null && ringing.equals(current) && (listener == null || listener != page);
    }

    private boolean holds(String callId) {
        return callId != null && callId.equals(this.callId);
    }

    private void clear() {
        callId = null;
        answered = false;
        owner = null;
        token = 0;
    }
}
