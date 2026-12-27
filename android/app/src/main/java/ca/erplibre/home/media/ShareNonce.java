package ca.erplibre.home.media;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Locale;

/**
 * A secret of the running process that marks a share forwarded by
 * MediaShareActivity. MainActivity is exported, so any app can start it
 * with ACTION_MEDIA_SHARE; only the forward of the share activity, in the
 * same process, knows VALUE, and MediaImportPlugin ignores an intent that
 * does not carry it. A new process makes a new value, so an intent kept
 * across a process death (a relaunch from Recents, a rebuilt activity) no
 * longer matches either.
 */
final class ShareNonce {

    /** 32 lower-case hex digits from SecureRandom, made once per process. */
    static final String VALUE = make();

    private ShareNonce() {}

    private static String make() {
        byte[] b = new byte[16];
        new SecureRandom().nextBytes(b);
        StringBuilder s = new StringBuilder(32);
        for (byte x : b) s.append(String.format(Locale.ROOT, "%02x", x & 0xFF));
        return s.toString();
    }

    /** Whether candidate is VALUE, their UTF-8 bytes compared by MessageDigest.isEqual. */
    static boolean matches(String candidate) {
        if (candidate == null) return false;
        return MessageDigest.isEqual(VALUE.getBytes(StandardCharsets.UTF_8),
            candidate.getBytes(StandardCharsets.UTF_8));
    }
}
