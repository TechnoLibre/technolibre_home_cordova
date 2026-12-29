package ca.erplibre.home.streamdeck.leds;

import static org.junit.Assert.*;
import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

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
    private Runnable pending;
    private long pendingDelay = -1;
    private NeoLedDriver driver;

    @Before
    public void setUp() {
        now = 10_000;
        targets.clear();
        pending = null;
        pendingDelay = -1;
        driver = new NeoLedDriver(
            () -> new ArrayList<>(targets),
            () -> now,
            (task, delayMs) -> {
                pending = delayMs < 0 ? null : task;
                pendingDelay = delayMs;
            },
            Runnable::run);
    }

    private static NeoLedConfig shown(int left, int right) {
        return new NeoLedConfig(true, new int[] {left, right}, new int[] {0xFFFFFF, 0xFFFFFF},
            300, 100);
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
        int glow = 0x39071C;
        FakeNeo a = new FakeNeo("A");
        targets.add(a);
        driver.setConfig(new NeoLedConfig(true, new int[] {glow, glow}, new int[] {0xFFFFFF, 0xFFFFFF},
            300, 10));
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
}
