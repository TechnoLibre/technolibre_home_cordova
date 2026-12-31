package ca.erplibre.home.streamdeck.leds;

import static org.junit.Assert.*;
import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

import ca.erplibre.home.audio.LevelFrame;
import ca.erplibre.home.audio.PlaybackLevels;

/** When the driver writes the touch point LEDs, and how often. */
public class NeoLedDriverTest {

    /** A Neo whose writes are recorded as "index=rrggbb". */
    static final class FakeNeo implements NeoLedDriver.Target {
        final String id;
        final List<String> writes = new ArrayList<>();
        boolean failing;
        int tries;
        FakeNeo(String id) { this.id = id; }
        @Override public String id() { return id; }
        @Override public void write(int index, int rgb) throws Exception {
            tries++;
            if (failing) throw new Exception("pipe down");
            writes.add(index + "=" + String.format("%06x", rgb));
        }
    }

    private long now;
    private final List<NeoLedDriver.Target> targets = new ArrayList<>();
    /** The playback frames the driver reads: the frame now, the next due, the wish. */
    private LevelFrame frameNow;
    private long nextDue = -1;
    private Boolean wanted;
    /** The light/sound offset last given to the analysis, -1 for none. */
    private long offset;
    private Runnable pending;
    private long pendingDelay = -1;
    private NeoLedDriver driver;

    @Before
    public void setUp() {
        now = 10_000;
        targets.clear();
        pending = null;
        pendingDelay = -1;
        frameNow = null;
        nextDue = -1;
        wanted = null;
        offset = -1;
        driver = new NeoLedDriver(
            () -> new ArrayList<>(targets),
            () -> now,
            (task, delayMs) -> {
                pending = delayMs < 0 ? null : task;
                pendingDelay = delayMs;
            },
            Runnable::run,
            new NeoLedDriver.Levels() {
                @Override public LevelFrame latest(long nowMs) { return frameNow; }
                @Override public long nextDue() { return nextDue; }
                @Override public void want(boolean on) { wanted = on; }
                @Override public void offset(long ms) { offset = ms; }
            });
    }

    private static NeoLedConfig shown(int left, int right) {
        return new NeoLedConfig(true, new int[] {left, right}, new int[] {0xFFFFFF, 0xFFFFFF},
            300, 100, NeoLedConfig.Music.OFF, 50, new int[] {0xFFFFFF, 0xFFFFFF});
    }

    private static NeoLedConfig music(NeoLedConfig.Music mode) {
        return new NeoLedConfig(true, new int[] {0x000010, 0x000010}, new int[] {0xFFFFFF, 0xFFFFFF},
            300, 100, mode, 50, new int[] {0xFFFFFF, 0xFFFFFF});
    }

    /** Runs the scheduled update after its delay. */
    private void runPending() {
        Runnable r = pending;
        assertNotNull("an update is scheduled", r);
        now += pendingDelay;
        pending = null;
        r.run();
    }

    @Test
    public void a_config_writes_each_led_of_each_neo_once() {
        FakeNeo a = new FakeNeo("A");
        FakeNeo b = new FakeNeo("B");
        targets.add(a);
        targets.add(b);
        driver.setConfig(shown(0x112233, 0));
        assertEquals(List.of("0=112233", "1=000000"), a.writes);
        assertEquals(List.of("0=112233", "1=000000"), b.writes);
    }

    @Test
    public void an_unchanged_colour_is_not_written_again() {
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        driver.setConfig(shown(0x112233, 0));
        now += 1000;
        driver.setConfig(shown(0x112233, 0x445566));
        assertEquals(List.of("0=112233", "1=000000", "1=445566"), a.writes);
    }

    @Test
    public void a_neo_plugged_later_gets_every_colour() {
        driver.setConfig(shown(0x112233, 0x445566));
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        driver.refresh();
        assertEquals(List.of("0=112233", "1=445566"), a.writes);
    }

