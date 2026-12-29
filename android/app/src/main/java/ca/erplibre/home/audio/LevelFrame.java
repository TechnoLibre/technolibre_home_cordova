package ca.erplibre.home.audio;

/**
 * The playback's loudness and band energies over one analysis window,
 * and when that audio is heard; immutable. The bands are the mean power
 * of their spectrum bins, on the scale of samples in -1..1.
 */
public final class LevelFrame {
    /** Below 250 Hz. */
    public final float low;
    /** 250 Hz to 2 kHz. */
    public final float mid;
    /** Above 2 kHz. */
    public final float high;
    /** Root mean square of the window's samples, 0..1. */
    public final float rms;
    /** When the window's end is heard, in elapsedRealtime milliseconds. */
    public final long dueAt;

    public LevelFrame(float low, float mid, float high, float rms, long dueAt) {
        this.low = low;
        this.mid = mid;
        this.high = high;
        this.rms = rms;
        this.dueAt = dueAt;
    }
}
