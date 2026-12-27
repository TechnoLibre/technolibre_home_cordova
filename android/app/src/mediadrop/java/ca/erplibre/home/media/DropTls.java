package ca.erplibre.home.media;

import java.io.IOException;
import java.net.InetAddress;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.security.cert.Certificate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;

/**
 * The drop page's listening TLS socket. The key and its certificate go into
 * an in-memory KeyStore under a random password that lives only for the
 * call; nothing is written to disk. Only TLS 1.3 and 1.2 are enabled: 1.3
 * exists from API 29, so older phones serve 1.2 alone.
 */
final class DropTls {

    static final String[] PROTOCOLS = {"TLSv1.3", "TLSv1.2"};

    private static final String ALIAS = "drop";

    private DropTls() {}

    /**
     * A server socket bound to bind:port (0 for an ephemeral port) with the
     * given backlog, serving c. Throws IOException when the port is taken
     * (BindException) or when neither protocol of PROTOCOLS is supported.
     */
    static SSLServerSocket listen(SelfSignedCert c, InetAddress bind, int port, int backlog)
            throws IOException, GeneralSecurityException {
        char[] password = password();
        SSLContext ctx;
        try {
            KeyStore store = KeyStore.getInstance(KeyStore.getDefaultType());
            store.load(null, null);
            store.setKeyEntry(ALIAS, c.keys.getPrivate(), password, new Certificate[] {c.cert});
            KeyManagerFactory kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
            kmf.init(store, password);
            ctx = SSLContext.getInstance("TLS");
            ctx.init(kmf.getKeyManagers(), null, null);
        } finally {
            Arrays.fill(password, '\0');
        }
        SSLServerSocket socket = (SSLServerSocket) ctx.getServerSocketFactory()
                .createServerSocket(port, backlog, bind);
        try {
            String[] protocols = enabled(socket.getSupportedProtocols());
            if (protocols.length == 0) throw new IOException("no TLS 1.2 or 1.3");
            socket.setEnabledProtocols(protocols);
            socket.setNeedClientAuth(false);
            return socket;
        } catch (IOException | RuntimeException e) {
            socket.close();
            throw e;
        }
    }

    /** The protocols of PROTOCOLS that supported holds, in PROTOCOLS' order. */
    static String[] enabled(String[] supported) {
        List<String> have = Arrays.asList(supported);
        List<String> out = new ArrayList<>();
        for (String p : PROTOCOLS) if (have.contains(p)) out.add(p);
        return out.toArray(new String[0]);
    }

    private static char[] password() {
        SecureRandom rnd = new SecureRandom();
        char[] out = new char[32];
        String hex = "0123456789abcdef";
        for (int i = 0; i < out.length; i++) out[i] = hex.charAt(rnd.nextInt(16));
        return out;
    }
}