    @Test
    public void a_neo_plugged_back_gets_every_colour_again() {
        // A replugged Neo starts dark under the same serial, with no
        // update while it was away to forget what it showed.
        targets.add(new FakeNeo("A"));
        driver.setConfig(shown(0x112233, 0x445566));
        targets.clear();
        FakeNeo back = new FakeNeo("A");
        targets.add(back);
        now += 1000;
        driver.connected("A");
        assertEquals(List.of("0=112233", "1=445566"), back.writes);
    }

    @Test
    public void a_flash_lights_its_led_then_the_idle_colour_comes_back() {
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        driver.setConfig(shown(0x000010, 0x000010));
        now += 1000;
        driver.flash(1);
        assertEquals("1=ffffff", a.writes.get(a.writes.size() - 1));
        assertEquals(300, pendingDelay);
        runPending();
        assertEquals("1=000010", a.writes.get(a.writes.size() - 1));
        assertNull(pending);
    }

    @Test
    public void a_flash_is_pure_white_at_full_brightness_then_the_capped_glow_comes_back() {
        // As the page sends it: a pink glow, a white flash, a 10 % cap.
        int pink = 0xBE185D;
        int glow = 0x39071C;
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        driver.setConfig(new NeoLedConfig(true, new int[] {glow, glow}, new int[] {0xFFFFFF, 0xFFFFFF},
            300, 10, NeoLedConfig.Music.OFF, 50, new int[] {pink, pink}));
        assertEquals(List.of("0=060103", "1=060103"), a.writes);
        now += 1000;
        driver.flash(0);
        assertEquals("0=ffffff", a.writes.get(a.writes.size() - 1));
        runPending();
        assertEquals("0=060103", a.writes.get(a.writes.size() - 1));
    }

    @Test
    public void writes_to_one_neo_are_at_least_50_ms_apart() {
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        driver.setConfig(shown(0x000001, 0));
        now += 10;
        driver.setConfig(shown(0x000002, 0));
        assertEquals(List.of("0=000001", "1=000000"), a.writes);
        assertEquals(40, pendingDelay);
        runPending();
        assertEquals(List.of("0=000001", "1=000000", "0=000002"), a.writes);
    }

    @Test
    public void a_failed_write_is_tried_again_at_the_next_update() {
        FakeNeo a = new FakeNeo("A");
        a.failing = true;
        targets.add(a);
        driver.setConfig(shown(0x000001, 0));
        assertTrue(a.writes.isEmpty());
        a.failing = false;
        now += 1000;
        driver.refresh();
        assertEquals(List.of("0=000001", "1=000000"), a.writes);
    }

    @Test
    public void a_failing_neo_is_tried_less_and_less_often() {
        FakeNeo a = new FakeNeo("A");
        a.failing = true;
        targets.add(a);
        driver.setConfig(shown(0x000001, 0x000001));
        assertEquals(1, a.tries);
        long[] delays = {100, 200, 400, 800, 1600, 3200, 5000, 5000};
        for (int i = 0; i < delays.length; i++) {
            assertEquals(delays[i], pendingDelay);
            runPending();
            assertEquals(i + 2, a.tries);
        }
        a.failing = false;
        runPending();
        assertEquals(List.of("0=000001", "1=000001"), a.writes);
        assertNull(pending);
    }

    @Test
    public void a_failing_neo_is_not_retried_at_every_music_tick() {
        FakeNeo a = new FakeNeo("A");
        a.failing = true;
        targets.add(a);
        frameNow = new LevelFrame(0.1f, 0.1f, 0.1f, 0.5f, now);
        driver.setConfig(music(NeoLedConfig.Music.LEVEL));
        assertEquals(1, a.tries);
        runPending();
        assertEquals(NeoLedDriver.MUSIC_TICK_MS, pendingDelay);
        assertEquals(1, a.tries);
        runPending();
        assertEquals(2, a.tries);
    }

