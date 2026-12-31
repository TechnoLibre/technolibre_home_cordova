package ca.erplibre.home.streamdeck;

import static org.junit.Assert.*;
import org.junit.Test;

/**
 * The rule that decides who runs a deck press: the plugin itself for a
 * media, album or page key while the page cannot run, the screen off or the
 * phone locked, and the deck kept lit through the sleep ("lit" or
 * "media"), the page in every other case. Every screen and lock state,
 * sleep mode and action is crossed.
 */
public class NativeMediaRouteTest {

    private static final String[] MEDIA = {
        "media_toggle", "media_previous", "media_next", "media_volume_up",
        "media_volume_down", "media_shuffle", "media_repeat",
        "page_next", "page_previous", "page_go", "media_album",
    };
    private static final String[] OTHERS = {
        "note_new", "note_add_audio", "open_gallery", "open_media", "", null,
    };

    @Test
    public void screen_off_and_kept_lit_a_media_or_page_key_runs_natively() {
        for (String mode : new String[] { "lit", "media" }) {
            for (String action : MEDIA) {
                assertTrue(mode + " " + action, NativeMediaRoute.handles(false, true, mode, action));
                assertTrue(mode + " " + action, NativeMediaRoute.handles(false, false, mode, action));
            }
        }
    }

    @Test
    public void any_other_key_stays_with_the_page() {
        for (String mode : new String[] { "lit", "media" }) {
            for (String action : OTHERS) {
                assertFalse(mode + " " + action, NativeMediaRoute.handles(false, true, mode, action));
                assertFalse(mode + " " + action, NativeMediaRoute.handles(true, true, mode, action));
            }
        }
    }

    @Test
    public void screen_on_and_locked_a_media_key_runs_natively() {
        // The keyguard keeps the activity stopped, the page hidden: it
        // runs nothing until the unlock.
        for (String mode : new String[] { "lit", "media" }) {
            for (String action : MEDIA) {
                assertTrue(mode + " " + action, NativeMediaRoute.handles(true, true, mode, action));
            }
        }
    }

    @Test
    public void screen_on_and_unlocked_every_key_stays_with_the_page() {
        for (String mode : new String[] { "off", "lit", "media" }) {
            for (String action : MEDIA) assertFalse(NativeMediaRoute.handles(true, false, mode, action));
        }
    }

    @Test
    public void a_deck_that_goes_dark_never_runs_a_key_natively() {
        for (String mode : new String[] { "off", null, "unknown" }) {
            for (String action : MEDIA) {
                assertFalse(NativeMediaRoute.handles(false, true, mode, action));
                assertFalse(NativeMediaRoute.handles(true, true, mode, action));
            }
        }
    }

    @Test
    public void the_page_keys_are_told_apart_from_the_media_keys() {
        assertTrue(NativeMediaRoute.isPageKey("page_next"));
        assertTrue(NativeMediaRoute.isPageKey("page_previous"));
        assertTrue(NativeMediaRoute.isPageKey("page_go"));
        assertFalse(NativeMediaRoute.isPageKey("media_next"));
        assertFalse(NativeMediaRoute.isPageKey(null));
        assertTrue(NativeMediaRoute.isAlbumKey("media_album"));
        assertFalse(NativeMediaRoute.isAlbumKey("page_go"));
    }

    @Test
    public void active_while_the_page_cannot_run_and_the_deck_kept_lit() {
        assertTrue(NativeMediaRoute.active(false, false, "lit"));
        assertTrue(NativeMediaRoute.active(false, true, "media"));
        assertTrue(NativeMediaRoute.active(true, true, "lit"));
        assertTrue(NativeMediaRoute.active(true, true, "media"));
        assertFalse(NativeMediaRoute.active(false, true, "off"));
        assertFalse(NativeMediaRoute.active(true, true, "off"));
        assertFalse(NativeMediaRoute.active(true, false, "lit"));
        assertFalse(NativeMediaRoute.active(true, false, "media"));
    }

    @Test
    public void the_mode_follows_the_wake_arguments_when_none_is_given() {
        assertEquals("lit", NativeMediaRoute.modeOf(null, true, true));
        assertEquals("media", NativeMediaRoute.modeOf(null, false, false));
        assertEquals("off", NativeMediaRoute.modeOf(null, false, true));
        assertEquals("media", NativeMediaRoute.modeOf("media", true, true));
        assertEquals("off", NativeMediaRoute.modeOf("bogus", true, true));
    }

    @Test
    public void the_left_touch_point_is_the_previous_track_the_right_one_the_next() {
        assertEquals("media_previous", NativeMediaRoute.touchAction(0));
        assertEquals("media_next", NativeMediaRoute.touchAction(1));
        assertNull(NativeMediaRoute.touchAction(2));
        assertNull(NativeMediaRoute.touchAction(-1));
    }

    @Test
    public void a_handed_touch_point_runs_natively_as_a_media_key_does() {
        for (String mode : new String[] { "lit", "media" }) {
            for (int i = 0; i < 2; i++) {
                assertTrue(mode + " " + i, NativeMediaRoute.handlesTouch(false, false, mode, true, i));
                assertTrue(mode + " " + i, NativeMediaRoute.handlesTouch(true, true, mode, true, i));
                assertFalse(mode + " " + i, NativeMediaRoute.handlesTouch(true, false, mode, true, i));
            }
            assertFalse(mode, NativeMediaRoute.handlesTouch(false, true, mode, true, 2));
        }
        for (String mode : new String[] { "off", null }) {
            assertFalse(NativeMediaRoute.handlesTouch(false, true, mode, true, 0));
        }
    }

    @Test
    public void touch_points_the_page_kept_stay_with_it() {
        // The gallery remote or the camera stream owns the deck: the page
        // hands no touch point.
        assertFalse(NativeMediaRoute.handlesTouch(false, true, "lit", false, 0));
        assertFalse(NativeMediaRoute.handlesTouch(false, true, "media", false, 1));
    }

    @Test
    public void a_track_change_flashes_the_led_of_its_side() {
        assertEquals(0, NativeMediaRoute.sideOf("media_previous"));
        assertEquals(1, NativeMediaRoute.sideOf("media_next"));
        assertEquals(-1, NativeMediaRoute.sideOf("media_toggle"));
        assertEquals(-1, NativeMediaRoute.sideOf(null));
    }
}
