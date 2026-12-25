package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Test;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * The drop page's TLS listener over loopback: the certificate a client
 * receives is the one whose fingerprint the phone shows, and only TLS 1.2
 * and 1.3 are enabled.
 */
public class DropTlsTest {

    private static final long NOW = 1_767_268_800_000L;

    private static Inet4Address loopback() throws Exception {
        return (Inet4Address) InetAddress.getByName("127.0.0.1");
    }

    /** A trust manager that accepts exactly one certificate. */
    private static SSLContext trusting(X509Certificate only) throws Exception {
        X509TrustManager tm = new X509TrustManager() {
            @Override
            public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                throw new CertificateException("client");
            }

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                if (chain == null || chain.length == 0 || !chain[0].equals(only)) {
                    throw new CertificateException("not the expected certificate");
                }
            }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return new X509Certificate[0];
            }
        };
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, new TrustManager[] {tm}, new SecureRandom());
        return ctx;
    }

    /** Accepts one connection and completes its handshake, quietly. */
    private static Thread serveOne(SSLServerSocket server) {
        Thread t = new Thread(() -> {
            try (SSLSocket s = (SSLSocket) server.accept()) {
                s.setSoTimeout(5_000);
                s.startHandshake();
                // Wait for the client to close so the session stays readable.
                s.getInputStream().read();
            } catch (IOException ignored) {
                // A refused handshake ends here.
            }
        });
        t.setDaemon(true);
        t.start();
        return t;
    }

    @Test
    public void the_handshake_serves_the_certificate_whose_fingerprint_is_shown() throws Exception {
        SelfSignedCert made = SelfSignedCert.make(loopback(), NOW, new SecureRandom());
        try (SSLServerSocket server = DropTls.listen(made, loopback(), 0, 8)) {
            assertEquals(loopback(), server.getInetAddress());
            serveOne(server);
            try (SSLSocket client = (SSLSocket) trusting(made.cert).getSocketFactory()
                    .createSocket(loopback(), server.getLocalPort())) {
                client.setSoTimeout(5_000);
                client.startHandshake();
                X509Certificate served = (X509Certificate) client.getSession().getPeerCertificates()[0];
                assertEquals(SelfSignedCert.fingerprint(made.cert), SelfSignedCert.fingerprint(served));
            }

            SelfSignedCert other = SelfSignedCert.make(loopback(), NOW, new SecureRandom());
            serveOne(server);
            try (SSLSocket client = (SSLSocket) trusting(other.cert).getSocketFactory()
                    .createSocket(loopback(), server.getLocalPort())) {
                client.setSoTimeout(5_000);
                client.startHandshake();
                fail("a client trusting another certificate must not complete the handshake");
            } catch (IOException expected) {
                // javax.net.ssl.SSLHandshakeException.
            }
        }
    }

    @Test
    public void only_tls_1_2_and_1_3() throws Exception {
        SelfSignedCert made = SelfSignedCert.make(loopback(), NOW, new SecureRandom());
        try (SSLServerSocket server = DropTls.listen(made, loopback(), 0, 8)) {
            List<String> enabled = Arrays.asList(server.getEnabledProtocols());
            assertFalse(enabled.isEmpty());
            Set<String> allowed = new HashSet<>(Arrays.asList("TLSv1.2", "TLSv1.3"));
            for (String p : enabled) assertTrue(p, allowed.contains(p));
        }
        assertEquals(Arrays.asList("TLSv1.3", "TLSv1.2"), Arrays.asList(DropTls.PROTOCOLS));
        assertEquals(Arrays.asList("TLSv1.2"),
                Arrays.asList(DropTls.enabled(new String[] {"SSLv3", "TLSv1", "TLSv1.1", "TLSv1.2"})));
    }
}
