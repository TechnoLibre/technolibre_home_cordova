package ca.erplibre.home;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;

import okhttp3.WebSocket;

/** The close and the listing of every socket of ChatSocketPlugin, free of Capacitor for JUnit. */
final class ChatSockets {

    private ChatSockets() {}

    /** One socket as status() reports it: its id, whether OkHttp reported it open, its unsent bytes. */
    static final class Entry {
        final String id;
        final boolean open;
        final long queueSize;

        Entry(String id, boolean open, long queueSize) {
            this.id = id;
            this.open = open;
            this.queueSize = queueSize;
        }
    }

    /**
     * Takes every socket out of sockets under lock, then cancels each
     * outside it: a callback of one of them, which checks the map under the
     * same lock, finds its id gone and emits nothing. cancel() releases the
     * connection at once, without the close handshake, so no socket outlives
     * its plugin pinging with the session cookie. open, the sockets OkHttp
     * reported open, is emptied with the map. Returns how many there were.
     */
    static int cancelAll(Map<String, WebSocket> sockets, Set<WebSocket> open, Object lock) {
        List<WebSocket> held;
        synchronized (lock) {
            held = new ArrayList<>(sockets.values());
            sockets.clear();
            open.clear();
        }
        for (WebSocket ws : held) ws.cancel();
        return held.size();
    }

    /**
     * The registered sockets, sorted by id, read under lock: each with
     * whether it is in open (identity of the socket, so a replaced one does
     * not count) and its queueSize. A socket in open but no longer
     * registered is left out.
     */
    static List<Entry> snapshot(Map<String, WebSocket> sockets, Set<WebSocket> open, Object lock) {
        List<Entry> out = new ArrayList<>();
        synchronized (lock) {
            for (Map.Entry<String, WebSocket> e : sockets.entrySet()) {
                WebSocket ws = e.getValue();
                out.add(new Entry(e.getKey(), open.contains(ws), ws.queueSize()));
            }
        }
        Collections.sort(out, new Comparator<Entry>() {
            @Override
            public int compare(Entry a, Entry b) {
                return a.id.compareTo(b.id);
            }
        });
        return out;
    }
}
