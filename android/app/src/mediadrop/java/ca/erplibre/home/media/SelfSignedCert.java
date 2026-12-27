package ca.erplibre.home.media;

import java.io.ByteArrayInputStream;
import java.net.Inet4Address;
import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.cert.CertificateEncodingException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.Locale;

/**
 * The drop page's certificate: one EC P-256 key pair and one self-signed
 * X.509 v3 certificate per opening of the page, written in DER by
 * {@link Der}.
 *
 * The key lives in memory only, in this object, and is never written: each
 * opening makes a new one, so there is no key to protect at rest and none
 * that a backup could carry. The person trusts the certificate by comparing
 * its fingerprint, shown on the phone, with the one the browser shows.
 *
 * The address the page is bound to is the certificate's only subject
 * alternative name: browsers match an address typed in the URL against the
 * SAN, never against the common name. extKeyUsage says serverAuth; there is
 * no basicConstraints, so the certificate cannot act as a CA and sign
 * another one.
 */
final class SelfSignedCert {

    static final String CN = "ERPLibre media drop";

    /** ecdsa-with-SHA256, written without parameters (RFC 5758). */
    private static final String OID_ECDSA_SHA256 = "1.2.840.10045.4.3.2";
    private static final String OID_COMMON_NAME = "2.5.4.3";
    private static final String OID_SUBJECT_ALT_NAME = "2.5.29.17";
    private static final String OID_EXT_KEY_USAGE = "2.5.29.37";
    private static final String OID_SERVER_AUTH = "1.3.6.1.5.5.7.3.1";
    /** The iPAddress choice of GeneralName. */
    private static final int SAN_IP_ADDRESS = 7;

    private static final int SERIAL_BYTES = 16;
    /** Before now, so a computer whose clock is a little behind accepts it. */
    private static final long BACKDATE_MS = 60L * 60 * 1000;
    private static final long VALID_MS = 7L * 24 * 60 * 60 * 1000;

    final KeyPair keys;
    final X509Certificate cert;

    private SelfSignedCert(KeyPair keys, X509Certificate cert) {
        this.keys = keys;
        this.cert = cert;
    }

    /**
     * A new key pair and its certificate for ip, valid from nowMs − 1 h to
     * nowMs + 7 days. The serial is drawn from rnd first, then the key.
     */
    static SelfSignedCert make(Inet4Address ip, long nowMs, SecureRandom rnd)
            throws GeneralSecurityException {
        byte[] serial = new byte[SERIAL_BYTES];
        rnd.nextBytes(serial);
        serial[0] &= 0x7F;
        if (allZero(serial)) serial[SERIAL_BYTES - 1] = 1;

        KeyPairGenerator gen = KeyPairGenerator.getInstance("EC");
        gen.initialize(new ECGenParameterSpec("secp256r1"), rnd);
        KeyPair keys = gen.generateKeyPair();

        byte[] algorithm = Der.seq(Der.oid(OID_ECDSA_SHA256));
        byte[] name = Der.seq(Der.set(Der.seq(Der.oid(OID_COMMON_NAME), Der.utf8(CN))));
        byte[] extensions = Der.explicit(3, Der.seq(
                Der.seq(Der.oid(OID_SUBJECT_ALT_NAME),
                        Der.octets(Der.seq(Der.implicit(SAN_IP_ADDRESS, ip.getAddress())))),
                Der.seq(Der.oid(OID_EXT_KEY_USAGE),
                        Der.octets(Der.seq(Der.oid(OID_SERVER_AUTH))))));
        byte[] tbs = Der.seq(
                Der.explicit(0, Der.integer(new byte[] {2})),
                Der.integer(serial),
                algorithm,
                name,
                Der.seq(Der.utcTime(nowMs - BACKDATE_MS), Der.utcTime(nowMs + VALID_MS)),
                name,
                keys.getPublic().getEncoded(),
                extensions);

        Signature signer = Signature.getInstance("SHA256withECDSA");
        signer.initSign(keys.getPrivate(), rnd);
        signer.update(tbs);
        byte[] der = Der.seq(tbs, algorithm, Der.bitString(signer.sign()));

        X509Certificate cert = (X509Certificate) CertificateFactory.getInstance("X.509")
                .generateCertificate(new ByteArrayInputStream(der));
        return new SelfSignedCert(keys, cert);
    }

    /**
     * SHA-256 of the certificate's DER, upper-case hex pairs joined by ':'
     * (95 characters), the form Chrome and Firefox show.
     */
    static String fingerprint(X509Certificate c) throws CertificateEncodingException {
        byte[] digest;
        try {
            digest = MessageDigest.getInstance("SHA-256").digest(c.getEncoded());
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
        StringBuilder out = new StringBuilder(digest.length * 3);
        for (byte b : digest) {
            if (out.length() > 0) out.append(':');
            out.append(String.format(Locale.ROOT, "%02X", b & 0xFF));
        }
        return out.toString();
    }

    private static boolean allZero(byte[] b) {
        for (byte v : b) if (v != 0) return false;
        return true;
    }
}
