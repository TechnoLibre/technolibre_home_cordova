package ca.erplibre.home.streamdeck.leds;

import static org.junit.Assert.*;
import org.junit.Test;

/** The colour each touch point LED shows, from the config, the flashes and the music. */
public class NeoLedMixTest {

    private static NeoLedConfig config(boolean shown, int idleL, int idleR, int brightness) {
        return new NeoLedConfig(shown, new int[] {idleL, idleR},
            new int[] {0xFF0000, 0x00FF00}, 300, brightness,
            NeoLedConfig.Music.OFF, 50, new int[] {0xFFFFFF, 0xFFFFFF});
    }

    @Test
    public void hidden_leds_are_black_whatever_flashes() {
        int[] c = NeoLedMix.colours(config(false, 0xFFFFFF, 0xFFFFFF, 100), new long[] {500, 500}, 0, null);
        assertArrayEquals(new int[] {0, 0}, c);
    }

    @Test
    public void shown_leds_show_their_idle_colour() {
        int[] c = NeoLedMix.colours(config(true, 0x102030, 0, 100), new long[] {0, 0}, 0, null);
        assertArrayEquals(new int[] {0x102030, 0}, c);
    }

    @Test
    public void a_flash_shows_its_colour_until_it_ends() {
        NeoLedConfig cfg = config(true, 0x000000, 0x0000FF, 100);
        long[] until = {0, 400};
        assertArrayEquals(new int[] {0, 0x00FF00}, NeoLedMix.colours(cfg, until, 399, null));
        assertArrayEquals(new int[] {0, 0x0000FF}, NeoLedMix.colours(cfg, until, 400, null));
    }

    @Test
    public void the_brightness_scales_every_channel() {
        int[] c = NeoLedMix.colours(config(true, 0xC86432, 0xFFFFFF, 50), new long[] {0, 0}, 0, null);
        assertArrayEquals(new int[] {0x643219, 0x808080}, c);
    }

    @Test
    public void the_music_replaces_the_glow_but_not_a_flash_and_is_scaled_too() {
        NeoLedConfig cfg = config(true, 0x111111, 0x111111, 50);
        int[] music = {0x0000FF, 0x00FFFF};
        assertArrayEquals(new int[] {0xFF0000, 0x008080}, NeoLedMix.colours(cfg, new long[] {1000, 0}, 10, music));
    }

    @Test
    public void a_white_flash_shows_at_full_over_the_capped_music_then_the_music_comes_back() {
        NeoLedConfig cfg = new NeoLedConfig(true, new int[] {0, 0}, new int[] {0xFFFFFF, 0xFFFFFF},
            300, 10, NeoLedConfig.Music.SPECTRUM, 50, new int[] {0xBE185D, 0xBE185D});
        int[] music = {0xFF8000, 0x0000FF};
        long[] until = {400, 0};
        assertArrayEquals(new int[] {0xFFFFFF, 0x00001A}, NeoLedMix.colours(cfg, until, 399, music));
        assertArrayEquals(new int[] {0x1A0D00, 0x00001A}, NeoLedMix.colours(cfg, until, 400, music));
    }

    @Test
    public void the_next_change_is_the_end_of_the_nearest_flash() {
        assertEquals(300, NeoLedMix.nextFlashEnd(new long[] {400, 300}, 100));
        assertEquals(400, NeoLedMix.nextFlashEnd(new long[] {400, 50}, 100));
        assertEquals(-1, NeoLedMix.nextFlashEnd(new long[] {50, 100}, 100));
    }

    @Test
    public void the_usable_sides_glow_when_the_glow_follows_them() {
        NeoLedConfig cfg = new NeoLedConfig(true, new int[] {0x111111, 0x222222},
            new int[] {0xFF0000, 0x00FF00}, 300, 100, NeoLedConfig.Music.OFF, 50,
            new int[] {0xFFFFFF, 0xFFFFFF}, new int[] {0x303030, 0x404040}, true);
        long[] none = {0, 0};
        // No reading of the queue: the page's own glow.
        assertArrayEquals(new int[] {0x111111, 0x222222}, NeoLedMix.colours(cfg, none, 0, null, null));
        assertArrayEquals(new int[] {0, 0x404040},
            NeoLedMix.colours(cfg, none, 0, null, new boolean[] {false, true}));
        assertArrayEquals(new int[] {0x303030, 0},
            NeoLedMix.colours(cfg, none, 0, null, new boolean[] {true, false}));
    }

    @Test
    public void a_glow_that_does_not_follow_the_queue_ignores_it() {
        NeoLedConfig cfg = new NeoLedConfig(true, new int[] {0x111111, 0x222222},
            new int[] {0xFF0000, 0x00FF00}, 300, 100, NeoLedConfig.Music.OFF, 50,
            new int[] {0xFFFFFF, 0xFFFFFF}, new int[] {0x303030, 0x404040}, false);
        assertArrayEquals(new int[] {0x111111, 0x222222},
            NeoLedMix.colours(cfg, new long[] {0, 0}, 0, null, new boolean[] {false, false}));
    }
}
