package ca.erplibre.home.streamdeck.leds;

import static org.junit.Assert.*;
import org.junit.Test;

/** The colour each touch point LED shows, from the config and the flashes. */
public class NeoLedMixTest {

    private static NeoLedConfig config(boolean shown, int idleL, int idleR, int brightness) {
        return new NeoLedConfig(shown, new int[] {idleL, idleR},
            new int[] {0xFF0000, 0x00FF00}, 300, brightness);
    }

    @Test
    public void hidden_leds_are_black_whatever_flashes() {
        int[] c = NeoLedMix.colours(config(false, 0xFFFFFF, 0xFFFFFF, 100), new long[] {500, 500}, 0);
        assertArrayEquals(new int[] {0, 0}, c);
    }

    @Test
    public void shown_leds_show_their_idle_colour() {
        int[] c = NeoLedMix.colours(config(true, 0x102030, 0, 100), new long[] {0, 0}, 0);
        assertArrayEquals(new int[] {0x102030, 0}, c);
    }

    @Test
    public void a_flash_shows_its_colour_until_it_ends() {
        NeoLedConfig cfg = config(true, 0x000000, 0x0000FF, 100);
        long[] until = {0, 400};
        assertArrayEquals(new int[] {0, 0x00FF00}, NeoLedMix.colours(cfg, until, 399));
        assertArrayEquals(new int[] {0, 0x0000FF}, NeoLedMix.colours(cfg, until, 400));
    }

    @Test
    public void the_brightness_scales_every_channel() {
        int[] c = NeoLedMix.colours(config(true, 0xC86432, 0xFFFFFF, 50), new long[] {0, 0}, 0);
        assertArrayEquals(new int[] {0x643219, 0x808080}, c);
    }

    @Test
    public void the_next_change_is_the_end_of_the_nearest_flash() {
        assertEquals(300, NeoLedMix.nextFlashEnd(new long[] {400, 300}, 100));
        assertEquals(400, NeoLedMix.nextFlashEnd(new long[] {400, 50}, 100));
        assertEquals(-1, NeoLedMix.nextFlashEnd(new long[] {50, 100}, 100));
    }
}