    @Test
    public void a_write_that_goes_through_ends_the_back_off() {
        FakeNeo a = new FakeNeo("A");
        a.failing = true;
        targets.add(a);
        driver.setConfig(shown(0x000001, 0));
        runPending();
        a.failing = false;
        runPending();
        assertEquals(List.of("0=000001", "1=000000"), a.writes);
        a.failing = true;
        now += 1000;
        driver.setConfig(shown(0x000002, 0));
        assertEquals(100, pendingDelay);
    }

    @Test
    public void hidden_leds_go_black_once_and_nothing_more_is_scheduled() {
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        driver.setConfig(shown(0x000001, 0x000001));
        now += 1000;
        driver.setConfig(NeoLedConfig.OFF);
        assertEquals(List.of("0=000001", "1=000001", "0=000000", "1=000000"), a.writes);
        assertNull(pending);
    }

    @Test
    public void a_flash_out_of_range_changes_nothing() {
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        driver.setConfig(shown(0, 0));
        driver.flash(2);
        driver.flash(-1);
        assertEquals(2, a.writes.size());
        assertNull(pending);
    }

    @Test
    public void frames_are_wanted_only_with_the_music_shown_on_a_neo() {
        driver.setConfig(music(NeoLedConfig.Music.SPECTRUM));
        assertEquals(Boolean.FALSE, wanted);
        targets.add(new FakeNeo("A"));
        driver.refresh();
        assertEquals(Boolean.TRUE, wanted);
        driver.setConfig(shown(0, 0));
        assertEquals(Boolean.FALSE, wanted);
        driver.setConfig(music(NeoLedConfig.Music.LEVEL));
        assertEquals(Boolean.TRUE, wanted);
        driver.setConfig(NeoLedConfig.OFF);
        assertEquals(Boolean.FALSE, wanted);
    }

    @Test
    public void while_frames_come_the_music_colours_are_written_every_tick() {
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        frameNow = new LevelFrame(0.1f, 0.1f, 0.1f, 0.5f, now);
        driver.setConfig(music(NeoLedConfig.Music.LEVEL));
        assertEquals(NeoLedDriver.MUSIC_TICK_MS, pendingDelay);
        assertEquals("1=ffffff", a.writes.get(1));
        frameNow = new LevelFrame(0, 0, 0, 0, now);
        runPending();
        runPending();
        runPending();
        assertEquals("1=000000", a.writes.get(a.writes.size() - 1));
        assertEquals(NeoLedDriver.MUSIC_TICK_MS, pendingDelay);
    }

    @Test
    public void with_no_frame_the_glow_shows_and_nothing_ticks() {
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        driver.setConfig(music(NeoLedConfig.Music.SPECTRUM));
        assertEquals(List.of("0=000010", "1=000010"), a.writes);
        assertNull(pending);
    }

    @Test
    public void a_frame_queued_but_not_due_wakes_the_driver_when_it_is() {
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        nextDue = now + 200;
        driver.setConfig(music(NeoLedConfig.Music.SPECTRUM));
        assertEquals(200, pendingDelay);
    }

