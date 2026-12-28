package ca.erplibre.home;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

import okhttp3.Request;
import okhttp3.WebSocket;
import okio.ByteString;

import org.junit.Test;

public class ChatSocketsTest {

    /** A socket that records whether it was cancelled, and whether its id was still mapped then; its queue is set by the test. */
    static final class FakeSocket implements WebSocket {
        final String id;
        final Map<String, WebSocket> sockets;
        boolean cancelled;
        boolean mappedWhenCancelled;
        long queue;

        FakeSocket(String id, Map<String, WebSocket> sockets) {
            this.id = id;
            this.sockets = sockets;
        }

        @Override public Request request() { return new Request.Builder().url("https://example.invalid/").build(); }
        @Override public long queueSize() { return queue; }
        @Override public boolean send(String text) { return true; }
        @Override public boolean send(ByteString bytes) { return true; }
        @Override public boolean close(int code, String reason) { return true; }

        @Override
        public void cancel() {
            cancelled = true;
            mappedWhenCancelled = sockets.get(id) == this;
        }
    }

    @Test
    public void everyOpenSocketIsCancelledAndForgotten() {
        Map<String, WebSocket> sockets = new ConcurrentHashMap<>();
        List<FakeSocket> made = new ArrayList<>();
        for (String id : new String[] {"cfg1", "cfg2", "cfg3"}) {
            FakeSocket s = new FakeSocket(id, sockets);
            made.add(s);
            sockets.put(id, s);
        }
        assertEquals(3, ChatSockets.cancelAll(sockets, openSet(), new Object()));
        assertTrue(sockets.isEmpty());
        for (FakeSocket s : made) {
            assertTrue(s.id, s.cancelled);
            // unmapped first: its callbacks, checking the map, emit nothing more
            assertTrue(s.id, !s.mappedWhenCancelled);
        }
    }

    /** The plugin's set of sockets OkHttp reported open, compared by identity. */
    private static Set<WebSocket> openSet() {
        return Collections.newSetFromMap(new ConcurrentHashMap<WebSocket, Boolean>());
    }

    @Test
    public void snapshotListsEachSocketSortedWithItsStateAndQueue() {
        Map<String, WebSocket> sockets = new ConcurrentHashMap<>();
        Set<WebSocket> open = openSet();
        FakeSocket b = new FakeSocket("cfgB", sockets);
        b.queue = 42;
        FakeSocket a = new FakeSocket("cfgA", sockets);
        sockets.put("cfgB", b);
        sockets.put("cfgA", a);
        open.add(a);
        // A socket no longer registered is not listed, open or not
        open.add(new FakeSocket("gone", sockets));

        List<ChatSockets.Entry> snap = ChatSockets.snapshot(sockets, open, new Object());

        assertEquals(2, snap.size());
        assertEquals("cfgA", snap.get(0).id);
        assertTrue(snap.get(0).open);
        assertEquals(0, snap.get(0).queueSize);
        assertEquals("cfgB", snap.get(1).id);
        assertFalse(snap.get(1).open);
        assertEquals(42, snap.get(1).queueSize);
    }

    @Test
    public void cancelAllForgetsWhichSocketsWereOpen() {
        Map<String, WebSocket> sockets = new ConcurrentHashMap<>();
        Set<WebSocket> open = openSet();
        FakeSocket s = new FakeSocket("cfg1", sockets);
        sockets.put("cfg1", s);
        open.add(s);
        assertEquals(1, ChatSockets.cancelAll(sockets, open, new Object()));
        assertTrue(open.isEmpty());
    }

    @Test
    public void noSocketCancelsNothing() {
        assertEquals(0, ChatSockets.cancelAll(new ConcurrentHashMap<String, WebSocket>(), openSet(), new Object()));
    }

    @Test
    public void theSharedClientKeepsAQuietSocketAndFollowsNoRedirect() {
        okhttp3.OkHttpClient c = ChatSockets.client();
        assertEquals(c, ChatSockets.client());
        assertEquals(30_000, c.pingIntervalMillis());
        assertEquals(30_000, c.connectTimeoutMillis());
        assertEquals(0, c.readTimeoutMillis());
        // A redirect to another host would carry the session Cookie set by hand
        assertFalse(c.followRedirects());
        assertFalse(c.followSslRedirects());
    }
}
