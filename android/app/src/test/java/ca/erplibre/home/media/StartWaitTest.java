package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.concurrent.atomic.AtomicInteger;

/**
 * StartWait ties MediaKeyActivity's arrival to the plugin's wait: a token
 * arrives or expires once, whichever comes first, and an arrival after an
 * expiry runs nothing, so an album is never sent twice.
 */
public class StartWaitTest {

    @Test
    public void an_arrival_within_the_wait_starts_once() {
        StartWait wait = new StartWait();
        AtomicInteger runs = new AtomicInteger();
        long token = wait.begin(runs::incrementAndGet);
        assertTrue(wait.arrived(token));
        assertEquals(1, runs.get());
        assertFalse("a second arrival is refused", wait.arrived(token));
        assertFalse("the wait then finds it closed", wait.expire(token));
        assertEquals(1, runs.get());
    }

    @Test
    public void an_arrival_after_expire_runs_nothing() {
        StartWait wait = new StartWait();
        AtomicInteger runs = new AtomicInteger();
        long token = wait.begin(runs::incrementAndGet);
        assertTrue(wait.expire(token));
        assertFalse(wait.arrived(token));
        assertFalse(wait.expire(token));
        assertEquals(0, runs.get());
    }

    @Test
    public void an_unknown_token_is_refused() {
        StartWait wait = new StartWait();
        assertFalse("0 is the value of a missing extra", wait.arrived(0L));
        assertFalse(wait.expire(0L));
        assertFalse(wait.arrived(42L));
        assertFalse(wait.expire(42L));
        long token = wait.begin(null);
        assertTrue("tokens start above 0", token > 0);
        assertTrue("an arrival with nothing to run", wait.arrived(token));
    }

    @Test
    public void two_tokens_are_independent() {
        StartWait wait = new StartWait();
        AtomicInteger first = new AtomicInteger();
        AtomicInteger second = new AtomicInteger();
        long a = wait.begin(first::incrementAndGet);
        long b = wait.begin(second::incrementAndGet);
        assertTrue(a != b);
        assertTrue(wait.expire(a));
        assertTrue(wait.arrived(b));
        assertEquals(0, first.get());
        assertEquals(1, second.get());
        assertFalse(wait.arrived(a));
    }

    @Test
    public void the_plugin_and_the_activity_share_one_instance() {
        assertTrue(StartWait.shared() == StartWait.shared());
    }
}
