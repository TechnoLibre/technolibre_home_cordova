package ca.erplibre.home.streamdeck;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

/**
 * Who runs a deck press: the plugin itself, or the page. About a minute
 * after the screen goes off, the WebView suspends the page: a press
 * forwarded to it waits, unrun, until the phone is unlocked, since the
 * keyguard keeps the activity stopped and the page hidden with the screen
 * on too. A deck kept lit through the sleep ("lit", every key working, or
 * "media", for the music only) therefore has its media and album keys run
 * natively, on the player, and its page keys turn its pages natively
 * (NativeKeyMap), for as long as the screen is off or the phone locked;
 * every other key, and every key with the phone unlocked or a deck that
 * goes dark ("off"), stays with the page. The Neo's touch points follow
 * the same rule, the left one as the previous track, the right one as
 * the next, once the page has handed them (setNativeMediaKeys' touch):
 * it keeps them while the gallery remote or the camera stream owns the
 * deck. The rule reads the screen and
 * the lock as the plugin last read them, never a guess at whether the
 * page is suspended, so a press is run exactly once. Free of Android
 * types.
 */
final class NativeMediaRoute {

    static final String MODE_OFF = "off";
    static final String MODE_LIT = "lit";
    static final String MODE_MEDIA = "media";

    /** The media actions the plugin runs on the player, every media key
     *  but the album key. */
    static final Set<String> MEDIA_ACTIONS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        "media_toggle", "media_previous", "media_next", "media_volume_up",
        "media_volume_down", "media_shuffle", "media_repeat")));

    /** The album key, whose album the plugin starts from the tag the page
     *  resolved (NativeMediaKeys.runAlbum). */
    static final String ALBUM_ACTION = "media_album";

    /** The page keys, which the plugin turns itself (NativeKeyMap.turn). */
    static final Set<String> PAGE_ACTIONS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        "page_next", "page_previous", "page_go")));

    private NativeMediaRoute() {}

    /** Whether mode keeps the deck lit through the sleep. */
    static boolean keptLit(String mode) {
        return MODE_LIT.equals(mode) || MODE_MEDIA.equals(mode);
    }

    /** Whether the plugin runs the media keys now: the screen off or the
     *  phone locked, and the deck kept lit. */
    static boolean active(boolean screenOn, boolean locked, String mode) {
        return (!screenOn || locked) && keptLit(mode);
    }

    /** The action of Neo touch point index: the previous track for the
     *  left one (0), the next for the right one (1), null for another. */
    static String touchAction(int index) {
        if (index == 0) return "media_previous";
        if (index == 1) return "media_next";
        return null;
    }

    /** The side whose LED a track change flashes: 0 for the previous
     *  track, 1 for the next, -1 for any other action. */
    static int sideOf(String action) {
        if ("media_previous".equals(action)) return 0;
        if ("media_next".equals(action)) return 1;
        return -1;
    }

    /** Whether a tap on touch point index runs natively, handed telling
     *  whether the page handed its deck's touch points. */
    static boolean handlesTouch(boolean screenOn, boolean locked, String mode, boolean handed, int index) {
        return handed && touchAction(index) != null && active(screenOn, locked, mode);
    }

    /** Whether action is a page key. */
    static boolean isPageKey(String action) {
        return action != null && PAGE_ACTIONS.contains(action);
    }

    /** Whether action is the album key. */
    static boolean isAlbumKey(String action) {
        return ALBUM_ACTION.equals(action);
    }

    /** Whether a press of a key bound to action runs natively: a media,
     *  album or page key while active. */
    static boolean handles(boolean screenOn, boolean locked, String mode, String action) {
        return active(screenOn, locked, mode) && action != null
            && (MEDIA_ACTIONS.contains(action) || PAGE_ACTIONS.contains(action) || isAlbumKey(action));
    }

    /**
     * The sleep mode setWakeOnKeyPress names: {@code mode} when it is one
     * of the three, "off" for another value; without one, the mode its
     * wake arguments stand for (enabled is "lit", screenOff false is
     * "media", else "off").
     */
    static String modeOf(String mode, boolean enabled, boolean screenOff) {
        if (mode != null) {
            return MODE_LIT.equals(mode) || MODE_MEDIA.equals(mode) ? mode : MODE_OFF;
        }
        if (enabled) return MODE_LIT;
        return screenOff ? MODE_OFF : MODE_MEDIA;
    }
}