    @Test
    public void the_music_comes_back_after_a_flush_without_a_quiet_spell() {
        // The real PlaybackLevels, its listener refreshing the driver as
        // NeoLedThread wires it: a seek flushes the queue, the tick that
        // finds no frame goes idle, the new frames wake it.
        PlaybackLevels levels = new PlaybackLevels();
        NeoLedDriver d = new NeoLedDriver(
            () -> new ArrayList<>(targets),
            () -> now,
            (task, delayMs) -> {
                pending = delayMs < 0 ? null : task;
                pendingDelay = delayMs;
            },
            Runnable::run,
            new NeoLedDriver.Levels() {
                @Override public LevelFrame latest(long nowMs) { return levels.latest(nowMs); }
                @Override public long nextDue() { return levels.nextDue(); }
                @Override public void want(boolean on) { levels.want(on); }
                @Override public void offset(long ms) { levels.setOffsetMs(ms); }
            });
        levels.setListener(d::refresh);
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        d.setConfig(music(NeoLedConfig.Music.LEVEL));
        now += 1000;
        levels.publish(new LevelFrame(0.1f, 0.1f, 0.1f, 0.5f, now), now);
        assertEquals("1=ffffff", a.writes.get(a.writes.size() - 1));
        levels.clear();
        runPending();
        assertEquals("1=000010", a.writes.get(a.writes.size() - 1));
        assertNull(pending);
        now += 100;
        levels.publish(new LevelFrame(0.1f, 0.1f, 0.1f, 0.5f, now), now);
        assertEquals("1=ffffff", a.writes.get(a.writes.size() - 1));
        assertEquals(NeoLedDriver.MUSIC_TICK_MS, pendingDelay);
    }

    /** A music config with the light/sound offset offsetMs. */
    private static NeoLedConfig offsetBy(int offsetMs) {
        return new NeoLedConfig(true, new int[] {0, 0}, new int[] {0xFFFFFF, 0xFFFFFF},
            300, 100, NeoLedConfig.Music.SPECTRUM, 50, new int[] {0xFFFFFF, 0xFFFFFF},
            new int[] {0, 0}, false, offsetMs);
    }

    @Test
    public void a_config_gives_the_analysis_its_light_sound_offset() {
        driver.setConfig(offsetBy(275));
        assertEquals(275, offset);
        driver.setConfig(offsetBy(0));
        assertEquals(0, offset);
    }

    @Test
    public void a_config_reads_the_offset_within_0_and_400_ms_the_default_150() {
        assertEquals(0, offsetBy(-25).offsetMs);
        assertEquals(400, offsetBy(1000).offsetMs);
        assertEquals(150, music(NeoLedConfig.Music.SPECTRUM).offsetMs);
        assertEquals(150, NeoLedConfig.OFF.offsetMs);
    }

    /** A config whose glow follows the queue: the page's own glow, idle, then glow. */
    private static NeoLedConfig followsQueue(int idle) {
        return new NeoLedConfig(true, new int[] {idle, idle}, new int[] {0xFFFFFF, 0xFFFFFF},
            300, 100, NeoLedConfig.Music.OFF, 50, new int[] {0xFFFFFF, 0xFFFFFF},
            new int[] {0x303030, 0x303030}, true);
    }

    @Test
    public void the_queue_read_natively_sets_the_glow_until_it_is_dropped() {
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        driver.setConfig(followsQueue(0x111111));
        now += 1000;
        driver.setUsable(new boolean[] {false, true});
        now += 1000;
        driver.setUsable(new boolean[] {true, false});
        now += 1000;
        driver.setUsable(null);
        assertEquals(List.of("0=111111", "1=111111", "0=000000", "1=303030",
            "0=303030", "1=000000", "0=111111", "1=111111"), a.writes);
    }

    @Test
    public void a_flash_shows_over_the_glow_read_natively() {
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        driver.setConfig(followsQueue(0));
        driver.setUsable(new boolean[] {false, false});
        now += 1000;
        driver.flash(1);
        assertEquals("1=ffffff", a.writes.get(a.writes.size() - 1));
        runPending();
        assertEquals("1=000000", a.writes.get(a.writes.size() - 1));
    }

    @Test
    public void a_flash_of_zero_length_never_shows() {
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        driver.setConfig(new NeoLedConfig(true, new int[] {0x111111, 0x111111}, new int[] {0xFFFFFF, 0xFFFFFF},
            0, 100, NeoLedConfig.Music.OFF, 50, new int[] {0xFFFFFF, 0xFFFFFF}));
        now += 1000;
        driver.flash(0);
        assertEquals(List.of("0=111111", "1=111111"), a.writes);
    }
}
