package ca.erplibre.home.media;

import java.io.IOException;
import java.io.InputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The SHA-256 of a stream, read in 64 KiB buffers so that a file of
 * gigabytes is never held whole. cancelled is read after each buffer, once
 * progress has been told the bytes read so far, and stops the read with
 * Cancelled. The stream is read to its end and not closed. No Android type.
 */
final class StreamHash {

    static final int BUFFER = 65_536;

    interface Progress {
        void at(long bytes);
    }

    static final class Cancelled extends IOException {
        Cancelled() {
            super("cancelled");
        }
    }

    private static final char[] HEX = "0123456789abcdef".toCharArray();

    private StreamHash() {}

    static String sha256(InputStream in, AtomicBoolean cancelled, Progress p) throws IOException {
        MessageDigest d = digest();
        byte[] buf = new byte[BUFFER];
        long total = 0;
        int n;
        while (true) {
            if (cancelled != null && cancelled.get()) throw new Cancelled();
            n = in.read(buf, 0, buf.length);
            if (n < 0) break;
            if (n == 0) continue;
            d.update(buf, 0, n);
            total += n;
            if (p != null) p.at(total);
            if (cancelled != null && cancelled.get()) throw new Cancelled();
        }
        return hex(d.digest());
    }

    static String hex(byte[] digest) {
        char[] out = new char[digest.length * 2];
        for (int i = 0; i < digest.length; i++) {
            out[2 * i] = HEX[(digest[i] >> 4) & 0xf];
            out[2 * i + 1] = HEX[digest[i] & 0xf];
        }
        return new String(out);
    }

    /** A fresh SHA-256 digest; every Java runtime has one, so its absence is a broken runtime. */
    static MessageDigest digest() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
