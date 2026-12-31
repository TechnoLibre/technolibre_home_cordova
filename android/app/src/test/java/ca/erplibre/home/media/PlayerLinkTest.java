package ca.erplibre.home.media;

import static org.junit.Assert.*;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * The connection DeckPlayerBridge keeps to the playback service, against
 * a fake connector whose attempts the test completes: a link that follows
 * the service joins it when it starts later, the screen already off; a
 * press waits for the connection under way, so it reads the player, not
 * an empty state; a failed or superseded attempt is dropped; a lost
 * connection keeps the link following.
 */
public class PlayerLinkTest {

    /** Records each attempt and each drop; the test completes the attempts. */
    static final class FakeConnector implements PlayerLink.Connector<String> {
        final List<PlayerLink<String>.Attempt> attempts = new ArrayList<>();
        int drops;

        @Override public Runnable connect(PlayerLink<String>.Attempt attempt) {
            attempts.add(attempt);
            return () -> drops++;
        }

        PlayerLink<String>.Attempt last() { return attempts.get(attempts.size() - 1); }
    }

    private final RunningSignal service = new RunningSignal();
    private final FakeConnector connector = new FakeConnector();
    private final List<String> changes = new ArrayList<>();
    private final PlayerLink<String> link = new PlayerLink<>(service, connector, () -> changes.add("changed"));

    @Test
    public void a_service_started_after_follow_is_joined() {
        link.follow();
        assertEquals("nothing to join yet", 0, connector.attempts.size());
        service.started();
        assertEquals(1, connector.attempts.size());
        connector.last().connected("player");
        assertTrue(link.connected());
        assertEquals("player", link.controller());
        assertEquals(1, changes.size());
    }

    @Test
    public void a_press_waits_for_the_connection_under_way() {
        link.follow();
        service.started();
        List<String> seen = new ArrayList<>();
        link.join();
        link.whenReady(() -> seen.add("first:" + link.controller()));
        link.whenReady(() -> seen.add("second:" + link.controller()));
        assertTrue("both wait", seen.isEmpty());
        connector.last().connected("player");
        assertEquals(Arrays.asList("first:player", "second:player"), seen);
    }

    @Test
    public void join_connects_a_running_service_before_a_press_reads_the_state() {
        service.started();
        List<String> seen = new ArrayList<>();
        link.join();
        link.whenReady(() -> seen.add(String.valueOf(link.controller())));
        assertTrue(seen.isEmpty());
        connector.last().connected("player");
        assertEquals(Arrays.asList("player"), seen);
    }

    @Test
    public void without_a_service_a_press_runs_at_once_on_no_player() {
        List<String> seen = new ArrayList<>();
        link.join();
        link.whenReady(() -> seen.add(String.valueOf(link.controller())));
        assertEquals(0, connector.attempts.size());
        assertEquals(Arrays.asList("null"), seen);
    }

    @Test
    public void connect_starts_one_attempt_whatever_the_service() {
        link.connect();
        link.connect();
        link.join();
        assertEquals(1, connector.attempts.size());
        assertFalse(link.settled());
    }

    @Test
    public void a_failed_attempt_runs_the_waiting_tasks_on_no_player_and_is_dropped() {
        service.started();
        link.join();
        List<String> seen = new ArrayList<>();
        link.whenReady(() -> seen.add(String.valueOf(link.controller())));
        PlayerLink<String>.Attempt a = connector.last();
        a.failed();
        assertEquals(Arrays.asList("null"), seen);
        assertEquals(1, connector.drops);
        a.connected("late");
        assertFalse("a late answer of a dropped attempt is ignored", link.connected());
        assertTrue(link.settled());
    }

    @Test
    public void release_stops_following_and_drops_the_connection() {
        link.follow();
        service.started();
        connector.last().connected("player");
        link.release();
        assertFalse(link.connected());
        assertEquals(1, connector.drops);
        service.stopped();
        service.started();
        assertEquals("no longer following", 1, connector.attempts.size());
    }

    @Test
    public void a_lost_connection_keeps_following() {
        link.follow();
        service.started();
        connector.last().connected("player");
        link.disconnected("other");
        assertTrue("another controller's loss changes nothing", link.connected());
        link.disconnected("player");
        assertFalse(link.connected());
        assertEquals(2, changes.size());
        service.stopped();
        service.started();
        assertEquals("joined again", 2, connector.attempts.size());
    }

    @Test
    public void an_attempt_failing_while_it_starts_leaves_nothing_under_way() {
        PlayerLink<String> eager = new PlayerLink<>(service, attempt -> {
            attempt.failed();
            return () -> connector.drops++;
        }, () -> {});
        eager.connect();
        assertTrue(eager.settled());
        assertEquals("its drop runs once it is known", 1, connector.drops);
    }

    @Test
    public void a_connection_made_after_release_is_dropped_once_its_command_settles() {
        link.follow();
        link.release();
        link.connect();
        connector.last().connected("player");
        assertFalse(link.following());
        link.dropUnlessFollowing();
        assertFalse(link.connected());
        assertTrue(link.settled());
        assertEquals(1, connector.drops);
    }

    @Test
    public void a_following_link_keeps_its_connection_when_a_command_settles() {
        link.follow();
        service.started();
        connector.last().connected("player");
        assertTrue(link.following());
        link.dropUnlessFollowing();
        assertTrue(link.connected());
        assertEquals(0, connector.drops);
    }

    @Test
    public void the_signal_tells_each_watcher_once_per_start() {
        List<String> told = new ArrayList<>();
        Runnable w = () -> told.add("w");
        service.watch(w);
        service.watch(w);
        assertFalse(service.running());
        service.started();
        assertTrue(service.running());
        assertEquals(1, told.size());
        service.stopped();
        assertFalse(service.running());
        service.unwatch(w);
        service.started();
        assertEquals(1, told.size());
    }
}
