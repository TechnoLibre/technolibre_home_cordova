package ca.erplibre.home.media;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * The few DER encodings an X.509 certificate needs, each returning one
 * complete tag-length-value. Lengths use the short form below 128 bytes and
 * the minimal long form above. Pure Java, so the certificate needs no
 * third-party ASN.1 library.
 */
final class Der {

    private Der() {}

    static byte[] seq(byte[]... parts) {
        return tlv(0x30, concat(parts));
    }

    static byte[] set(byte[]... parts) {
        return tlv(0x31, concat(parts));
    }

    /** An OBJECT IDENTIFIER from its dotted form, such as "2.5.4.3". */
    static byte[] oid(String dotted) {
        String[] arcs = dotted.split("\\.");
        if (arcs.length < 2) throw new IllegalArgumentException(dotted);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        base128(out, Long.parseLong(arcs[0]) * 40 + Long.parseLong(arcs[1]));
        for (int i = 2; i < arcs.length; i++) base128(out, Long.parseLong(arcs[i]));
        return tlv(0x06, out.toByteArray());
    }

    /**
     * A non-negative INTEGER from its big-endian magnitude, in the minimal
     * form DER requires: redundant leading zero bytes are dropped (one byte
     * always stays), and a single zero byte is prepended when the first
     * byte left has its top bit set, which would read as negative.
     * BoringSSL, so Chrome and Conscrypt, refuses any other form.
     */
    static byte[] integer(byte[] positive) {
        int start = 0;
        while (start < positive.length - 1 && positive[start] == 0) start++;
        boolean pad = positive.length == 0 || (positive[start] & 0x80) != 0;
        int len = positive.length - start;
        byte[] content = new byte[len + (pad ? 1 : 0)];
        System.arraycopy(positive, start, content, pad ? 1 : 0, len);
        return tlv(0x02, content);
    }

    static byte[] utf8(String s) {
        return tlv(0x0C, s.getBytes(StandardCharsets.UTF_8));
    }

    /**
     * A UTCTime (YYMMDDHHMMSSZ, in UTC, to the second), valid for the years
     * 1950 to 2049 that X.509 encodes this way.
     */
    static byte[] utcTime(long ms) {
        SimpleDateFormat f = new SimpleDateFormat("yyMMddHHmmss'Z'", Locale.ROOT);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return tlv(0x17, f.format(new Date(ms)).getBytes(StandardCharsets.US_ASCII));
    }

    /** A BIT STRING of whole bytes: no unused bit. */
    static byte[] bitString(byte[] b) {
        byte[] content = new byte[b.length + 1];
        System.arraycopy(b, 0, content, 1, b.length);
        return tlv(0x03, content);
    }

    static byte[] octets(byte[] b) {
        return tlv(0x04, b);
    }

    /** A constructed context tag [tag] wrapping one complete encoding. */
    static byte[] explicit(int tag, byte[] inner) {
        return tlv(0xA0 | tag, inner);
    }

    /** A primitive context tag [tag] holding raw content bytes. */
    static byte[] implicit(int tag, byte[] content) {
        return tlv(0x80 | tag, content);
    }

    private static byte[] tlv(int tag, byte[] content) {
        ByteArrayOutputStream out = new ByteArrayOutputStream(content.length + 6);
        out.write(tag);
        int len = content.length;
        if (len < 0x80) {
            out.write(len);
        } else {
            int bytes = 0;
            for (int v = len; v > 0; v >>>= 8) bytes++;
            out.write(0x80 | bytes);
            for (int i = bytes - 1; i >= 0; i--) out.write((len >>> (8 * i)) & 0xFF);
        }
        out.write(content, 0, len);
        return out.toByteArray();
    }

    private static byte[] concat(byte[]... parts) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] p : parts) out.write(p, 0, p.length);
        return out.toByteArray();
    }

    /** One OID arc in base 128, high groups first, each but the last with bit 7 set. */
    private static void base128(ByteArrayOutputStream out, long v) {
        if (v < 0) throw new IllegalArgumentException("negative arc");
        int groups = 1;
        for (long t = v >>> 7; t > 0; t >>>= 7) groups++;
        for (int i = groups - 1; i >= 0; i--) {
            int b = (int) ((v >>> (7 * i)) & 0x7F);
            out.write(i == 0 ? b : b | 0x80);
        }
    }
}
