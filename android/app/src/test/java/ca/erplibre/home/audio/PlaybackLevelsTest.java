package ca.erplibre.home.audio;

import static org.junit.Assert.*;
import org.junit.Before;
import org.junit.Test;

/** Frames of the playback analysis, each due when its audio is heard. */
public class PlaybackLevelsTest {

    private PlaybackLevels levels;
    private int woken;

    @Before
    public void setUp() {
        levels = new PlaybackLevels();
        woken = 0;
        levels.setListener(() -> woken++);
    }

    private static LevelFrame frame(float rms, long dueAt) {
        return new LevelFrame(rms, rms, rms, rms, dueAt);
    }

    @Test
    public void a_frame_shows_once_due_and_until_a_newer_one_is() {
        levels.publish(frame(0.1f, 1000), 900);
        levels.publish(frame(0.2f, 1050), 900);
        assertNull(levels.latest(999));
        assertEquals(0.1f, levels.latest(1000).rms, 0);
        assertEquals(0.1f, levels.latest(1049).rms, 0);
        assertEquals(0.2f, levels.latest(1060).rms, 0);
    }

    @Test
    public void a_frame_older_than_stale_ms_is_none() {
        levels.publish(frame(0.1f, 1000), 900);
        assertNotNull(levels.latest(1000 + PlaybackLevels.STALE_MS));
        assertNull(levels.latest(1001 + PlaybackLevels.STALE_MS));
    }

    @Test
    public void the_next_due_frame_is_told() {
        assertEquals(-1, levels.nextDue());
        levels.publish(frame(0.1f, 1000), 900);
        assertEquals(1000, levels.nextDue());
        levels.latest(1000);
        assertEquals(-1, levels.nextDue());
    }

    @Test
    public void the_listener_hears_a_frame_after_a_quiet_spell_only() {
        levels.publish(frame(0.1f, 1000), 900);
        levels.publish(frame(0.1f, 1050), 950);
        assertEquals(1, woken);
        levels.publish(frame(0.1f, 3000), 2900);
        assertEquals(2, woken);
    }

    @Test
    public void a_flush_drops_what_is_not_heard_yet() {
        levels.publish(frame(0.1f, 1000), 900);
        levels.clear();
        assertNull(levels.latest(1000));
        assertEquals(-1, levels.nextDue());
    }

    @Test
    public void the_first_frame_after_a_flush_wakes_the_listener() {
        // A seek or a skip re-buffers well within STALE_MS: the reader
        // that found nothing after the flush still hears the new frames.
        levels.publish(frame(0.1f, 1000), 900);
        levels.clear();
        levels.publish(frame(0.1f, 1100), 1000);
        assertEquals(2, woken);
        levels.publish(frame(0.1f, 1150), 1050);
        assertEquals(2, woken);
    }

    @Test
    public void the_queue_keeps_the_newest_frames() {
        for (int i = 0; i < PlaybackLevels.MAX_QUEUED + 10; i++) levels.publish(frame(i, 1000 + i), 900);
        assertEquals(1010, levels.nextDue());
    }

    @Test
    public void wanted_is_off_until_asked() {
        assertFalse(levels.wanted());
        levels.want(true);
        assertTrue(levels.wanted());
        levels.want(false);
        assertFalse(levels.wanted());
    }
}
