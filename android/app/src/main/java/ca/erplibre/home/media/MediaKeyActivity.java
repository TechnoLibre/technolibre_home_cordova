package ca.erplibre.home.media;

import android.content.Intent;
import android.os.Build;
import android.view.WindowManager;

import ca.erplibre.home.streamdeck.DeckPowerOptions;
import ca.erplibre.home.streamdeck.StreamDeckPlugin;

/**
 * Plays the album of a Stream Deck key pressed while the app is hidden,
 * as a media tag does: MediaPlayerPlugin.startTagActivity starts it with
 * the album's tag text and a StartWait token, and MediaTagActivity does
 * the rest (the transparent window over the lock screen, TagLock's gate,
 * the TAG sent to the player, the timeout and the notices).
 *
 * Why an activity: MediaPlaybackService enters the foreground to play,
 * and Android 12 and later allow that start only while the app has a
 * visible activity. A deck press with the app hidden has none, so the
 * bound call alone ends in PlayerNotice.resumeFailed; this activity is
 * visible (alpha 0, not touchable) during the start, as the tag's is.
 *
 * Not exported, with no intent-filter: a deck press is the app's own, so
 * no other app may hand it a tag. It reads only its two extras, the tag
 * through MediaTag.parse, and runs nothing but an album; any other text
 * is refused as an unreadable tag.
 *
 * The token first: a start that comes after the plugin's wait expired
 * finds its token closed and finishes at once, as the plugin has then sent
 * the album through the bound tagAction, so it never plays twice.
 *
 * Screen: with DeckPowerOptions' showOverLockScreen on, the option that
 * already lets a deck press light the screen, it turns the screen on
 * (setTurnScreenOn from API 27, FLAG_TURN_SCREEN_ON below), so an
 * unlock prompt or a message can be seen; otherwise, and while the deck
 * plays music with the phone asleep (the plugin's screen-off wake
 * disarmed, DeckPowerOptions.albumKeyTurnsScreenOn), the screen stays as
 * it is.
 *
 * Rebuilt from saved state, it finishes and runs nothing: there is no NFC
 * intent to mark.
 */
public final class MediaKeyActivity extends MediaTagActivity {

    /** The album's media tag text. */
    static final String EXTRA_TAG = "ca.erplibre.home.media.KEY_TAG";
    /** The StartWait token of the plugin call, a long. */
    static final String EXTRA_TOKEN = "ca.erplibre.home.media.KEY_TOKEN";

    @Override
    protected MediaTag tagFromIntent() {
        Intent intent = getIntent();
        if (!StartWait.shared().arrived(intent.getLongExtra(EXTRA_TOKEN, 0L))) {
            finish();
            return null;
        }
        if (DeckPowerOptions.of(this).albumKeyTurnsScreenOn(StreamDeckPlugin.screenOffWakeArmed())) {
            turnScreenOn();
        }
        MediaTag tag;
        try {
            tag = MediaTag.parse(intent.getStringExtra(EXTRA_TAG));
        } catch (IllegalArgumentException e) {
            refuseTag();
            return null;
        }
        if (tag.action != MediaTag.Action.ALBUM) {
            refuseTag();
            return null;
        }
        return tag;
    }

    @Override
    protected void onRebuilt() {
        // Nothing to mark: the launch is the app's own, its token already used.
    }

    @SuppressWarnings("deprecation")
    private void turnScreenOn() {
        if (Build.VERSION.SDK_INT >= 27) {
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
    }
}
