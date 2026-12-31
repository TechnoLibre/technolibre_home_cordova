package ca.erplibre.home.audio;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Loudness and three band energies of interleaved PCM, 16-bit or float,
 * its channels mixed to mono; free of Android types so JUnit covers it.
 * Every HOP_MS of audio it reads the last FFT_SIZE mono samples: their
 * RMS, then, Hann-windowed, the mean power of the spectrum bins below
 * LOW_HZ, up to MID_HZ and above. A frame says at which sample of the
 * buffer fed it ends, so the caller can tell when it is heard. Not
 * thread-safe: one feeding thread.
 */
public final class AudioAnalyzer {

    public static final int UNSUPPORTED = 0;
    public static final int PCM_16BIT = 1;
    public static final int PCM_FLOAT = 2;

    /** Samples per analysis window; a power of two. */
    static final int FFT_SIZE = 1024;
    /** Audio time between two frames: 20 frames a second. */
    static final int HOP_MS = 50;
    static final int LOW_HZ = 250;
    static final int MID_HZ = 2000;

    /** One analysis window's result. */
    public static final class Frame {
        public final float low, mid, high, rms;
        /** The index, in samples per channel, of the window's last sample in the buffer fed. */
        public final int endSample;

        Frame(float low, float mid, float high, float rms, int endSample) {
            this.low = low;
            this.mid = mid;
            this.high = high;
            this.rms = rms;
            this.endSample = endSample;
        }
    }

    private static final float[] HANN = new float[FFT_SIZE];
    static {
        for (int i = 0; i < FFT_SIZE; i++) {
            HANN[i] = (float) (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FFT_SIZE - 1)));
        }
    }

    private int sampleRate;
    private int channels;
    private int encoding = UNSUPPORTED;
    private int hop;
    /** The last FFT_SIZE mono samples, oldest at ringAt. */
    private final float[] ring = new float[FFT_SIZE];
    private int ringAt;
    /** Mono samples since the last frame. */
    private int sinceFrame;
    private final float[] re = new float[FFT_SIZE];
    private final float[] im = new float[FFT_SIZE];

    /** The format of the PCM fed from now on; forgets the samples held. */
    public void configure(int sampleRate, int channels, int encoding) {
        this.sampleRate = Math.max(0, sampleRate);
        this.channels = Math.max(0, channels);
        this.encoding = sampleRate > 0 && channels > 0 ? encoding : UNSUPPORTED;
        this.hop = Math.max(1, this.sampleRate * HOP_MS / 1000);
        java.util.Arrays.fill(ring, 0f);
        ringAt = 0;
        sinceFrame = 0;
    }

    /** The frames the samples of pcm complete, from its position to its
     *  limit, which it leaves as they were; none for a format it does not read. */
    public List<Frame> feed(ByteBuffer pcm) {
        if (encoding == UNSUPPORTED) return Collections.emptyList();
        ByteBuffer in = pcm.duplicate().order(ByteOrder.nativeOrder());
        int bytesPerSample = encoding == PCM_16BIT ? 2 : 4;
        int frames = in.remaining() / (bytesPerSample * channels);
        List<Frame> out = new ArrayList<>();
        for (int s = 0; s < frames; s++) {
            float sum = 0;
            for (int c = 0; c < channels; c++) {
                sum += encoding == PCM_16BIT ? in.getShort() / 32768f : in.getFloat();
            }
            ring[ringAt] = sum / channels;
            ringAt = (ringAt + 1) % FFT_SIZE;
            if (++sinceFrame >= hop) {
                sinceFrame = 0;
                out.add(analyse(s));
            }
        }
        return out;
    }

    /** The frame of the window held now, ending at sample endSample. */
    private Frame analyse(int endSample) {
        double squares = 0;
        for (int i = 0; i < FFT_SIZE; i++) {
            float v = ring[(ringAt + i) % FFT_SIZE];
            squares += v * v;
            re[i] = v * HANN[i];
            im[i] = 0f;
        }
        Fft.transform(re, im);
        int lowBin = Math.max(1, LOW_HZ * FFT_SIZE / sampleRate);
        int midBin = Math.max(lowBin + 1, MID_HZ * FFT_SIZE / sampleRate);
        int half = FFT_SIZE / 2;
        double low = 0, mid = 0, high = 0;
        for (int k = 1; k < half; k++) {
            double p = ((double) re[k] * re[k] + (double) im[k] * im[k]) / ((double) FFT_SIZE * FFT_SIZE);
            if (k < lowBin) low += p;
            else if (k < midBin) mid += p;
            else high += p;
        }
        int lowCount = lowBin - 1;
        int midCount = midBin - lowBin;
        int highCount = Math.max(1, half - midBin);
        return new Frame(
            (float) (low / Math.max(1, lowCount)),
            (float) (mid / Math.max(1, midCount)),
            (float) (high / highCount),
            (float) Math.sqrt(squares / FFT_SIZE),
            endSample);
    }
}
