package ca.erplibre.home.streamdeck.leds;

import static org.junit.Assert.*;
import org.junit.Test;

/**
 * Which touch point's track change leads somewhere, read from the queue
 * as the page's neoLedUsable reads its snapshot: [previous, next].
 */
public class NeoLedUsableTest {

    @Test
    public void nothing_live_neither_side_is_usable() {
        assertArrayEquals(new boolean[] {false, false}, NeoLedUsable.of(false, 1, 3, false, "off"));
        assertArrayEquals(new boolean[] {false, false}, NeoLedUsable.of(true, 0, 0, false, "all"));
    }

    @Test
    public void a_queue_moves_back_past_its_first_track_and_on_before_its_last() {
        assertArrayEquals(new boolean[] {false, true}, NeoLedUsable.of(true, 0, 3, false, "off"));
        assertArrayEquals(new boolean[] {true, true}, NeoLedUsable.of(true, 1, 3, false, "off"));
        assertArrayEquals(new boolean[] {true, false}, NeoLedUsable.of(true, 2, 3, false, "one"));
        assertArrayEquals(new boolean[] {false, false}, NeoLedUsable.of(true, 0, 1, false, "off"));
    }

    @Test
    public void repeat_all_or_shuffle_over_several_tracks_leads_both_ways() {
        assertArrayEquals(new boolean[] {true, true}, NeoLedUsable.of(true, 0, 1, false, "all"));
        assertArrayEquals(new boolean[] {true, true}, NeoLedUsable.of(true, 2, 3, true, "off"));
        assertArrayEquals(new boolean[] {false, false}, NeoLedUsable.of(true, 0, 1, true, "off"));
        assertArrayEquals(new boolean[] {false, true}, NeoLedUsable.of(true, 0, 2, false, null));
    }
}
