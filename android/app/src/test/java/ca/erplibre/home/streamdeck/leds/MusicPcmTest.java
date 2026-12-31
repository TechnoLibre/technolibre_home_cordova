package ca.erplibre.home.streamdeck.leds;

import static org.junit.Assert.*;
import org.junit.Before;
import org.junit.Test;

import androidx.media3.common.C;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.List;
import java.util.function.DoubleUnaryOperator;

import ca.erplibre.home.audio.LevelFrame;
import ca.erplibre.home.audio.LevelsTee;
import ca.erplibre.home.audio.PlaybackLevels;

/**
 * The LEDs that 16-bit stereo PCM gives, through the whole native path:
 * LevelsTee (AudioAnalyzer's FFT bands), PlaybackLevels, NeoLedDriver
 * and MusicLeds, down to the colours written to a Neo. The signals mix
 * their bands at the levels music has, the treble far below the bass in
 * power per spectrum bin, where frames made up band by band hide it.
 */
public class MusicPcmTest {

    private static final int RATE = 44_100;
    /** Audio fed per buffer, as the audio sink writes it. */
    private static final int BUFFER_MS = 20;

    /** A Neo that keeps the colour of each LED as last written. */
    private static final class Neo implements NeoLedDriver.Target {
        final int[] shown = new int[2];
        @Override public String id() { return "neo"; }
        @Override public void write(int index, int rgb) { shown[index] = rgb; }
    }

    private long now;
    private PlaybackLevels levels;
    private LevelsTee tee;
    private Neo neo;
    private NeoLedDriver driver;

    @Before
    public void setUp() {
        now = 10_000;
        levels = new PlaybackLevels();
        tee = new LevelsTee(levels, () -> now);
        neo = new Neo();
        List<NeoLedDriver.Target> targets = new ArrayList<>();
        targets.add(neo);
        driver = new NeoLedDriver(
            () -> targets,
            () -> now,
            (task, delayMs) -> { },
            Runnable::run,
            new NeoLedDriver.Levels() {
                @Override public LevelFrame latest(long nowMs) { return levels.latest(nowMs); }
                @Override public long nextDue() { return levels.nextDue(); }
                @Override public void want(boolean on) { levels.want(on); }
                @Override public void offset(long ms) { levels.setOffsetMs(ms); }
            });
        tee.flush(RATE, 2, C.ENCODING_PCM_16BIT);
    }

    private static NeoLedConfig music(NeoLedConfig.Music mode) {
        return new NeoLedConfig(true, new int[] {0, 0}, new int[] {0xFFFFFF, 0xFFFFFF},
            300, 100, mode, 50, new int[] {0xBE185D, 0x1D4ED8});
    }

    private static int r(int rgb) { return (rgb >> 16) & 0xFF; }
    private static int g(int rgb) { return (rgb >> 8) & 0xFF; }
    private static int b(int rgb) { return rgb & 0xFF; }
    private static int max(int rgb) { return Math.max(r(rgb), Math.max(g(rgb), b(rgb))); }

    private static double sine(double hz, double t) {
        return Math.sin(2 * Math.PI * hz * t);
    }

    /**
     * Plays seconds of signal (t in seconds to a sample in -1..1, both
     * channels) under mode, a buffer every BUFFER_MS with the driver
     * refreshed after each; returns the colours [left, right] the Neo
     * shows after each buffer.
     */
    private List<int[]> play(NeoLedConfig.Music mode, double seconds, DoubleUnaryOperator signal) {
        driver.setConfig(music(mode));
        int perBuffer = RATE * BUFFER_MS / 1000;
        List<int[]> shown = new ArrayList<>();
        int buffers = (int) Math.round(seconds * 1000 / BUFFER_MS);
        for (int n = 0; n < buffers; n++) {
            ByteBuffer pcm = ByteBuffer.allocate(perBuffer * 4).order(ByteOrder.nativeOrder());
            for (int i = 0; i < perBuffer; i++) {
                double t = (double) (n * perBuffer + i) / RATE;
                short v = (short) Math.round(Math.max(-1, Math.min(1, signal.applyAsDouble(t))) * 32767);
                pcm.putShort(v).putShort(v);
            }
            pcm.flip();
            tee.handleBuffer(pcm);
            now += BUFFER_MS;
            driver.refresh();
            shown.add(neo.shown.clone());
        }
        return shown;
    }

    /** The colours shown from second from on, of a play at BUFFER_MS a buffer. */
    private static List<int[]> after(List<int[]> shown, double from) {
        return shown.subList((int) Math.round(from * 1000 / BUFFER_MS), shown.size());
    }

    /** The share of colours whose LED side is lit. */
    private static double litShare(List<int[]> shown, int side) {
        int lit = 0;
        for (int[] c : shown) if (c[side] != 0) lit++;
        return (double) lit / shown.size();
    }

    @Test
    public void split_bass_only_lights_the_left_led_orange_and_leaves_the_right_dark() {
        List<int[]> shown = play(NeoLedConfig.Music.SPLIT, 2, t -> 0.5 * sine(80, t));
        for (int[] c : after(shown, 1)) {
            assertTrue(Integer.toHexString(c[0]), r(c[0]) > 200 && r(c[0]) > g(c[0]) && g(c[0]) > b(c[0]));
            assertEquals(Integer.toHexString(c[1]), 0, c[1]);
        }
    }

