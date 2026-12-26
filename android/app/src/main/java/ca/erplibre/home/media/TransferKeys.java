package ca.erplibre.home.media;

import java.util.HashMap;
import java.util.Map;

/**
 * The pairing keys JavaScript hands to the transfer service, one per server
 * ("url|username|database"), in this process's memory only: never in a
 * file, a preference, a log or a job. A killed process loses them; the
 * queue survives and the app hands them again at its next start. Key's
 * toString leaves the key out. No Android type.
 */
final class TransferKeys {

    static final class Key {
        final String server;
        final String url;
        final String db;
        final String key;
        final String deviceUuid;
        final long uid;
        final boolean allowHttp;
        final boolean allowMetered;

        Key(String server, String url, String db, String key, String deviceUuid, long uid, boolean allowHttp,
            boolean allowMetered) {
            this.server = server;
            this.url = url;
            this.db = db;
            this.key = key;
            this.deviceUuid = deviceUuid;
            this.uid = uid;
            this.allowHttp = allowHttp;
            this.allowMetered = allowMetered;
        }

        @Override
        public String toString() {
            return "Key{server=" + server + ", db=" + db + ", uid=" + uid + ", allowHttp=" + allowHttp
                + ", allowMetered=" + allowMetered + "}";
        }
    }

    private static final Map<String, Key> KEYS = new HashMap<>();

    private TransferKeys() {}

    static synchronized void put(Key k) {
        KEYS.put(k.server, k);
    }

    static synchronized Key get(String server) {
        return KEYS.get(server);
    }

    static synchronized void drop(String server) {
        KEYS.remove(server);
    }

    static synchronized void clear() {
        KEYS.clear();
    }
}
