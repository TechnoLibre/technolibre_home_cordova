package ca.erplibre.home.streamdeck.leds;

/**
 * The colour each Neo touch point LED shows at a given time; pure. A LED
 * in its flash (now before its end) shows the flash colour at full
 * strength, otherwise the music's colour when the music colours it, else
 * its colour at rest (NeoLedConfig.idleFor, from the queue the plugin read
 * when it read one); every channel of any other colour is then scaled by
 * the brightness, and hidden LEDs are black.
 */
public final class NeoLedMix {

    /** The number of touch points, hence of LEDs. */
    public static final int LEDS = 2;

    private NeoLedMix() {}

    /** The colour of both LEDs at nowMs, flashUntil holding each flash's
     *  end, music the music's colours or null when it colours nothing. */
    public static int[] colours(NeoLedConfig cfg, long[] flashUntil, long nowMs, int[] music) {
        return colours(cfg, flashUntil, nowMs, music, null);
    }

    /** As colours, usable the sides read from the queue, null for none. */
    public static int[] colours(NeoLedConfig cfg, long[] flashUntil, long nowMs, int[] music, boolean[] usable) {
        int[] out = new int[LEDS];
        if (!cfg.shown) return out;
        for (int i = 0; i < LEDS; i++) {
            int c = nowMs < flashUntil[i] ? cfg.flash(i) : music != null ? music[i] : cfg.idleFor(i, usable);
            out[i] = nowMs < flashUntil[i] ? c : scale(c, cfg.brightness);
        }
        return out;
    }

    /** The nearest flash end after nowMs, -1 when no flash runs. */
    public static long nextFlashEnd(long[] flashUntil, long nowMs) {
        long next = -1;
        for (long until : flashUntil) {
            if (until > nowMs && (next < 0 || until < next)) next = until;
        }
        return next;
    }

    /** rgb with each channel scaled to percent, rounded. */
    static int scale(int rgb, int percent) {
        int r = ((rgb >> 16) & 0xFF) * percent;
        int g = ((rgb >> 8) & 0xFF) * percent;
        int b = (rgb & 0xFF) * percent;
        return (((r + 50) / 100) << 16) | (((g + 50) / 100) << 8) | ((b + 50) / 100);
    }
}
