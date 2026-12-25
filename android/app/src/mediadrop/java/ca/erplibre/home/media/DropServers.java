package ca.erplibre.home.media;

import java.io.IOException;
import java.net.BindException;
import java.net.Inet4Address;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;

import javax.net.ssl.SSLServerSocket;

/**
 * Opens the drop page in a build that carries it. A -PnoMediaDrop build
 * compiles the src/nomediadrop class of the same name instead, which opens
 * nothing, so its APK holds no server code.
 *
 * open makes a new certificate for the Wi-Fi address and listens on it
 * only, on PORT or, when PORT is taken, on a port the system picks, then
 * starts the DropServer that answers the page: a new code, a session
 * opened by the first login, HEAD_DEADLINE_MS for each request head.
 */
final class DropServers {

    static final boolean AVAILABLE = true;

    /** The port the page asks for first. */
    static final int PORT = 8743;
    /** Pending connections the system queues before accept. */
    static final int BACKLOG = 8;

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
        SelfSignedCert cert;
        SSLServerSocket socket;
        String fingerprint;
        try {
            cert = SelfSignedCert.make(c.address, c.nowMs, new SecureRandom());
            fingerprint = SelfSignedCert.fingerprint(cert.cert);
            try {
                socket = DropTls.listen(cert, c.address, PORT, BACKLOG);
            } catch (BindException taken) {
                socket = DropTls.listen(cert, c.address, 0, BACKLOG);
            }
        } catch (GeneralSecurityException x) {
            throw new IOException("tls", x);
        }
        String host = c.address.getHostAddress() + ":" + socket.getLocalPort();
        DropServer server = new DropServer(socket, host, "https://" + host + "/", fingerprint,
                new DropAuth(new SecureRandom(), Thread::sleep), s, e, System::currentTimeMillis, c.lang,
                DropServer.HEAD_DEADLINE_MS);
        server.start();
        return server;
    }
}
