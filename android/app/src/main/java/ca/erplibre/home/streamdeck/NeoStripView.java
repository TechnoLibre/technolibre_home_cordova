package ca.erplibre.home.streamdeck;

/**
 * What the Neo's info strip shows of the player, as the page's
 * nowPlayingView reads its snapshot: the title (the file name without
 * one), the album and « Track n of N » on one line, and the time left
 * (« -2:31 »), or the time played when the length is unknown, ⏸ before
 * it while paused. Only a live queue with a file is shown. Free of
 * Android types.
 */
public final class NeoStripView {

    /** The player as the strip reads it. */
    public static final class Now {
        final boolean active;
        final String title;
        final String fileName;
        /** 0-based. */
        final int index;
        final int count;
        final String albumName;
        /** Below 1 when unknown. */
        final long durationMs;
        final long positionMs;
        final boolean playing;

        public Now(boolean active, String title, String fileName, int index, int count,
                   String albumName, long durationMs, long positionMs, boolean playing) {
            this.active = active;
            this.title = title;
            this.fileName = fileName;
            this.index = index;
            this.count = count;
            this.albumName = albumName;
            this.durationMs = durationMs;
            this.positionMs = positionMs;
            this.playing = playing;
        }
    }

    final String title;
    /** The album and the track, joined by « · », either left out when empty. */
    final String line;
    /** The time drawn, ⏸ before it while paused. */
    final String time;

    private NeoStripView(String title, String line, String time) {
        this.title = title;
        this.line = line;
        this.time = time;
    }

    /** ms as m:ss, or h:mm:ss from an hour; a negative time reads 0:00. */
    static String formatClock(long ms) {
        long total = Math.max(0, ms / 1000);
        long h = total / 3600;
        long m = (total % 3600) / 60;
        long s = total % 60;
        return h > 0 ? String.format(java.util.Locale.ROOT, "%d:%02d:%02d", h, m, s)
            : String.format(java.util.Locale.ROOT, "%d:%02d", m, s);
    }

    /**
     * The view of n, null unless a live queue has a file (a title or a
     * file name). trackOf is the page's « Track {index} of {count} » in
     * its language, {index} 1-based; null leaves the track out.
     */
    static NeoStripView of(Now n, String trackOf) {
        if (n == null || !n.active) return null;
        String title = n.title != null && !n.title.isEmpty() ? n.title : n.fileName;
        if (title == null || title.isEmpty()) return null;
        String track = n.count > 0 && trackOf != null
            ? trackOf.replace("{index}", String.valueOf(n.index + 1)).replace("{count}", String.valueOf(n.count))
            : "";
        String album = n.albumName == null ? "" : n.albumName;
        String line = album.isEmpty() ? track : track.isEmpty() ? album : album + " · " + track;
        String time = n.durationMs > 0 ? "-" + formatClock(n.durationMs - n.positionMs) : formatClock(n.positionMs);
        return new NeoStripView(title, line, n.playing ? time : "⏸ " + time);
    }

    /** Equal for two views that draw alike. */
    String frame() {
        return title + "\n" + line + "\n" + time;
    }
}
