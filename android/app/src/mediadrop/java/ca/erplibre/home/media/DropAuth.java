package ca.erplibre.home.media;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Locale;

/**
 * The drop page's code and its one session.
 *
 * The code is a one-time bearer of CODE_DIGITS digits: the first login that
 * names it spends it and receives the session token, 32 random bytes in
 * base64url (43 characters); every later login, right or wrong, is BUSY.
 * Each wrong code costs one of MAX_WRONG_CODES attempts and answers after
 * WRONG_CODE_DELAY_MS; the last one locks the page for good (LOCKED), and
 * the server closes it. Guessing one code in 10^6 within 5 attempts is the
 * bound the page relies on.
 *
 * login() decides under the object's lock: the attempt is counted, the code
 * spent and the answer chosen before the lock is released, so parallel
 * attempts never count past MAX_WRONG_CODES and two right logins at once
 * give one TOKEN. The delay of a wrong code is slept after, outside the
 * lock, so it does not serialize the other attempts. Codes and tokens
 * compare with MessageDigest.isEqual on their UTF-8 bytes.
 */
final class DropAuth {

    static final int CODE_DIGITS = 6;
    static final int MAX_WRONG_CODES = 5;
    static final long WRONG_CODE_DELAY_MS = 1_000L;

    private static final int TOKEN_BYTES = 32;
    private static final String BEARER = "Bearer ";
    private static final char[] BASE64URL =
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".toCharArray();

    /** How the delay of a wrong code is waited: Thread::sleep on the phone. */
    interface Sleeper {
        void sleep(long ms) throws InterruptedException;
    }

    enum Kind { TOKEN, WRONG, LOCKED, BUSY }

    /** A login's answer: token for TOKEN, left (attempts remaining) for WRONG. */
    static final class Login {
        final Kind kind;
        final String token;
        final int left;

        private Login(Kind kind, String token, int left) {
            this.kind = kind;
            this.token = token;
            this.left = left;
        }
    }

    final String code;

    private final SecureRandom rnd;
    private final Sleeper sleeper;
    private final byte[] codeBytes;
    private int wrong;
    private boolean locked;
    private byte[] token;

    DropAuth(SecureRandom rnd, Sleeper s) {
        this.rnd = rnd;
        this.sleeper = s;
        this.code = String.format(Locale.ROOT, "%0" + CODE_DIGITS + "d", rnd.nextInt(1_000_000));
        this.codeBytes = code.getBytes(StandardCharsets.UTF_8);
    }

    /** Tries candidate (null counts as a wrong code); see the class comment. */
    Login login(String candidate) {
        Login answer;
        synchronized (this) {
            if (locked) return new Login(Kind.LOCKED, null, 0);
            if (token != null) return new Login(Kind.BUSY, null, 0);
            byte[] given = candidate == null ? new byte[0] : candidate.getBytes(StandardCharsets.UTF_8);
            if (MessageDigest.isEqual(codeBytes, given)) {
                String t = newToken();
                token = t.getBytes(StandardCharsets.UTF_8);
                return new Login(Kind.TOKEN, t, 0);
            }
            wrong++;
            if (wrong >= MAX_WRONG_CODES) {
                locked = true;
                return new Login(Kind.LOCKED, null, 0);
            }
            answer = new Login(Kind.WRONG, null, MAX_WRONG_CODES - wrong);
        }
        try {
            sleeper.sleep(WRONG_CODE_DELAY_MS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        return answer;
    }

    /** Whether authorization is « Bearer <the session token> ». */
    boolean authorized(String authorization) {
        byte[] held;
        synchronized (this) {
            held = token;
        }
        if (held == null || authorization == null || !authorization.startsWith(BEARER)) return false;
        byte[] given = authorization.substring(BEARER.length()).getBytes(StandardCharsets.UTF_8);
        return MessageDigest.isEqual(held, given);
    }

    /** TOKEN_BYTES random bytes in base64url without padding; java.util.Base64 needs API 26. */
    private String newToken() {
        byte[] b = new byte[TOKEN_BYTES];
        rnd.nextBytes(b);
        StringBuilder out = new StringBuilder((b.length * 4 + 2) / 3);
        int i = 0;
        for (; i + 3 <= b.length; i += 3) {
            int n = (b[i] & 0xFF) << 16 | (b[i + 1] & 0xFF) << 8 | (b[i + 2] & 0xFF);
            out.append(BASE64URL[n >>> 18 & 63]).append(BASE64URL[n >>> 12 & 63])
                    .append(BASE64URL[n >>> 6 & 63]).append(BASE64URL[n & 63]);
        }
        int rest = b.length - i;
        if (rest > 0) {
            int n = (b[i] & 0xFF) << 16 | (rest == 2 ? (b[i + 1] & 0xFF) << 8 : 0);
            out.append(BASE64URL[n >>> 18 & 63]).append(BASE64URL[n >>> 12 & 63]);
            if (rest == 2) out.append(BASE64URL[n >>> 6 & 63]);
        }
        return out.toString();
    }
}
