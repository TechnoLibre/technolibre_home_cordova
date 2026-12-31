package ca.erplibre.home.streamdeck.leds;

import ca.erplibre.home.audio.LevelFrame;

/**
 * The colours the music gives the two LEDs, one playback frame after
 * another; free of Android types so JUnit covers it. Each measure (the
 * loudness and the three bands) is read against its own recent peak,
 * which follows a loud passage at once and decays by PEAK_DECAY a frame,
 * so a quiet song lights as much as a loud one. The bands are powers
 * (LevelFrame): a band reads as the square root of its ratio, an
 * amplitude ratio like the loudness's, so a bass 10 dB down reads as
 * bright as a passage 10 dB down. Music puts far less power per spectrum
 * bin in the treble than in the bass, a thousandth of it or less, so a
 * band's peak is floored only where noise lives: at BAND_NOISE, above the
 * quantisation noise of 16-bit PCM, and at BAND_FLOOR of the strongest
 * band's peak. sensitivity (0 to 100) multiplies each ratio by 1/4 to 4.
 * The hue reads the bands against one another instead, each band's mean
 * power times the spectrum bins it spans (LOW_BINS, MID_BINS, HIGH_BINS):
 * its whole power, of which music spread evenly over the octaves gives
 * the three bands about equal shares. Read against its own peak, every
 * band of a steady passage reads about 1 and the hue would stay green.
 * A light rises at once and falls by RELEASE a frame, its brightness
 * squared for the eye; below SILENCE the LEDs are black at once.
 *
 *   SPECTRUM  both LEDs one colour: the spectrum's balance as a hue, red
 *             for bass, through green, to blue and violet for treble;
 *             brightness from the loudness.
 *   SPLIT     the left LED the bass, orange, the right one the treble,
 *             blue, each as bright as its band.
 *   PULSE     a flash on each bass hit (the bass above BEAT_RATIO times
 *             its recent mean, BEAT_GAP_FRAMES apart at least), in the
 *             spectrum's hue, fading by PULSE_DECAY a frame.
 *   LEVEL     each LED in its base colour, brightness from the loudness.
 *
 * Channels move in steps of STEP, and LEVEL's brightness in steps of
 * 5 %, so a steady passage rewrites nothing.
 */
final class MusicLeds {

    static final double PEAK_DECAY = 0.995;
    static final double RELEASE = 0.6;
    static final double SILENCE = 0.001;
    static final double BEAT_RATIO = 1.5;
    static final int BEAT_GAP_FRAMES = 4;
    static final double PULSE_DECAY = 0.7;
    static final int STEP = 8;
    /** The smallest peak the loudness is read against: below it is noise. */
    private static final double FLOOR = 1e-6;
    /** The smallest peak a band is read against, in power per bin: 16-bit
     *  quantisation noise gives about 3e-14 per bin, which reads black. */
    static final double BAND_NOISE = 1e-11;
    /** The share of the strongest band's peak under which no band's peak
     *  falls: 50 dB down, under the treble music carries. */
    static final double BAND_FLOOR = 1e-5;
    /** The spectrum bins each band spans in AudioAnalyzer's 1024-point
     *  FFT at 44.1 and 48 kHz: below 250 Hz, up to 2 kHz, above. */
    static final int LOW_BINS = 4, MID_BINS = 40, HIGH_BINS = 468;

    private double peakRms, peakLow, peakMid, peakHigh;
    private double level, low, high, pulse;
    private double bassMean;
    private int sinceBeat = BEAT_GAP_FRAMES;

