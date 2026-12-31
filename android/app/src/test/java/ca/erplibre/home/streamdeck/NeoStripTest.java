package ca.erplibre.home.streamdeck;

import static org.junit.Assert.*;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

/**
 * The Neo's info strip drawn natively while the page is suspended: what
 * it shows of the player (NeoStripView, as the page's nowPlayingView), and
 * its drawing (NeoStripRenderer, as the page's renderInfoBar) on a canvas
 * the test records: the deck's strip size, rotated 180°, black, then the
 * title, the time on the right and the album line; no crash without
 * metadata.
 */
public class NeoStripTest {

    private static NeoStripView.Now now(String title, String file, long durationMs, long positionMs, boolean playing) {
        return new NeoStripView.Now(true, title, file, 2, 12, "Album", durationMs, positionMs, playing);
    }

    @Test
    public void the_clock_reads_like_the_page() {
        assertEquals("0:00", NeoStripView.formatClock(-5));
        assertEquals("0:07", NeoStripView.formatClock(7_900));
        assertEquals("2:31", NeoStripView.formatClock(151_000));
        assertEquals("1:02:03", NeoStripView.formatClock(3_723_000));
    }

    @Test
    public void the_view_shows_the_title_track_album_and_time_left() {
        NeoStripView v = NeoStripView.of(now("Song", "song.mp3", 200_000, 49_000, true), "Track {index} of {count}");
        assertEquals("Song", v.title);
        assertEquals("Album · Track 3 of 12", v.line);
        assertEquals("-2:31", v.time);
    }

    @Test
    public void a_paused_view_marks_the_time_and_an_unknown_length_counts_up() {
        NeoStripView v = NeoStripView.of(now("", "song.mp3", -1, 61_000, false), "Track {index} of {count}");
        assertEquals("song.mp3", v.title);
        assertEquals("⏸ 1:01", v.time);
    }

    @Test
    public void nothing_live_or_no_item_shows_nothing() {
        assertNull(NeoStripView.of(null, "x"));
        assertNull(NeoStripView.of(new NeoStripView.Now(false, "t", "f", 0, 1, "", 1, 0, false), "x"));
        assertNull(NeoStripView.of(new NeoStripView.Now(true, null, null, 0, 1, "", 1, 0, false), "x"));
    }

    @Test
    public void missing_metadata_reads_as_empty_text() {
        NeoStripView v = NeoStripView.of(new NeoStripView.Now(true, null, "f.mp3", 0, 0, null, -1, 0, true), null);
        assertEquals("f.mp3", v.title);
        assertEquals("", v.line);
        assertEquals("0:00", v.time);
    }

    @Test
    public void two_views_with_the_same_text_draw_the_same_frame() {
        NeoStripView a = NeoStripView.of(now("Song", "s", 200_000, 49_000, true), "{index}/{count}");
        NeoStripView b = NeoStripView.of(now("Song", "s", 200_000, 48_400, true), "{index}/{count}");
        NeoStripView c = NeoStripView.of(now("Song", "s", 200_000, 50_100, true), "{index}/{count}");
        assertEquals(a.frame(), b.frame());
        assertNotEquals(a.frame(), c.frame());
    }

    /** A canvas that records its size and each call; text width is 10 px per code point. */
    static final class Recorder implements StripCanvas {
        final int w, h;
        final List<String> calls = new ArrayList<>();
        Recorder(int w, int h) { this.w = w; this.h = h; }
        @Override public void rotate180() { calls.add("rotate"); }
        @Override public void fill(int argb) { calls.add("fill:" + Integer.toHexString(argb)); }
        @Override public float measure(String text, float sizePx, boolean bold) {
            return 10f * text.codePointCount(0, text.length());
        }
        @Override public void text(String text, float x, float y, float sizePx, boolean bold, int argb, boolean right) {
            calls.add("text:" + text + "@" + (right ? "R" : "L") + Math.round(x) + "," + Math.round(y)
                + (bold ? ":b" : "") + ":" + Math.round(sizePx));
        }
        @Override public byte[] jpeg(int quality) { calls.add("jpeg:" + quality); return new byte[] { 1 }; }
    }

    @Test
    public void the_strip_is_drawn_at_the_deck_size_rotated_black_then_its_texts() {
        DeckSpec neo = DeckRegistry.lookup(0x009a);
        List<Recorder> made = new ArrayList<>();
        NeoStripView v = NeoStripView.of(now("Song", "s", 200_000, 49_000, true), "{index}/{count}");
        byte[] out = NeoStripRenderer.render(neo.infoBarW, neo.infoBarH, v, (w, h) -> {
            Recorder r = new Recorder(w, h);
            made.add(r);
            return r;
        });
        assertArrayEquals(new byte[] { 1 }, out);
        assertEquals(1, made.size());
        Recorder r = made.get(0);
        assertEquals(248, r.w);
        assertEquals(58, r.h);
        assertEquals("rotate", r.calls.get(0));
        assertEquals("fill:ff000000", r.calls.get(1));
        assertEquals("text:Song@L6,16:b:18", r.calls.get(2));
        assertEquals("text:-2:31@R242,42:15", r.calls.get(3));
        assertTrue(r.calls.get(4), r.calls.get(4).startsWith("text:Album · 3/12@L6,42"));
        assertEquals("jpeg:85", r.calls.get(5));
    }

    @Test
    public void a_long_title_is_cut_with_an_ellipsis_to_fit() {
        assertEquals("abc…", NeoStripRenderer.fit("abcdefgh", 40, (t) -> 10f * t.codePointCount(0, t.length())));
        assertEquals("ab", NeoStripRenderer.fit("ab", 40, (t) -> 10f * t.length()));
        assertEquals("", NeoStripRenderer.fit("abc", 5, (t) -> 10f * t.length()));
    }

    @Test
    public void nothing_playing_draws_a_black_strip() {
        Recorder r = new Recorder(248, 58);
        NeoStripRenderer.render(248, 58, null, (w, h) -> r);
        assertEquals(3, r.calls.size());
        assertEquals("fill:ff000000", r.calls.get(1));
    }
}
