package ca.erplibre.home.streamdeck.leds;

import static org.junit.Assert.*;
import org.junit.Test;

import ca.erplibre.home.audio.LevelFrame;

/** The LED colours the music gives, frame after frame. */
public class MusicLedsTest {

    private static final int[] PINK = {0xBE185D, 0xBE185D};

    private static LevelFrame f(float low, float mid, float high, float rms) {
        return new LevelFrame(low, mid, high, rms, 0);
    }

    private static int r(int rgb) { return (rgb >> 16) & 0xFF; }
    private static int g(int rgb) { return (rgb >> 8) & 0xFF; }
    private static int b(int rgb) { return rgb & 0xFF; }
    private static int max(int rgb) { return Math.max(r(rgb), Math.max(g(rgb), b(rgb))); }

    /** Feeds frame n times, returning the last colours. */
    private static int[] feed(MusicLeds m, LevelFrame frame, int n, NeoLedConfig.Music mode, int sensitivity) {
        int[] out = null;
        for (int i = 0; i < n; i++) out = m.colours(frame, mode, sensitivity, PINK);
        return out;
    }

    @Test
    public void silence_is_black_in_every_mode() {
        for (NeoLedConfig.Music mode : new NeoLedConfig.Music[] {
                NeoLedConfig.Music.SPECTRUM, NeoLedConfig.Music.SPLIT,
                NeoLedConfig.Music.PULSE, NeoLedConfig.Music.LEVEL}) {
            MusicLeds m = new MusicLeds();
            assertArrayEquals(mode.name(), new int[] {0, 0}, feed(m, f(0, 0, 0, 0), 20, mode, 50));
        }
    }

    @Test
    public void spectrum_bass_is_red_and_treble_is_blue() {
        // Steady frames: each band sits at its own peak, the others 20 to
        // 40 dB down per bin, so the hue can only come from their balance.
        MusicLeds bass = new MusicLeds();
        int[] c = feed(bass, f(0.1f, 1e-4f, 1e-5f, 0.3f), 40, NeoLedConfig.Music.SPECTRUM, 50);
        assertTrue(Integer.toHexString(c[0]), r(c[0]) > 2 * g(c[0]) && b(c[0]) == 0 && r(c[0]) > 200);
        assertEquals(c[0], c[1]);
        MusicLeds mid = new MusicLeds();
        c = feed(mid, f(1e-4f, 0.1f, 1e-4f, 0.3f), 40, NeoLedConfig.Music.SPECTRUM, 50);
        assertTrue(Integer.toHexString(c[0]), g(c[0]) > 200 && g(c[0]) > r(c[0]) && g(c[0]) > b(c[0]));
        MusicLeds treble = new MusicLeds();
        c = feed(treble, f(1e-3f, 1e-3f, 0.1f, 0.3f), 40, NeoLedConfig.Music.SPECTRUM, 50);
        assertTrue(Integer.toHexString(c[0]), b(c[0]) > 200 && b(c[0]) > 2 * g(c[0]) && b(c[0]) > r(c[0]));
    }

    @Test
    public void pulse_takes_the_hue_of_the_balance() {
        MusicLeds m = new MusicLeds();
        feed(m, f(1e-3f, 1e-3f, 0.01f, 0.1f), 20, NeoLedConfig.Music.PULSE, 50);
        int hit = m.colours(f(0.2f, 1e-3f, 1e-4f, 0.3f), NeoLedConfig.Music.PULSE, 50, PINK)[0];
        assertTrue(Integer.toHexString(hit), r(hit) > 200 && b(hit) == 0);
    }

    @Test
    public void a_louder_passage_is_brighter_than_a_quiet_one_after_it() {
        MusicLeds m = new MusicLeds();
        int loud = max(feed(m, f(0.1f, 0.1f, 0.1f, 0.5f), 10, NeoLedConfig.Music.LEVEL, 50)[0]);
        int quiet = max(feed(m, f(0.01f, 0.01f, 0.01f, 0.05f), 20, NeoLedConfig.Music.LEVEL, 50)[0]);
        assertTrue(loud + " > " + quiet, loud > quiet);
    }

    @Test
    public void level_keeps_the_base_colour() {
        MusicLeds m = new MusicLeds();
        int[] c = feed(m, f(0.1f, 0.1f, 0.1f, 0.5f), 10, NeoLedConfig.Music.LEVEL, 50);
        assertEquals(0xBE, r(c[0]));
        assertEquals(0x18, g(c[0]));
        assertEquals(0x5D, b(c[0]));
    }

    @Test
    public void split_puts_the_bass_on_the_left_and_the_treble_on_the_right() {
        MusicLeds m = new MusicLeds();
        feed(m, f(0.1f, 0.1f, 0.1f, 0.3f), 10, NeoLedConfig.Music.SPLIT, 50);
        int[] c = feed(m, f(0.1f, 0.1f, 0.0001f, 0.3f), 3, NeoLedConfig.Music.SPLIT, 50);
        assertTrue(max(c[0]) > 4 * max(c[1]));
        MusicLeds n = new MusicLeds();
        feed(n, f(0.1f, 0.1f, 0.1f, 0.3f), 10, NeoLedConfig.Music.SPLIT, 50);
        c = feed(n, f(0.0001f, 0.1f, 0.1f, 0.3f), 3, NeoLedConfig.Music.SPLIT, 50);
        assertTrue(max(c[1]) > 4 * max(c[0]));
    }

    @Test
    public void pulse_lights_on_a_bass_hit_then_fades() {
        MusicLeds m = new MusicLeds();
        LevelFrame calm = f(0.01f, 0.01f, 0.01f, 0.1f);
        int before = max(feed(m, calm, 20, NeoLedConfig.Music.PULSE, 50)[0]);
        int hit = max(m.colours(f(0.2f, 0.01f, 0.01f, 0.3f), NeoLedConfig.Music.PULSE, 50, PINK)[0]);
        int after = max(feed(m, calm, 6, NeoLedConfig.Music.PULSE, 50)[0]);
        assertTrue(hit + " > " + before, hit > 200 && hit > before + 100);
        assertTrue(after + " < " + hit, after < hit / 2);
    }

    @Test
    public void a_higher_sensitivity_lights_a_quiet_passage_more() {
        MusicLeds low = new MusicLeds();
        MusicLeds high = new MusicLeds();
        LevelFrame loud = f(0.1f, 0.1f, 0.1f, 0.5f);
        LevelFrame quiet = f(0.02f, 0.02f, 0.02f, 0.1f);
        feed(low, loud, 10, NeoLedConfig.Music.LEVEL, 10);
        feed(high, loud, 10, NeoLedConfig.Music.LEVEL, 90);
        int a = max(feed(low, quiet, 20, NeoLedConfig.Music.LEVEL, 10)[0]);
        int b = max(feed(high, quiet, 20, NeoLedConfig.Music.LEVEL, 90)[0]);
        assertTrue(b + " > " + a, b > a);
    }

    @Test
    public void colours_move_in_steps_so_a_steady_song_rewrites_little() {
        MusicLeds m = new MusicLeds();
        int[] c = feed(m, f(0.1f, 0.05f, 0.02f, 0.4f), 30, NeoLedConfig.Music.SPECTRUM, 50);
        assertTrue(r(c[0]) % MusicLeds.STEP == 0 || r(c[0]) == 255);
        assertArrayEquals(c, m.colours(f(0.1f, 0.05f, 0.02f, 0.4f), NeoLedConfig.Music.SPECTRUM, 50, PINK));
    }
}