    @Test
    public void split_treble_only_lights_the_right_led_blue_and_leaves_the_left_dark() {
        List<int[]> shown = play(NeoLedConfig.Music.SPLIT, 2, t -> 0.5 * sine(6000, t));
        for (int[] c : after(shown, 1)) {
            assertEquals(Integer.toHexString(c[0]), 0, c[0]);
            assertTrue(Integer.toHexString(c[1]), b(c[1]) > 200 && b(c[1]) > g(c[1]) && r(c[1]) == 0);
        }
    }

    @Test
    public void split_lights_the_treble_of_a_song_far_below_its_bass() {
        // A 5 kHz tone at -26 dBFS over a bass at -8 dBFS: plainly heard,
        // yet its power per spectrum bin is 1e-4 of the bass's.
        List<int[]> shown = play(NeoLedConfig.Music.SPLIT, 2,
            t -> 0.4 * sine(80, t) + 0.05 * sine(5000, t));
        for (int[] c : after(shown, 1)) {
            assertTrue(Integer.toHexString(c[0]), r(c[0]) > 200);
            assertTrue(Integer.toHexString(c[1]), b(c[1]) > 200);
        }
    }

    @Test
    public void split_lights_a_bass_10_db_below_its_loudest() {
        // The bass every other half second at a third of its amplitude:
        // as dim as SPECTRUM shows a passage 10 dB below the loudest, not black.
        List<int[]> shown = play(NeoLedConfig.Music.SPLIT, 3,
            t -> ((int) (t * 2) % 2 == 0 ? 0.45 : 0.15) * sine(80, t));
        int quietest = 255;
        for (int[] c : after(shown, 1)) quietest = Math.min(quietest, r(c[0]));
        assertTrue("quietest left red " + quietest, quietest >= 16);
    }

    @Test
    public void spectrum_gives_bass_and_treble_hues_on_opposite_sides() {
        for (int[] c : after(play(NeoLedConfig.Music.SPECTRUM, 2, t -> 0.5 * sine(80, t)), 1)) {
            assertTrue(Integer.toHexString(c[0]), r(c[0]) > 200 && r(c[0]) > 2 * g(c[0]) && b(c[0]) == 0);
            assertEquals(c[0], c[1]);
        }
        setUp();
        for (int[] c : after(play(NeoLedConfig.Music.SPECTRUM, 2, t -> 0.5 * sine(6000, t)), 1)) {
            assertTrue(Integer.toHexString(c[0]), b(c[0]) > 200 && b(c[0]) > r(c[0]) && g(c[0]) == 0);
        }
    }

    @Test
    public void spectrum_turns_from_the_bass_towards_the_treble_as_the_treble_rises() {
        // The same bass at -8 dBFS under a 5 kHz tone at -26 dBFS, red, then
        // at -8 dBFS too: as much power in the treble as in the bass, green.
        int[] quiet = after(play(NeoLedConfig.Music.SPECTRUM, 2,
            t -> 0.4 * sine(80, t) + 0.05 * sine(5000, t)), 1).get(0);
        setUp();
        int[] loud = after(play(NeoLedConfig.Music.SPECTRUM, 2,
            t -> 0.4 * sine(80, t) + 0.4 * sine(5000, t)), 1).get(0);
        assertTrue(Integer.toHexString(quiet[0]), r(quiet[0]) == 255 && b(quiet[0]) == 0);
        assertTrue(Integer.toHexString(loud[0]), g(loud[0]) == 255 && r(loud[0]) < 64);
    }

    /** A beat: a 60 Hz kick every half second, a 500 Hz tone, a 5 kHz hat between kicks. */
    private static double song(double t) {
        double beat = t % 0.5;
        double offBeat = (t + 0.25) % 0.5;
        return 0.5 * Math.exp(-beat * 10) * sine(60, t)
            + 0.08 * sine(500, t)
            + 0.03 * Math.exp(-offBeat * 10) * sine(5000, t);
    }

    @Test
    public void every_music_mode_lights_both_leds_on_a_song_and_moves_with_it() {
        for (NeoLedConfig.Music mode : new NeoLedConfig.Music[] {
                NeoLedConfig.Music.SPECTRUM, NeoLedConfig.Music.SPLIT,
                NeoLedConfig.Music.PULSE, NeoLedConfig.Music.LEVEL}) {
            setUp();
            List<int[]> shown = after(play(mode, 4, MusicPcmTest::song), 1);
            for (int side = 0; side < 2; side++) {
                // The kick fades to -43 dB by the next one: lit a third of the time at least.
                assertTrue(mode + " side " + side + " lit " + litShare(shown, side), litShare(shown, side) > 0.3);
                int lo = 255, hi = 0;
                for (int[] c : shown) {
                    lo = Math.min(lo, max(c[side]));
                    hi = Math.max(hi, max(c[side]));
                }
                assertTrue(mode + " side " + side + " brightest " + hi, hi > 150);
                assertTrue(mode + " side " + side + " moves " + lo + ".." + hi, hi - lo > 50);
            }
        }
    }
}
