package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The drop page's code and session: six digits spent by one login, five
 * wrong codes lock the page, each wrong code answers after a delay slept
 * outside the lock, and tokens compare in constant time.
 */
public class DropAuthTest {

    /** A SecureRandom whose nextInt answers a fixed value and whose bytes count up. */
    private static final class FakeRandom extends SecureRandom {
        private final int value;
        private byte next;

        FakeRandom(int value) {
            this.value = value;
        }

        @Override
        public int nextInt(int bound) {
            return value % bound;
        }

        @Override
        public void nextBytes(byte[] bytes) {
            for (int i = 0; i < bytes.length; i++) bytes[i] = next++;
        }
    }

    /** Records each sleep. */
    private static final class Recording implements DropAuth.Sleeper {
        final List<Long> slept = Collections.synchronizedList(new ArrayList<>());

        @Override
        public void sleep(long ms) {
            slept.add(ms);
        }
    }

    private static String wrongFor(String code) {
        return code.equals("000000") ? "000001" : "000000";
    }

    @Test
    public void the_code_is_six_digits() {
        assertEquals("000042", new DropAuth(new FakeRandom(42), new Recording()).code);
        assertEquals("999999", new DropAuth(new FakeRandom(999_999), new Recording()).code);
        for (int i = 0; i < 50; i++) {
            String code = new DropAuth(new SecureRandom(), new Recording()).code;
            assertTrue(code, code.matches("^[0-9]{6}$"));
        }
        assertEquals(6, DropAuth.CODE_DIGITS);
    }

    @Test
    public void the_code_is_spent_by_one_login() {
        Recording sleeper = new Recording();
        DropAuth auth = new DropAuth(new FakeRandom(123_456), sleeper);
        DropAuth.Login first = auth.login("123456");
        assertEquals(DropAuth.Kind.TOKEN, first.kind);
        assertEquals(43, first.token.length());
        assertTrue(first.token, first.token.matches("^[A-Za-z0-9_-]{43}$"));
        // The fake bytes count 0, 1, 2…: their base64url form is known.
        assertTrue(first.token, first.token.startsWith("AAECAwQFBgcICQoL"));
        assertTrue(auth.authorized("Bearer " + first.token));

        DropAuth.Login again = auth.login("123456");
        assertEquals(DropAuth.Kind.BUSY, again.kind);
        assertNull(again.token);
        assertEquals(DropAuth.Kind.BUSY, auth.login("000000").kind);
        assertTrue(sleeper.slept.isEmpty());
        assertTrue("the session stays", auth.authorized("Bearer " + first.token));
    }

    @Test
    public void five_wrong_codes_lock() {
        Recording sleeper = new Recording();
        DropAuth auth = new DropAuth(new FakeRandom(123_456), sleeper);
        for (int left = 4; left >= 1; left--) {
            DropAuth.Login l = auth.login("654321");
            assertEquals(DropAuth.Kind.WRONG, l.kind);
            assertEquals(left, l.left);
        }
        assertEquals(DropAuth.Kind.LOCKED, auth.login(null).kind);
        assertEquals(DropAuth.Kind.LOCKED, auth.login("123456").kind);
        assertEquals(4, sleeper.slept.size());
        for (long ms : sleeper.slept) assertEquals(DropAuth.WRONG_CODE_DELAY_MS, ms);
        assertEquals(1_000L, DropAuth.WRONG_CODE_DELAY_MS);
        assertEquals(5, DropAuth.MAX_WRONG_CODES);
        assertFalse(auth.authorized("Bearer x"));
    }

    @Test
    public void parallel_logins_count_at_most_five_and_give_one_token() throws Exception {
        // Released only when 4 sleeps run at once, which a sleep under the lock would forbid.
        AtomicInteger inside = new AtomicInteger();
        CountDownLatch together = new CountDownLatch(4);
        DropAuth.Sleeper waits = ms -> {
            inside.incrementAndGet();
            together.countDown();
            assertTrue("the wrong codes' delays overlap", together.await(2, TimeUnit.SECONDS));
        };
        DropAuth wrong = new DropAuth(new SecureRandom(), waits);
        List<DropAuth.Login> first = race(wrong, wrongFor(wrong.code));
        int wrongs = 0;
        int locked = 0;
        for (DropAuth.Login l : first) {
            if (l.kind == DropAuth.Kind.WRONG) wrongs++;
            if (l.kind == DropAuth.Kind.LOCKED) locked++;
        }
        assertEquals(4, wrongs);
        assertEquals(4, locked);
        assertEquals(4, inside.get());
        assertEquals(DropAuth.Kind.LOCKED, wrong.login(wrong.code).kind);

        DropAuth right = new DropAuth(new SecureRandom(), new Recording());
        List<DropAuth.Login> second = race(right, right.code);
        int tokens = 0;
        int busy = 0;
        for (DropAuth.Login l : second) {
            if (l.kind == DropAuth.Kind.TOKEN) tokens++;
            if (l.kind == DropAuth.Kind.BUSY) busy++;
        }
        assertEquals(1, tokens);
        assertEquals(7, busy);
    }

    private static List<DropAuth.Login> race(DropAuth auth, String code) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(8);
        CountDownLatch go = new CountDownLatch(1);
        List<Future<DropAuth.Login>> futures = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            futures.add(pool.submit(() -> {
                go.await();
                return auth.login(code);
            }));
        }
        go.countDown();
        List<DropAuth.Login> out = new ArrayList<>();
        for (Future<DropAuth.Login> f : futures) out.add(f.get(5, TimeUnit.SECONDS));
        pool.shutdownNow();
        return out;
    }

    @Test
    public void tokens_compare_in_constant_time_shape() throws IOException {
        String source = new String(Files.readAllBytes(Paths.get(
                "src/mediadrop/java/ca/erplibre/home/media/DropAuth.java")), StandardCharsets.UTF_8);
        int isEqual = source.split("MessageDigest\\.isEqual", -1).length - 1;
        assertTrue("code and token both compare with MessageDigest.isEqual", isEqual >= 2);
        assertFalse(source.contains(".equals(code)"));
        assertFalse(source.contains(".equals(token)"));

        DropAuth auth = new DropAuth(new FakeRandom(1), new Recording());
        assertFalse(auth.authorized("Bearer anything"));
        String token = auth.login(auth.code).token;
        assertTrue(auth.authorized("Bearer " + token));
        assertFalse(auth.authorized(null));
        assertFalse(auth.authorized(""));
        assertFalse(auth.authorized("Bearer "));
        assertFalse(auth.authorized("Bearer " + token + "x"));
        assertFalse(auth.authorized("Bearer " + token.substring(1)));
        assertFalse(auth.authorized("bearer" + token));
        assertFalse(auth.authorized("Basic " + token));
    }
}
