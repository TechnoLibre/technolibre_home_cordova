package ca.erplibre.home.streamdeck;

/**
 * The media keys the plugin runs itself (NativeMediaRoute), each as the
 * page's runDeckAction runs it. Play/pause needs a live queue, which it
 * pauses while playing and plays otherwise, or a stored one, which it
 * resumes; next, previous, shuffle (turned over) and repeat (off, all,
 * one, off) need a live queue; the volume steps the music stream with the
 * player stopped too. Each run answers "done", "nothing_playing",
 * "denied" (a volume change Android refuses) or "not_media". faceState
 * names the face a key shows for a player state, among the faces the
 * page renders for it ahead (setNativeMediaKeys). runAlbum starts an
 * album key's album from the media tag the page resolved, as the page's
 * runDeckAction does with its page hidden: bound to a player that plays,
 * through MediaKeyActivity otherwise. Free of Android types: the player
 * is an interface.
 */
public final class NativeMediaKeys {

    /** What a key reads of the player. */
    public static final class State {
        /** A live queue: files, buffering or ready. */
        final boolean active;
        final boolean playing;
        final boolean shuffle;
        /** "off", "one" or "all". */
        final String repeat;

        public State(boolean active, boolean playing, boolean shuffle, String repeat) {
            this.active = active;
            this.playing = playing;
            this.shuffle = shuffle;
            this.repeat = repeat == null ? "off" : repeat;
        }

        @Override public boolean equals(Object o) {
            if (!(o instanceof State)) return false;
            State s = (State) o;
            return active == s.active && playing == s.playing && shuffle == s.shuffle
                && repeat.equals(s.repeat);
        }

        @Override public int hashCode() {
            return (active ? 1 : 0) | (playing ? 2 : 0) | (shuffle ? 4 : 0) | repeat.hashCode() << 3;
        }
    }

    /** The player the keys drive; every call on the main looper. */
    public interface Player {
        State state();
        /** A queue stored from an earlier playback, which resumeLast plays. */
        boolean hasLastSession();
        void play();
        void pause();
        void next();
        void previous();
        void setShuffle(boolean on);
        void setRepeat(String mode);
        void resumeLast();
        /** One step of the music stream up or down; false when refused. */
        boolean volume(boolean up);
        /** The album of the media tag text, sent to the player's session
         *  as the page's tagAction sends it. */
        void albumBound(String tag);
        /** The album of the media tag text, through the transparent
         *  activity a tag uses, as the page's tagActionInActivity: sent
         *  bound when Android does not start it in time. */
        void albumInActivity(String tag);
    }

    static final String DONE = "done";
    static final String NOTHING_PLAYING = "nothing_playing";

    private NativeMediaKeys() {}

    /** The repeat mode after m: off, all, one, then off again. */
    static String nextRepeat(String m) {
        if ("all".equals(m)) return "one";
        if ("one".equals(m)) return "off";
        return "all";
    }

    /** Runs action on p; see the class comment for each answer. */
    static String run(String action, Player p) {
        if (action == null) return "not_media";
        State s = p.state();
        switch (action) {
            case "media_toggle":
                if (s.active) {
                    if (s.playing) p.pause();
                    else p.play();
                    return DONE;
                }
                if (!p.hasLastSession()) return NOTHING_PLAYING;
                p.resumeLast();
                return DONE;
            case "media_next":
                if (!s.active) return NOTHING_PLAYING;
                p.next();
                return DONE;
            case "media_previous":
                if (!s.active) return NOTHING_PLAYING;
                p.previous();
                return DONE;
            case "media_shuffle":
                if (!s.active) return NOTHING_PLAYING;
                p.setShuffle(!s.shuffle);
                return DONE;
            case "media_repeat":
                if (!s.active) return NOTHING_PLAYING;
                p.setRepeat(nextRepeat(s.repeat));
                return DONE;
            case "media_volume_up":
                return p.volume(true) ? DONE : "denied";
            case "media_volume_down":
                return p.volume(false) ? DONE : "denied";
            default:
                return "not_media";
        }
    }

    /**
     * Starts the album of an album key, tag its media tag text as the page
     * encodes it (null for an album the library reports missing or
     * ambiguous): a player that plays holds the foreground, so the tag
     * goes bound (albumBound); otherwise through the activity
     * (albumInActivity), since the player's foreground start needs a
     * visible activity, which the app lacks with its page hidden. Answers
     * "done", or "album_missing" and sends nothing without a tag.
     */
    static String runAlbum(String tag, Player p) {
        if (tag == null || tag.isEmpty()) return "album_missing";
        State s = p.state();
        if (s.active && s.playing) p.albumBound(tag);
        else p.albumInActivity(tag);
        return DONE;
    }

    /**
     * The face a key bound to action shows in s: "playing" or "paused"
     * for play/pause, "on" or "off" for shuffle, the mode for repeat,
     * "default" for a key whose face never changes.
     */
    static String faceState(String action, State s) {
        if ("media_toggle".equals(action)) return s.playing ? "playing" : "paused";
        if ("media_shuffle".equals(action)) return s.shuffle ? "on" : "off";
        if ("media_repeat".equals(action)) return s.repeat;
        return "default";
    }
}
