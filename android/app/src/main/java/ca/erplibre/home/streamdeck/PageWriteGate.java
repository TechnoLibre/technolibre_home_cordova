package ca.erplibre.home.streamdeck;

import java.util.Collections;
import java.util.List;
import java.util.Map;

/**
 * The page's key and strip writes, against the plugin's ownership of the
 * deck. While the keys run natively (active, StreamDeckPlugin's
 * nativeMediaChanged), the plugin owns the keys of each deck it holds a
 * layout for (NativeKeyMap) and every Neo strip: a page write of theirs
 * (setKeyImage, setKeyImagesBatch, clearKey, setInfoBar) is dropped,
 * resolved as dropped and counted, so nothing the page sends late shows
 * on a deck kept lit with the phone locked, nor covers a native face. The
 * page writes queued before are dropped too, once the plugin takes the
 * keys (setActive, or put while active), so none is written after the
 * native page; a write the writer has taken already precedes every native
 * write, the writer being one thread. Once the plugin hands the deck back,
 * page writes are accepted again and the page paints the deck whole.
 * A page turn the page asks for is kept out the same way: while active
 * the deck keeps the page the plugin shows. An unplugged deck has its
 * layout and its touch points forgotten (forget), as the page forgets
 * it, so a deck plugged again is not the plugin's before the page hands
 * it a layout anew.
 * Every method holds the monitor: the check and the enqueue, the check
 * and the page turn, the takeover and its drop, are one step each,
 * whichever thread calls them (the plugin's for page writes, layouts and
 * page turns, the main looper for the takeover, the registry's caller for
 * forget). Lock order: this, then NativeKeyMap, then the WriterQueue.
 * Free of Android types.
 */
final class PageWriteGate {

    /** A write the page asked for, as it sits in a writer queue: it
     *  coalesces with the native write of its slot like the job it
     *  wraps, and a takeover finds it to drop it. */
    static final class PageJob extends WriteJob {
        final WriteJob job;
        /** True for a strip write, false for a key write. */
        final boolean strip;

        PageJob(WriteJob job, boolean strip) {
            this.job = job;
            this.strip = strip;
        }

        @Override public String slotKey() { return job.slotKey(); }
        @Override public void resolveDropped() { job.resolveDropped(); }
        @Override public void runTransport() throws DeckSession.DeckIoException { job.runTransport(); }
    }

    private final NativeKeyMap keys;
    private boolean active;
    private long dropped;

    PageWriteGate(NativeKeyMap keys) {
        this.keys = keys;
    }

    /** Whether the keys run natively now. */
    synchronized boolean active() {
        return active;
    }

    /** Whether the plugin owns the keys of deckId: active, and the deck has a layout. */
    synchronized boolean ownsKeys(String deckId) {
        return active && keys.pageCount(deckId) > 0;
    }

    /** The page writes dropped so far, offered late or queued before a takeover. */
    synchronized long dropped() {
        return dropped;
    }

    /** Queues the page's write of a key of deckId on q, unless the plugin
     *  owns its keys: then it is resolved as dropped and counted. Returns
     *  whether it was queued. */
    synchronized boolean offerKey(String deckId, WriterQueue q, WriteJob job) {
        return offer(ownsKeys(deckId), q, job, false);
    }

    /** offerKey for each of jobs, in one step; returns how many were queued. */
    synchronized int offerKeys(String deckId, WriterQueue q, List<? extends WriteJob> jobs) {
        boolean owned = ownsKeys(deckId);
        int queued = 0;
        for (WriteJob j : jobs) if (offer(owned, q, j, false)) queued++;
        return queued;
    }

    /** Queues the page's write of a Neo strip on q, unless the plugin owns
     *  the strips (active): then it is resolved as dropped and counted.
     *  Returns whether it was queued. */
    synchronized boolean offerStrip(WriterQueue q, WriteJob job) {
        return offer(active, q, job, true);
    }

    private boolean offer(boolean owned, WriterQueue q, WriteJob job, boolean strip) {
        if (owned) {
            job.resolveDropped();
            dropped++;
            return false;
        }
        q.offerCoalesce(new PageJob(job, strip));
        return true;
    }

    /**
     * Replaces the layout of deckId (NativeKeyMap.put, the page shown kept
     * while active) and returns the page it shows. A deck the plugin owns
     * from now on has the page key writes queued on q dropped.
     */
    synchronized int put(String deckId, WriterQueue q, NativeKeyMap.Layout layout, int page) {
        int shown = keys.put(deckId, layout, page, active);
        if (ownsKeys(deckId)) dropPageWrites(q, true);
        return shown;
    }

    /**
     * Shows page on deckId (NativeKeyMap.setPage) unless the keys run
     * natively, when the deck keeps the page the plugin shows; returns
     * the page shown, -1 for a deck without a layout.
     */
    synchronized int setPage(String deckId, int page) {
        return active ? keys.pageOf(deckId) : keys.setPage(deckId, page);
    }

    /** Forgets the layout and the touch points of deckId, unplugged: its
     *  keys and its taps are the page's again. */
    synchronized void forget(String deckId) {
        keys.put(deckId, new NativeKeyMap.Layout(Collections.emptyList(), null), 0, false);
        keys.putTouch(deckId, false);
    }

    /**
     * Applies whether the keys run natively now; returns whether that
     * changed. Taking them, the page writes queued on the open decks'
     * queues (deckId → queue) that the plugin now owns are dropped: the
     * key writes of a deck with a layout, every strip write.
     */
    synchronized boolean setActive(boolean now, Map<String, WriterQueue> open) {
        if (now == active) return false;
        active = now;
        if (now) {
            for (Map.Entry<String, WriterQueue> e : open.entrySet()) {
                dropPageWrites(e.getValue(), keys.pageCount(e.getKey()) > 0);
            }
        }
        return true;
    }

    /** Drops the page writes queued on q: the strip writes, and the key
     *  writes too when withKeys; each is counted. */
    private void dropPageWrites(WriterQueue q, boolean withKeys) {
        dropped += q.dropPending(j -> j instanceof PageJob && (((PageJob) j).strip || withKeys));
    }
}
