package ca.erplibre.home.media;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.math.BigInteger;
import java.net.InetAddress;
import java.net.Inet4Address;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.List;

/**
 * The drop page's certificate: written in DER by hand, it must parse back
 * as a valid X.509 v3 certificate for the bound address, and its
 * fingerprint must be the SHA-256 of the bytes served.
 */
public class SelfSignedCertTest {

    /** 2026-01-01T12:00:00Z, a whole second. */
    private static final long NOW = 1_767_268_800_000L;

    private static Inet4Address ip(String dotted) throws Exception {
        return (Inet4Address) InetAddress.getByName(dotted);
    }

    private static X509Certificate parse(byte[] der) throws Exception {
        return (X509Certificate) CertificateFactory.getInstance("X.509")
                .generateCertificate(new ByteArrayInputStream(der));
    }

    private static byte[] bytes(int... v) {
        byte[] b = new byte[v.length];
        for (int i = 0; i < v.length; i++) b[i] = (byte) v[i];
        return b;
    }

    @Test
    public void parses_verifies_and_names_the_address() throws Exception {
        SelfSignedCert made = SelfSignedCert.make(ip("192.0.2.10"), NOW, new SecureRandom());
        X509Certificate c = parse(made.cert.getEncoded());
        c.verify(made.keys.getPublic());
        assertEquals(3, c.getVersion());
        assertEquals("CN=ERPLibre media drop", c.getSubjectX500Principal().getName());
        assertEquals("CN=ERPLibre media drop", c.getIssuerX500Principal().getName());
        Collection<List<?>> san = c.getSubjectAlternativeNames();
        assertEquals(1, san.size());
        List<?> only = san.iterator().next();
        assertEquals(7, ((Integer) only.get(0)).intValue());
        assertEquals("192.0.2.10", only.get(1));
        assertEquals(Collections.singletonList("1.3.6.1.5.5.7.3.1"), c.getExtendedKeyUsage());
        assertEquals(-1, c.getBasicConstraints());
        assertEquals("1.2.840.10045.4.3.2", c.getSigAlgOID());
        assertEquals((NOW - 3_600_000L) / 1000, c.getNotBefore().getTime() / 1000);
        assertEquals((NOW + 7L * 24 * 3_600_000L) / 1000, c.getNotAfter().getTime() / 1000);
        BigInteger serial = c.getSerialNumber();
        assertTrue(serial.signum() > 0);
        assertTrue(serial.bitLength() <= 128);
        assertArrayEquals(made.keys.getPublic().getEncoded(), c.getPublicKey().getEncoded());
    }

    @Test
    public void fingerprint_is_sha256_of_the_der_in_colon_hex() throws Exception {
        SelfSignedCert made = SelfSignedCert.make(ip("192.0.2.10"), NOW, new SecureRandom());
        String fp = SelfSignedCert.fingerprint(made.cert);
        assertTrue(fp, fp.matches("^([0-9A-F]{2}:){31}[0-9A-F]{2}$"));
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(made.cert.getEncoded());
        StringBuilder want = new StringBuilder();
        for (byte b : digest) {
            if (want.length() > 0) want.append(':');
            want.append(String.format("%02X", b & 0xFF));
        }
        assertEquals(want.toString(), fp);
        assertEquals(95, fp.length());
    }

    @Test
    public void each_opening_has_a_new_key() throws Exception {
        SecureRandom rnd = new SecureRandom();
        SelfSignedCert a = SelfSignedCert.make(ip("192.0.2.10"), NOW, rnd);
        SelfSignedCert b = SelfSignedCert.make(ip("192.0.2.10"), NOW, rnd);
        assertNotEquals(Arrays.toString(a.keys.getPublic().getEncoded()),
                Arrays.toString(b.keys.getPublic().getEncoded()));
        assertNotEquals(a.cert.getSerialNumber(), b.cert.getSerialNumber());
        assertNotEquals(SelfSignedCert.fingerprint(a.cert), SelfSignedCert.fingerprint(b.cert));
    }

    @Test
    public void der_lengths_long_form() {
        byte[] short200 = Der.octets(new byte[200]);
        assertArrayEquals(bytes(0x04, 0x81, 0xC8), Arrays.copyOf(short200, 3));
        assertEquals(203, short200.length);
        byte[] long300 = Der.octets(new byte[300]);
        assertArrayEquals(bytes(0x04, 0x82, 0x01, 0x2C), Arrays.copyOf(long300, 4));
        assertEquals(304, long300.length);
        assertArrayEquals(bytes(0x04, 0x7F), Arrays.copyOf(Der.octets(new byte[127]), 2));
    }

    @Test
    public void der_integer_is_minimal() throws Exception {
        assertArrayEquals(bytes(0x02, 0x02, 0x7F, 0x01), Der.integer(bytes(0x00, 0x00, 0x7F, 0x01)));
        assertArrayEquals(bytes(0x02, 0x03, 0x00, 0x80, 0x01), Der.integer(bytes(0x80, 0x01)));
        assertArrayEquals(bytes(0x02, 0x02, 0x00, 0x80), Der.integer(bytes(0x00, 0x80)));
        assertArrayEquals(bytes(0x02, 0x01, 0x00), Der.integer(bytes(0x00)));

        // The serial is drawn first: two leading zero bytes must leave a
        // 14-byte INTEGER that a strict parser still reads.
        SecureRandom real = new SecureRandom();
        SecureRandom leadingZeros = new SecureRandom() {
            private boolean first = true;

            @Override
            public void nextBytes(byte[] out) {
                if (first) {
                    first = false;
                    Arrays.fill(out, (byte) 0x11);
                    out[0] = 0x00;
                    out[1] = 0x00;
                    out[2] = 0x7F;
                    return;
                }
                real.nextBytes(out);
            }
        };
        SelfSignedCert made = SelfSignedCert.make(ip("192.0.2.10"), NOW, leadingZeros);
        X509Certificate c = parse(made.cert.getEncoded());
        byte[] serial = c.getSerialNumber().toByteArray();
        assertEquals(14, serial.length);
        assertEquals(0x7F, serial[0] & 0xFF);
    }

    @Test
    public void der_oid_and_strings() {
        // 1.2.840.10045.4.3.2: ecdsa-with-SHA256.
        assertArrayEquals(bytes(0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02),
                Der.oid("1.2.840.10045.4.3.2"));
        assertArrayEquals(bytes(0x0C, 0x02, 'a', 'b'), Der.utf8("ab"));
        assertArrayEquals(bytes(0x03, 0x03, 0x00, 0x01, 0x02), Der.bitString(bytes(0x01, 0x02)));
        assertArrayEquals(bytes(0xA3, 0x01, 0x05), Der.explicit(3, bytes(0x05)));
        assertArrayEquals(bytes(0x87, 0x01, 0x05), Der.implicit(7, bytes(0x05)));
        assertArrayEquals(bytes(0x30, 0x02, 0x05, 0x00), Der.seq(bytes(0x05, 0x00)));
        assertArrayEquals(bytes(0x31, 0x00), Der.set());
        byte[] time = Der.utcTime(NOW);
        assertEquals(0x17, time[0]);
        assertEquals(13, time[1]);
        assertEquals("260101120000Z", new String(time, 2, 13, StandardCharsets.US_ASCII));
    }
}
