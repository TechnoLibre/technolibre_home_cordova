package ca.erplibre.home.audio;

import static org.junit.Assert.*;
import org.junit.Before;
import org.junit.Test;

import androidx.media3.common.C;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/** When the tee says a frame is heard: the light/sound offset after its buffer, plus its place in it. */
public class LevelsTeeTest {

    private static final int RATE = 44_100;

    private long now;
    private PlaybackLevels levels;
    private LevelsTee tee;

    @Before
    public void setUp() {
        now = 10_000;
        levels = new PlaybackLevels();
        levels.want(true);
        tee = new LevelsTee(levels, () -> now);
        tee.flush(RATE, 1, C.ENCODING_PCM_16BIT);
    }

    /** One 50 ms window of mono 16-bit sine, which completes one frame at its last sample. */
    private static ByteBuffer window() {
        int n = RATE / 20;
        ByteBuffer b = ByteBuffer.allocate(n * 2).order(ByteOrder.nativeOrder());
        for (int i = 0; i < n; i++) b.putShort((short) Math.round(16000 * Math.sin(2 * Math.PI * 440 * i / RATE)));
        b.flip();
        return b;
    }

    /** The due time of the frame the window fed now gives. */
    private long dueOfWindow() {
        tee.handleBuffer(window());
        return levels.nextDue();
    }

    @Test
    public void a_frame_is_due_the_default_offset_after_its_buffer_plus_its_place() {
        assertEquals(150, PlaybackLevels.DEFAULT_OFFSET_MS);
        long place = (long) (RATE / 20 - 1) * 1000 / RATE;
        assertEquals(now + 150 + place, dueOfWindow());
    }

    @Test
    public void the_offset_set_moves_the_frames_published_after_it() {
        long place = (long) (RATE / 20 - 1) * 1000 / RATE;
        levels.setOffsetMs(0);
        assertEquals(now + place, dueOfWindow());
        levels.clear();
        levels.setOffsetMs(400);
        assertEquals(now + 400 + place, dueOfWindow());
    }

    @Test
    public void the_offset_stays_within_0_and_the_most_the_queue_holds() {
        levels.setOffsetMs(-50);
        assertEquals(0, levels.offsetMs());
        levels.setOffsetMs(10_000);
        assertEquals(PlaybackLevels.MAX_OFFSET_MS, levels.offsetMs());
    }
}
