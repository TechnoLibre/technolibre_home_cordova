package ca.erplibre.home.audio;

import android.os.SystemClock;

import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.audio.TeeAudioProcessor;

import java.nio.ByteBuffer;
import java.util.List;
import java.util.function.LongSupplier;

/**
 * The player's PCM, as its audio sink writes it, into PlaybackLevels:
 * the TeeAudioProcessor sink of MediaPlaybackService's audio chain. No
 * microphone and no Visualizer: it reads the app's own playback, so it
 * needs no permission. It analyses only while PlaybackLevels wants frames,
 * and hears no buffer while nothing plays. A frame is due the light/sound
 * offset (PlaybackLevels.offsetMs) after its buffer arrives, plus its
 * place in that buffer: the sink writes a buffer once the audio track has
 * room for it, the track holding audio ahead of what is heard, how much
 * depending on the device's audio track and output path. No API gives
 * that delay as heard, the LED write after it included, so the user sets
 * the offset until light and sound match.
 */
@UnstableApi
public final class LevelsTee implements TeeAudioProcessor.AudioBufferSink {

    private final PlaybackLevels levels;
    /** Monotonic milliseconds, on the clock of PlaybackLevels' readers. */
    private final LongSupplier clock;
    private final AudioAnalyzer analyzer = new AudioAnalyzer();
    private int sampleRate;

    public LevelsTee(PlaybackLevels levels) {
        this(levels, SystemClock::elapsedRealtime);
    }

    /** A tee whose frames are dated by clock. */
    public LevelsTee(PlaybackLevels levels, LongSupplier clock) {
        this.levels = levels;
        this.clock = clock;
    }

    @Override
    public void flush(int sampleRateHz, int channelCount, int encoding) {
        sampleRate = sampleRateHz;
        int kind = encoding == C.ENCODING_PCM_16BIT ? AudioAnalyzer.PCM_16BIT
            : encoding == C.ENCODING_PCM_FLOAT ? AudioAnalyzer.PCM_FLOAT
            : AudioAnalyzer.UNSUPPORTED;
        analyzer.configure(sampleRateHz, channelCount, kind);
        levels.clear();
    }

    @Override
    public void handleBuffer(ByteBuffer buffer) {
        if (!levels.wanted() || sampleRate <= 0) return;
        long now = clock.getAsLong();
        long offset = levels.offsetMs();
        List<AudioAnalyzer.Frame> frames = analyzer.feed(buffer);
        for (AudioAnalyzer.Frame f : frames) {
            long due = now + offset + (long) f.endSample * 1000 / sampleRate;
            levels.publish(new LevelFrame(f.low, f.mid, f.high, f.rms, due), now);
        }
    }
}
