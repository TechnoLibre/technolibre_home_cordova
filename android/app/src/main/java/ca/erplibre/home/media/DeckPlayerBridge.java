package ca.erplibre.home.media;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.core.content.ContextCompat;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionResult;
import androidx.media3.session.SessionToken;

import com.google.common.util.concurrent.FutureCallback;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONException;
import org.json.JSONObject;


import ca.erplibre.home.streamdeck.NativeMediaKeys;
import ca.erplibre.home.streamdeck.NeoStripView;

/**
 * The player as the Stream Deck plugin drives it while the page is
 * suspended: a Media3 MediaController of its own, bound to
 * MediaPlaybackService, beside MediaPlayerPlugin's. Each command does what
 * the page's command does through MediaPlayerPlugin: play, pause,
 * seekToNext, seekToPrevious, setShuffleModeEnabled and setRepeatMode on
 * the controller, RESUME_LAST for a stored queue (no texts: the service
 * keeps the mirrored ones), and one step of the music stream, Android's
 * volume panel shown, for the volume, which needs no service. An album
 * key's tag goes as MediaPlayerPlugin's tagAction sends it, a TAG with
 * the text as it is, which the service parses, resolves against the
 * library and plays with a tag's rules; or through MediaKeyActivity as
 * startTagActivity starts it, bound once START_WAIT_MS pass without it.
 * state()
 * reads the controller as MediaPlayerPlugin.stateOf does; with no
 * controller it is inactive, paused, shuffle off, repeat off. now() reads
 * what the Neo strip shows.
 *
 * The connection is a PlayerLink: join() connects when the service runs
 * and no controller exists; follow() joins now and at each later start of
 * the service, until release(), so a service started once the screen is
 * off is joined too; a command that needs the controller connects first,
 * then runs once the connection completes, and is dropped, logged, after
 * CONNECT_TIMEOUT_MS without one. whenReady runs a task once the
 * controller's state is known: at once when connected or when no
 * connection is under way. Each change of the player or of the
 * connection calls the listener. Main looper only; release() drops the
 * controller and the waiting tasks, and a custom command run after it
 * (the album's bound fallback) drops the connection it made once the
 * command settles.
 */
@OptIn(markerClass = UnstableApi.class)
public final class DeckPlayerBridge implements NativeMediaKeys.Player {

    private static final String TAG = "StreamDeckPlugin";

    /** Longest wait for the connection before the waiting tasks are dropped. */
    static final long CONNECT_TIMEOUT_MS = MediaPlayerPlugin.CONNECT_TIMEOUT_MS;

    /** Told of every change of the player or of the connection. */
    public interface Listener { void changed(); }

    private interface ControllerTask { void run(MediaController c); }

    private final Context context;
    private final Listener listener;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final PlayerLink<MediaController> link;

    public DeckPlayerBridge(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
        this.link = new PlayerLink<>(MediaPlaybackService.RUNNING, this::connect, listener::changed);
    }

    /** Connects when the service runs and no controller exists. */
    public void join() {
        link.join();
    }

    /** Joins now, then at each start of the service until release(). */
    public void follow() {
        link.follow();
    }

    /** Whether a controller is connected. */
    public boolean connected() {
        return link.connected();
    }

    /** Whether the player's state is known: connected, or no connection under way. */
    public boolean settled() {
        return link.settled();
    }

    /** Runs task once settled(): at once, or once the connection completes or times out. */
    public void whenReady(Runnable task) {
        link.whenReady(task);
    }

    /** Stops following, drops the controller, its connection and the waiting tasks. */
    public void release() {
        link.release();
    }

    /** Builds a controller for attempt, which it tells of the outcome; returns what drops it. */
    private Runnable connect(PlayerLink<MediaController>.Attempt attempt) {
        SessionToken token = new SessionToken(context, new ComponentName(context, MediaPlaybackService.class));
        ListenableFuture<MediaController> f = new MediaController.Builder(context, token)
            .setApplicationLooper(Looper.getMainLooper())
            .setListener(new MediaController.Listener() {
                @Override
                public void onDisconnected(@NonNull MediaController c) {
                    link.disconnected(c);
                }
            })
            .buildAsync();
        Runnable timeout = () -> {
            Log.w(TAG, "native player: no connection after " + CONNECT_TIMEOUT_MS + " ms");
            attempt.failed();
        };
        handler.postDelayed(timeout, CONNECT_TIMEOUT_MS);
        Futures.addCallback(f, new FutureCallback<MediaController>() {
            @Override
            public void onSuccess(MediaController c) {
                handler.removeCallbacks(timeout);
                c.addListener(new Player.Listener() {
                    @Override
                    public void onEvents(@NonNull Player player, @NonNull Player.Events events) {
                        if (c == link.controller()) listener.changed();
                    }
                });
                attempt.connected(c);
            }

            @Override
            public void onFailure(@NonNull Throwable t) {
                handler.removeCallbacks(timeout);
                Log.w(TAG, "native player: connection failed: " + t.getMessage());
                attempt.failed();
            }
        }, ContextCompat.getMainExecutor(context));
        return () -> {
            handler.removeCallbacks(timeout);
            MediaController.releaseFuture(f);
        };
    }

    /** task with the controller, connecting first when there is none; dropped when none comes. */
    private void withController(String what, ControllerTask task) {
        MediaController c = link.controller();
        if (c != null) {
            task.run(c);
            return;
        }
        link.connect();
        link.whenReady(() -> {
            MediaController now = link.controller();
            if (now != null) task.run(now);
            else Log.w(TAG, "native player: " + what + " dropped, no player");
        });
    }

