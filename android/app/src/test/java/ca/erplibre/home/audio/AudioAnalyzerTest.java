package ca.erplibre.home.audio;

import static org.junit.Assert.*;
import org.junit.Test;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.List;

/** Loudness and band energies of the playback PCM, from its samples alone. */
public class AudioAnalyzerTest {

    private static final int RATE = 44_100;

    /** seconds of a sine at hz and amplitude, 16-bit, channels interleaved. */
    private static ByteBuffer sine16(double hz, double amplitude, double seconds, int channels) {
        int n = (int) (RATE * seconds);
        ByteBuffer b = ByteBuffer.allocate(n * channels * 2).order(ByteOrder.nativeOrder());
        for (int i = 0; i < n; i++) {
            short v = (short) Math.round(amplitude * 32767 * Math.sin(2 * Math.PI * hz * i / RATE));
            for (int c = 0; c < channels; c++) b.putShort(v);
        }
        b.flip();
        return b;
    }

    private static ByteBuffer sineFloat(double hz, double amplitude, double seconds) {
        int n = (int) (RATE * seconds);
        ByteBuffer b = ByteBuffer.allocate(n * 4).order(ByteOrder.nativeOrder());
        for (int i = 0; i < n; i++) b.putFloat((float) (amplitude * Math.sin(2 * Math.PI * hz * i / RATE)));
        b.flip();
        return b;
    }

    @Test
    public void a_frame_comes_every_50_ms_of_audio() {
        AudioAnalyzer a = new AudioAnalyzer();
        a.configure(RATE, 2, AudioAnalyzer.PCM_16BIT);
        List<AudioAnalyzer.Frame> frames = a.feed(sine16(440, 0.5, 1.0, 2));
        assertEquals(20, frames.size());
        assertEquals(RATE / 20 - 1, frames.get(0).endSample);
        assertEquals(2 * RATE / 20 - 1, frames.get(1).endSample);
    }

    @Test
    public void frames_carry_over_from_one_buffer_to_the_next() {
        AudioAnalyzer a = new AudioAnalyzer();
        a.configure(RATE, 1, AudioAnalyzer.PCM_16BIT);
        assertEquals(0, a.feed(sine16(440, 0.5, 0.03, 1)).size());
        List<AudioAnalyzer.Frame> frames = a.feed(sine16(440, 0.5, 0.03, 1));
        assertEquals(1, frames.size());
        assertEquals(RATE / 20 - (int) (RATE * 0.03) - 1, frames.get(0).endSample);
    }

    @Test
    public void the_rms_of_a_sine_is_its_amplitude_over_root_2() {
        AudioAnalyzer a = new AudioAnalyzer();
        a.configure(RATE, 1, AudioAnalyzer.PCM_FLOAT);
        List<AudioAnalyzer.Frame> frames = a.feed(sineFloat(440, 0.8, 0.5));
        AudioAnalyzer.Frame last = frames.get(frames.size() - 1);
        assertEquals(0.8 / Math.sqrt(2), last.rms, 0.01);
    }

    @Test
    public void a_low_tone_fills_the_low_band_a_high_one_the_high_band() {
        AudioAnalyzer a = new AudioAnalyzer();
        a.configure(RATE, 1, AudioAnalyzer.PCM_16BIT);
        List<AudioAnalyzer.Frame> low = a.feed(sine16(110, 0.5, 0.5, 1));
        AudioAnalyzer.Frame l = low.get(low.size() - 1);
        assertTrue(l.low > 10 * l.mid && l.low > 10 * l.high);
        a.configure(RATE, 1, AudioAnalyzer.PCM_16BIT);
        List<AudioAnalyzer.Frame> mid = a.feed(sine16(800, 0.5, 0.5, 1));
        AudioAnalyzer.Frame m = mid.get(mid.size() - 1);
        assertTrue(m.mid > 10 * m.low && m.mid > 10 * m.high);
        a.configure(RATE, 1, AudioAnalyzer.PCM_16BIT);
        List<AudioAnalyzer.Frame> high = a.feed(sine16(6000, 0.5, 0.5, 1));
        AudioAnalyzer.Frame h = high.get(high.size() - 1);
        assertTrue(h.high > 10 * h.low && h.high > 10 * h.mid);
    }

    @Test
    public void silence_is_zero_everywhere() {
        AudioAnalyzer a = new AudioAnalyzer();
        a.configure(RATE, 2, AudioAnalyzer.PCM_16BIT);
        List<AudioAnalyzer.Frame> frames = a.feed(sine16(440, 0, 0.2, 2));
        AudioAnalyzer.Frame f = frames.get(frames.size() - 1);
        assertEquals(0, f.rms, 0);
        assertEquals(0, f.low + f.mid + f.high, 0);
    }

    @Test
    public void an_encoding_it_does_not_read_gives_no_frame() {
        AudioAnalyzer a = new AudioAnalyzer();
        a.configure(RATE, 2, AudioAnalyzer.UNSUPPORTED);
        assertTrue(a.feed(sine16(440, 0.5, 0.5, 2)).isEmpty());
        AudioAnalyzer b = new AudioAnalyzer();
        assertTrue(b.feed(sine16(440, 0.5, 0.5, 2)).isEmpty());
    }

    @Test
    public void feeding_leaves_the_buffer_where_it_was() {
        AudioAnalyzer a = new AudioAnalyzer();
        a.configure(RATE, 1, AudioAnalyzer.PCM_16BIT);
        ByteBuffer b = sine16(440, 0.5, 0.1, 1);
        int pos = b.position();
        a.feed(b);
        assertEquals(pos, b.position());
    }
}