    /** The colours [left, right] for frame f; base holds each LED's colour for LEVEL. */
    int[] colours(LevelFrame f, NeoLedConfig.Music mode, int sensitivity, int[] base) {
        double gain = Math.pow(2, (Math.max(0, Math.min(100, sensitivity)) - 50) / 25.0);
        peakRms = Math.max(f.rms, Math.max(FLOOR, peakRms * PEAK_DECAY));
        peakLow = Math.max(f.low, Math.max(BAND_NOISE, peakLow * PEAK_DECAY));
        peakMid = Math.max(f.mid, Math.max(BAND_NOISE, peakMid * PEAK_DECAY));
        peakHigh = Math.max(f.high, Math.max(BAND_NOISE, peakHigh * PEAK_DECAY));
        double bandFloor = BAND_FLOOR * Math.max(peakLow, Math.max(peakMid, peakHigh));
        peakLow = Math.max(peakLow, bandFloor);
        peakMid = Math.max(peakMid, bandFloor);
        peakHigh = Math.max(peakHigh, bandFloor);
        double nLow = Math.sqrt(f.low / peakLow);
        double nMid = Math.sqrt(f.mid / peakMid);
        double nHigh = Math.sqrt(f.high / peakHigh);
        boolean beat = f.low > BEAT_RATIO * bassMean && f.low > BAND_NOISE && sinceBeat >= BEAT_GAP_FRAMES;
        bassMean = bassMean == 0 ? f.low : bassMean * 0.9 + f.low * 0.1;
        sinceBeat = beat ? 0 : sinceBeat + 1;
        if (f.rms < SILENCE) {
            level = low = high = pulse = 0;
            return new int[] {0, 0};
        }
        level = Math.max(clamp(f.rms / peakRms * gain), level * RELEASE);
        low = Math.max(clamp(nLow * gain), low * RELEASE);
        high = Math.max(clamp(nHigh * gain), high * RELEASE);
        pulse = beat ? 1 : pulse * PULSE_DECAY;
        double hue = hueOf(f.low * LOW_BINS, f.mid * MID_BINS, f.high * HIGH_BINS);
        switch (mode) {
            case SPECTRUM: {
                int c = hsv(hue, eye(level));
                return new int[] {c, c};
            }
            case SPLIT:
                return new int[] {hsv(25, eye(low)), hsv(220, eye(high))};
            case PULSE: {
                int c = hsv(hue, pulse);
                return new int[] {c, c};
            }
            case LEVEL: {
                int percent = (int) Math.round(eye(level) * 20) * 5;
                return new int[] {NeoLedMix.scale(base[0], percent), NeoLedMix.scale(base[1], percent)};
            }
            default:
                return new int[] {0, 0};
        }
    }

    /** The hue of the bands' powers: 0 (red) all bass, 135 (green) even, 270 (violet) all treble. */
    private static double hueOf(double low, double mid, double high) {
        double sum = low + mid + high;
        if (sum <= 0) return 0;
        return 270 * (0.5 * mid + high) / sum;
    }

    private static double clamp(double v) {
        return Math.max(0, Math.min(1, v));
    }

    /** Brightness as the eye sees it. */
    private static double eye(double v) {
        return v * v;
    }

    /** Hue in degrees, full saturation, value 0..1, as stepped 0xRRGGBB. */
    private static int hsv(double hue, double value) {
        double h = ((hue % 360) + 360) % 360 / 60;
        double x = 1 - Math.abs(h % 2 - 1);
        double r, g, b;
        if (h < 1) { r = 1; g = x; b = 0; }
        else if (h < 2) { r = x; g = 1; b = 0; }
        else if (h < 3) { r = 0; g = 1; b = x; }
        else if (h < 4) { r = 0; g = x; b = 1; }
        else if (h < 5) { r = x; g = 0; b = 1; }
        else { r = 1; g = 0; b = x; }
        int ri = (int) Math.round(r * value * 255);
        int gi = (int) Math.round(g * value * 255);
        int bi = (int) Math.round(b * value * 255);
        return step((ri << 16) | (gi << 8) | bi);
    }

    /** Each channel of rgb down to a multiple of STEP, 255 kept. */
    private static int step(int rgb) {
        int out = 0;
        for (int shift = 16; shift >= 0; shift -= 8) {
            int c = (rgb >> shift) & 0xFF;
            if (c != 255) c = c / STEP * STEP;
            out |= c << shift;
        }
        return out;
    }
}
