package ca.erplibre.home.media;

import java.io.IOException;
import java.net.Inet4Address;

/**
 * The drop page of a -PnoMediaDrop build: AVAILABLE is false and open
 * opens nothing. It names no network class, so the APK holds no server;
 * the src/mediadrop class of the same name is the real one. It keeps the
 * members main code uses: AVAILABLE, Config and open.
 */
final class DropServers {

    static final boolean AVAILABLE = false;

    private DropServers() {}

    /** What an opening needs: the Wi-Fi IPv4 address, the page's language, the time. */
    static final class Config {
        final Inet4Address address;
        final String lang;
        final long nowMs;

        Config(Inet4Address address, String lang, long nowMs) {
            this.address = address;
            this.lang = lang;
            this.nowMs = nowMs;
        }
    }

    static DropHost open(Config c, DropSink s, DropEvents e) throws IOException {
        return null;
    }
}
