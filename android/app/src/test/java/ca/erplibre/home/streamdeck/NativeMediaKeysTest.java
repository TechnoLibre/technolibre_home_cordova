package ca.erplibre.home.streamdeck;

import static org.junit.Assert.*;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * The media keys the plugin runs itself, against a fake player: each
 * action does what the page's runDeckAction does for it, with the same
 * conditions (a live queue for next, previous, shuffle and repeat; a live
 * or a stored queue for play/pause; none for the volume), and the face
 * state each key shows for a player state.
 */
public class NativeMediaKeysTest {

    /** A player whose state the test sets; each command is recorded. */
    static final class FakePlayer implements NativeMediaKeys.Player {
        boolean active, playing, shuffle, lastSession, volumeRefused;
        String repeat = "off";
        final List<String> calls = new ArrayList<>();

        @Override public NativeMediaKeys.State state() {
            return new NativeMediaKeys.State(active, playing, shuffle, repeat);
        }
        @Override public boolean hasLastSession() { return lastSession; }
        @Override public void play() { calls.add("play"); }
        @Override public void pause() { calls.add("pause"); }
        @Override public void next() { calls.add("next"); }
        @Override public void previous() { calls.add("previous"); }
        @Override public void setShuffle(boolean on) { calls.add("shuffle:" + on); }
        @Override public void setRepeat(String mode) { calls.add("repeat:" + mode); }
        @Override public void resumeLast() { calls.add("resumeLast"); }
        @Override public boolean volume(boolean up) {
            calls.add(up ? "volume:up" : "volume:down");
            return !volumeRefused;
        }
        @Override public void albumBound(String tag) { calls.add("bound:" + tag); }
        @Override public void albumInActivity(String tag) { calls.add("activity:" + tag); }
    }

    private final FakePlayer p = new FakePlayer();

    @Test
    public void toggle_pauses_a_playing_queue_and_plays_a_paused_one() {
        p.active = true;
        p.playing = true;
        assertEquals("done", NativeMediaKeys.run("media_toggle", p));
        p.playing = false;
        assertEquals("done", NativeMediaKeys.run("media_toggle", p));
        assertEquals(Arrays.asList("pause", "play"), p.calls);
    }

    @Test
    public void toggle_without_a_live_queue_resumes_the_stored_one_or_plays_nothing() {
        p.lastSession = true;
        assertEquals("done", NativeMediaKeys.run("media_toggle", p));
        assertEquals(Collections.singletonList("resumeLast"), p.calls);
        p.lastSession = false;
        assertEquals("nothing_playing", NativeMediaKeys.run("media_toggle", p));
        assertEquals(1, p.calls.size());
    }

    @Test
    public void next_previous_shuffle_and_repeat_need_a_live_queue() {
        p.lastSession = true;
        for (String a : new String[] { "media_next", "media_previous", "media_shuffle", "media_repeat" }) {
            assertEquals(a, "nothing_playing", NativeMediaKeys.run(a, p));
        }
        assertTrue(p.calls.isEmpty());
        p.active = true;
        NativeMediaKeys.run("media_next", p);
        NativeMediaKeys.run("media_previous", p);
        NativeMediaKeys.run("media_shuffle", p);
        assertEquals(Arrays.asList("next", "previous", "shuffle:true"), p.calls);
    }

    @Test
    public void shuffle_turns_the_mode_over() {
        p.active = true;
        p.shuffle = true;
        NativeMediaKeys.run("media_shuffle", p);
        assertEquals(Collections.singletonList("shuffle:false"), p.calls);
    }

    @Test
    public void repeat_cycles_off_all_one_off() {
        p.active = true;
        for (String mode : new String[] { "off", "all", "one" }) {
            p.repeat = mode;
            NativeMediaKeys.run("media_repeat", p);
        }
        assertEquals(Arrays.asList("repeat:all", "repeat:one", "repeat:off"), p.calls);
    }

    @Test
    public void the_volume_steps_with_the_player_stopped() {
        assertEquals("done", NativeMediaKeys.run("media_volume_up", p));
        assertEquals("done", NativeMediaKeys.run("media_volume_down", p));
        assertEquals(Arrays.asList("volume:up", "volume:down"), p.calls);
        p.volumeRefused = true;
        assertEquals("denied", NativeMediaKeys.run("media_volume_up", p));
    }

    @Test
    public void any_other_action_is_not_run() {
        p.active = true;
        assertEquals("not_media", NativeMediaKeys.run("media_album", p));
        assertEquals("not_media", NativeMediaKeys.run(null, p));
        assertTrue(p.calls.isEmpty());
    }

    @Test
    public void an_album_is_sent_bound_to_a_playing_player_through_the_activity_otherwise() {
        p.active = true;
        p.playing = true;
        assertEquals("done", NativeMediaKeys.runAlbum("TAG", p));
        p.playing = false;
        assertEquals("done", NativeMediaKeys.runAlbum("TAG", p));
        p.active = false;
        assertEquals("done", NativeMediaKeys.runAlbum("TAG", p));
        assertEquals(Arrays.asList("bound:TAG", "activity:TAG", "activity:TAG"), p.calls);
    }

    @Test
    public void an_album_the_library_does_not_hold_sends_nothing() {
        assertEquals("album_missing", NativeMediaKeys.runAlbum(null, p));
        assertEquals("album_missing", NativeMediaKeys.runAlbum("", p));
        assertTrue(p.calls.isEmpty());
    }

    @Test
    public void each_key_shows_the_face_of_its_state() {
        NativeMediaKeys.State playing = new NativeMediaKeys.State(true, true, true, "one");
        NativeMediaKeys.State stopped = new NativeMediaKeys.State(false, false, false, "off");
        assertEquals("playing", NativeMediaKeys.faceState("media_toggle", playing));
        assertEquals("paused", NativeMediaKeys.faceState("media_toggle", stopped));
        assertEquals("on", NativeMediaKeys.faceState("media_shuffle", playing));
        assertEquals("off", NativeMediaKeys.faceState("media_shuffle", stopped));
        assertEquals("one", NativeMediaKeys.faceState("media_repeat", playing));
        assertEquals("off", NativeMediaKeys.faceState("media_repeat", stopped));
        assertEquals("default", NativeMediaKeys.faceState("media_next", playing));
        assertEquals("default", NativeMediaKeys.faceState("media_volume_up", stopped));
    }

    @Test
    public void the_next_repeat_mode_follows_the_page_cycle() {
        assertEquals("all", NativeMediaKeys.nextRepeat("off"));
        assertEquals("one", NativeMediaKeys.nextRepeat("all"));
        assertEquals("off", NativeMediaKeys.nextRepeat("one"));
        assertEquals("all", NativeMediaKeys.nextRepeat(null));
    }
}