    @Override
    public NativeMediaKeys.State state() {
        MediaController c = link.controller();
        if (c == null) return new NativeMediaKeys.State(false, false, false, "off");
        return new NativeMediaKeys.State(
            PlayerModes.isActive(c.getMediaItemCount(), c.getPlaybackState()),
            c.isPlaying(),
            c.getShuffleModeEnabled(),
            PlayerModes.repeatName(c.getRepeatMode()));
    }

    /**
     * What the Neo strip shows of the player, read as
     * MediaPlayerPlugin.stateOf reads it: the current file's title and
     * name, its index and the queue's length, the album's name from the
     * session extras, the length (-1 while unknown), the position and
     * whether it plays. Null without a controller.
     */
    public NeoStripView.Now now() {
        MediaController c = link.controller();
        if (c == null) return null;
        boolean active = PlayerModes.isActive(c.getMediaItemCount(), c.getPlaybackState());
        MediaItem item = c.getCurrentMediaItem();
        if (item == null) return new NeoStripView.Now(active, null, null, 0, 0, null, -1, 0, false);
        MediaMetadata m = c.getMediaMetadata();
        long duration = c.getDuration();
        return new NeoStripView.Now(active,
            AlbumQueue.title(m.title, m.displayTitle).toString(), item.mediaId,
            c.getCurrentMediaItemIndex(), c.getMediaItemCount(), albumNameOf(c.getSessionExtras()),
            duration == C.TIME_UNSET ? -1 : duration, Math.max(0L, c.getCurrentPosition()), c.isPlaying());
    }

    /** The name of the album the service put in the session extras, null without one. */
    private static String albumNameOf(Bundle extras) {
        String json = extras == null ? null : extras.getString(PlayerCommands.KEY_JSON);
        if (json == null) return null;
        try {
            return AlbumRef.parse(new JSONObject(json)).albumName;
        } catch (JSONException | IllegalArgumentException e) {
            return null;
        }
    }

    @Override
    public boolean hasLastSession() {
        return new ResumeStore(PlayerPrefs.of(context)).last() != null;
    }

    @Override public void play() { withController("play", MediaController::play); }

    @Override public void pause() { withController("pause", MediaController::pause); }

    @Override public void next() { withController("next", MediaController::seekToNext); }

    @Override public void previous() { withController("previous", MediaController::seekToPrevious); }

    @Override
    public void setShuffle(boolean on) {
        withController("shuffle", c -> c.setShuffleModeEnabled(on));
    }

    @Override
    public void setRepeat(String mode) {
        int m = PlayerModes.repeatOf(mode);
        withController("repeat", c -> c.setRepeatMode(m));
    }

    @Override
    public void resumeLast() {
        withController("resume", c -> {
            Bundle args = new Bundle();
            args.putString(PlayerCommands.KEY_JSON, "{}");
            logFailure("resume", c.sendCustomCommand(
                new SessionCommand(PlayerCommands.RESUME_LAST, Bundle.EMPTY), args));
        });
    }

    @Override
    public void albumBound(String tag) {
        String json;
        try {
            json = new JSONObject().put("text", tag).toString();
        } catch (JSONException e) {
            Log.w(TAG, "native player: album dropped: " + e.getMessage());
            return;
        }
        withController("album", c -> {
            Bundle args = new Bundle();
            args.putString(PlayerCommands.KEY_JSON, json);
            logFailure("album", c.sendCustomCommand(new SessionCommand(PlayerCommands.TAG, Bundle.EMPTY), args));
        });
    }

    @Override
    public void albumInActivity(String tag) {
        StartWait wait = StartWait.shared();
        long token = wait.begin(null);
        Intent intent = new Intent(context, MediaKeyActivity.class)
            .putExtra(MediaKeyActivity.EXTRA_TAG, tag)
            .putExtra(MediaKeyActivity.EXTRA_TOKEN, token)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
        try {
            context.startActivity(intent);
        } catch (RuntimeException e) {
            Log.w(TAG, "native player: album activity refused: " + e.getMessage());
            if (wait.expire(token)) albumBound(tag);
            return;
        }
        handler.postDelayed(() -> {
            if (!wait.expire(token)) return;
            Log.i(TAG, "native player: album activity not started, album sent bound");
            albumBound(tag);
        }, MediaPlayerPlugin.START_WAIT_MS);
    }

    /**
     * Logs the service's code when the command of r, named what, fails.
     * Once it settles, a link released meanwhile drops the connection the
     * command made (PlayerLink.dropUnlessFollowing): an album sent bound
     * after the native route ended, START_WAIT_MS after its press, keeps
     * no controller bound to the service.
     */
    private void logFailure(String what, ListenableFuture<SessionResult> r) {
        Futures.addCallback(r, new FutureCallback<SessionResult>() {
            @Override
            public void onSuccess(SessionResult result) {
                link.dropUnlessFollowing();
                if (result.resultCode == SessionResult.RESULT_SUCCESS) return;
                String code = result.extras.getString(PlayerCommands.KEY_CODE);
                Log.w(TAG, "native player: " + what + " failed: " + (code == null || code.isEmpty() ? "failed" : code));
            }

            @Override
            public void onFailure(@NonNull Throwable t) {
                link.dropUnlessFollowing();
                Log.w(TAG, "native player: " + what + " failed: " + t.getMessage());
            }
        }, ContextCompat.getMainExecutor(context));
    }

    @Override
    public boolean volume(boolean up) {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return false;
        try {
            audio.adjustStreamVolume(AudioManager.STREAM_MUSIC,
                VolumeStep.adjustOf(up ? "up" : "down"), AudioManager.FLAG_SHOW_UI);
            return true;
        } catch (SecurityException e) {
            return false;
        }
    }
}
