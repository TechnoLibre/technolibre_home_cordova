package ca.erplibre.home.call;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The process's ledger of incoming invitations, by key (account, channel,
 * inviting session): ringing, with its owner (native code or the page),
 * answered, or ended with its cause. An invitation rings once per key
 * across reconnects, replays and handoffs between the page and native
 * code; an ended key stays ended, so that an invitation the server still
 * shows (its cancel lost) does not ring again in this process.
 *
 * Bounded at {@link #MAX} entries, the least recently used dropped first.
 * Each call id also names the key it rings now ({@link #keyOf}): the end of
 * a call knows only its call id. Kept in memory only, thread-safe.
 */
public final class CallInvitations {

    /** Who rings an invitation: native code with no page, or the page that reported it. */
    public enum Owner { NATIVE, PAGE }

    public enum State { RINGING, ANSWERED, ENDED }

    /** How many invitations the ledger keeps. */
    static final int MAX = 64;

    /** An invitation: the account and channel of its call, and its inviting session. */
    public static final class Key {
        public final String configId;
        public final long channelId;
        public final long sessionId;

        private Key(String configId, long channelId, long sessionId) {
            this.configId = configId;
            this.channelId = channelId;
            this.sessionId = sessionId;
        }

        /** The key of callId's invitation by sessionId; null when callId names no account and channel. */
        public static Key of(String callId, long sessionId) {
            String configId = CallSession.configOf(callId);
            long channelId = CallSession.channelOf(callId);
            return configId == null || channelId < 0 ? null : new Key(configId, channelId, sessionId);
        }

        /** The call id of the invitation's call. */
        public String callId() {
            return configId + "/" + channelId;
        }

        @Override
        public boolean equals(Object o) {
            if (!(o instanceof Key)) return false;
            Key k = (Key) o;
            return channelId == k.channelId && sessionId == k.sessionId && configId.equals(k.configId);
        }

        @Override
        public int hashCode() {
            return (configId.hashCode() * 31 + Long.hashCode(channelId)) * 31 + Long.hashCode(sessionId);
        }

        /** The channel and the session only: the account holds its server, login and database. */
        @Override
        public String toString() {
            return "Key{" + channelId + "/" + sessionId + "}";
        }
    }

    /**
     * What the ledger knows of one invitation; cause is set once ended.
     * busId is the bus id native code read the invitation at (its
     * notification, or the cold state's counter), -1 when only a page
     * reported it.
     */
    public static final class Entry {
        public final State state;
        public final Owner owner;
        public final String cause;
        public final long busId;

        Entry(State state, Owner owner, String cause, long busId) {
            this.state = state;
            this.owner = owner;
            this.cause = cause;
            this.busId = busId;
        }
    }

    private static final CallInvitations INSTANCE = new CallInvitations();

    private final LinkedHashMap<Key, Entry> entries = new LinkedHashMap<>(16, 0.75f, true);
    private final Map<String, Key> byCall = new HashMap<>();

    CallInvitations() {}

    /** The process-wide ledger. */
    public static CallInvitations get() {
        return INSTANCE;
    }

    /**
     * key rings, owned by owner, and is its call's invitation from now. A
     * key already ringing only takes the new owner; one answered or ended
     * stays as it is, false. The invitation it replaces on the same call,
     * still ringing, ends as cancelled: a member has one inviting session
     * on the server, so a newer one means the older is over, and a later
     * clear or end of the older must find nothing of the call to stop.
     */
    public synchronized boolean ringing(Key key, Owner owner) {
        Entry e = key == null ? null : entries.get(key);
        return ringing(key, owner, e == null ? -1 : e.busId);
    }

    /** As {@link #ringing(Key, Owner)}, read by native code at busId. */
    public synchronized boolean ringing(Key key, Owner owner, long busId) {
        if (key == null) return false;
        Entry e = entries.get(key);
        if (e != null && e.state != State.RINGING) return false;
        put(key, new Entry(State.RINGING, owner, null, busId));
        supersede(key);
        return true;
    }

    /** key is its call's invitation from now; the one the call had before, still ringing, ends as cancelled. */
    private void supersede(Key key) {
        Key was = byCall.put(key.callId(), key);
        Entry old = was == null || was.equals(key) ? null : entries.get(was);
        if (old != null && old.state == State.RINGING) {
            put(was, new Entry(State.ENDED, old.owner, "cancelled", old.busId));
        }
    }

    /** The invitation callId rings now was answered; nothing without one. */
    public synchronized void answered(String callId) {
        Key key = callId == null ? null : byCall.get(callId);
        Entry e = key == null ? null : entries.get(key);
        if (e == null || e.state == State.ENDED) return;
        put(key, new Entry(State.ANSWERED, e.owner, null, e.busId));
    }

    /**
     * The call callId ended with cause: its invitation, if any, is ended
     * from now and no longer its call's. The entry it had before, null
     * when the call had no invitation.
     */
    public synchronized Entry ended(String callId, String cause) {
        Key key = callId == null ? null : byCall.remove(callId);
        Entry e = key == null ? null : entries.get(key);
        if (e == null) return null;
        put(key, new Entry(State.ENDED, e.owner, cause, e.busId));
        return e;
    }

    /**
     * key ended with cause before it rang (a busy line, a ring the platform
     * refused), native code's: it does not ring in this process from now.
     * Not its call's invitation, since the line, if held, is another
     * call's. A key already known stays as it is, false.
     */
    public synchronized boolean refused(Key key, String cause) {
        if (key == null || entries.containsKey(key)) return false;
        put(key, new Entry(State.ENDED, Owner.NATIVE, cause, -1));
        return true;
    }

    /**
     * The page that rang the invitations of these accounts is gone: each
     * of them still ringing is native code's from now, so that native code
     * stops it when the caller hangs up. Answered and ended ones stay as
     * they are.
     */
    public synchronized void handToNative(Collection<String> configIds) {
        for (Map.Entry<Key, Entry> e : new ArrayList<>(entries.entrySet())) {
            Entry v = e.getValue();
            if (v.state == State.RINGING && v.owner == Owner.PAGE && configIds.contains(e.getKey().configId)) {
                entries.put(e.getKey(), new Entry(State.RINGING, Owner.NATIVE, null, v.busId));
            }
        }
    }

    /** The invitations of configId that ring for native code. */
    public synchronized List<Key> ringingNative(String configId) {
        List<Key> out = new ArrayList<>();
        for (Map.Entry<Key, Entry> e : new ArrayList<>(entries.entrySet())) {
            Entry v = e.getValue();
            if (v.state == State.RINGING && v.owner == Owner.NATIVE && e.getKey().configId.equals(configId)) {
                out.add(e.getKey());
            }
        }
        return out;
    }

    /** Whether key ended in this process. */
    public synchronized boolean endedKey(Key key) {
        Entry e = key == null ? null : entries.get(key);
        return e != null && e.state == State.ENDED;
    }

    /** Whether the ledger holds key, in any state. */
    public synchronized boolean known(Key key) {
        return key != null && entries.containsKey(key);
    }

    /** What the ledger holds of key, or null. */
    public synchronized Entry entry(Key key) {
        return key == null ? null : entries.get(key);
    }

    /** The invitation callId rings now, or null. */
    public synchronized Key keyOf(String callId) {
        return callId == null ? null : byCall.get(callId);
    }

    synchronized int size() {
        return entries.size();
    }

    /** Stores e under key, then drops the least recently used entries past MAX and their call ids. */
    private void put(Key key, Entry e) {
        entries.put(key, e);
        Iterator<Map.Entry<Key, Entry>> it = entries.entrySet().iterator();
        while (entries.size() > MAX && it.hasNext()) {
            Key old = it.next().getKey();
            it.remove();
            if (old.equals(byCall.get(old.callId()))) byCall.remove(old.callId());
        }
    }
}
