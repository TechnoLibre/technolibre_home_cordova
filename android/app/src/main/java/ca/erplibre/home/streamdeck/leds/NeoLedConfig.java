package ca.erplibre.home.streamdeck.leds;

import ca.erplibre.home.audio.PlaybackLevels;

/**
 * What the Neo's two touch point LEDs show, as the app last asked
 * (StreamDeckPlugin.setNeoLeds); immutable. Index 0 is the left touch
 * point, 1 the right one. Colours are 0xRRGGBB at full strength, scaled
 * by brightness when written. With music other than OFF, the playing
 * music colours both LEDs in place of their glow (MusicLeds). The glow at
 * rest is the one the app resolved (idle), unless the plugin reads the
 * queue itself while the page cannot run (idleFor): a glow that follows
 * the usable sides (glowWhenUsable) then shows glow on a usable side and
 * nothing on the other. offsetMs is the light/sound offset: how long
 * after the player hands its audio over the music's colours show
 * (PlaybackLevels.offsetMs).
 */
public final class NeoLedConfig {

    /** How the music colours the LEDs; OFF leaves them to their glow. */
    public enum Music { OFF, SPECTRUM, SPLIT, PULSE, LEVEL }

    /** Both LEDs off. */
    public static final NeoLedConfig OFF = new NeoLedConfig(false, new int[] {0, 0}, new int[] {0, 0},
        0, 0, Music.OFF, 0, new int[] {0, 0});

    /** Whether the LEDs show anything; false keeps both black. */
    public final boolean shown;
    /** The colour of each LED at rest, 0 for off. */
    private final int[] idle;
    /** The colour of each LED during its flash, written at full strength:
     *  brightness does not scale it. */
    private final int[] flash;
    /** How long a flash lasts. */
    public final long flashMs;
    /** 0 to 100: the share of each channel that reaches the LED, but
     *  during a flash. */
    public final int brightness;
    public final Music music;
    /** 0 to 100: how strongly a quiet passage lights the LEDs. */
    public final int sensitivity;
    /** Each LED's colour at full strength, which LEVEL scales. */
    private final int[] colours;
    /** The colour of each LED while it glows, whatever the page read. */
    private final int[] glow;
    /** Whether the glow shows only on a usable side. */
    public final boolean glowWhenUsable;
    /** 0 to PlaybackLevels.MAX_OFFSET_MS: the light/sound offset. */
    public final int offsetMs;

    /** A config whose glow is idle, whatever the queue. */
    public NeoLedConfig(boolean shown, int[] idle, int[] flash, long flashMs, int brightness,
                        Music music, int sensitivity, int[] colours) {
        this(shown, idle, flash, flashMs, brightness, music, sensitivity, colours, idle, false);
    }

    /** A config at the default light/sound offset. */
    public NeoLedConfig(boolean shown, int[] idle, int[] flash, long flashMs, int brightness,
                        Music music, int sensitivity, int[] colours, int[] glow, boolean glowWhenUsable) {
        this(shown, idle, flash, flashMs, brightness, music, sensitivity, colours, glow, glowWhenUsable,
            (int) PlaybackLevels.DEFAULT_OFFSET_MS);
    }

    public NeoLedConfig(boolean shown, int[] idle, int[] flash, long flashMs, int brightness,
                        Music music, int sensitivity, int[] colours, int[] glow, boolean glowWhenUsable,
                        int offsetMs) {
        this.shown = shown;
        this.idle = new int[] {rgb(idle, 0), rgb(idle, 1)};
        this.flash = new int[] {rgb(flash, 0), rgb(flash, 1)};
        this.flashMs = Math.max(0, flashMs);
        this.brightness = Math.max(0, Math.min(100, brightness));
        this.music = music == null ? Music.OFF : music;
        this.sensitivity = Math.max(0, Math.min(100, sensitivity));
        this.colours = new int[] {rgb(colours, 0), rgb(colours, 1)};
        this.glow = new int[] {rgb(glow, 0), rgb(glow, 1)};
        this.glowWhenUsable = glowWhenUsable;
        this.offsetMs = (int) Math.max(0, Math.min(PlaybackLevels.MAX_OFFSET_MS, offsetMs));
    }

    /** Both LEDs' colours at full strength, a copy. */
    public int[] colours() { return colours.clone(); }

    /** Whether the playing music colours the LEDs. */
    public boolean musicShown() { return shown && music != Music.OFF; }

    /** The Music named name ("spectrum", "split", "pulse", "level"), OFF for any other. */
    public static Music musicOf(String name) {
        if (name == null) return Music.OFF;
        switch (name) {
            case "spectrum": return Music.SPECTRUM;
            case "split": return Music.SPLIT;
            case "pulse": return Music.PULSE;
            case "level": return Music.LEVEL;
            default: return Music.OFF;
        }
    }

    /** The colour of LED i at rest. */
    public int idle(int i) { return idle[i]; }

    /** The colour of LED i at rest, usable the sides the plugin read
     *  from the queue ([previous, next]) or null when it read none. */
    public int idleFor(int i, boolean[] usable) {
        if (usable == null || !glowWhenUsable) return idle[i];
        return usable[i] ? glow[i] : 0;
    }

    /** The colour of LED i during its flash. */
    public int flash(int i) { return flash[i]; }

    /** Entry i of a, as 24-bit RGB; 0 when a is too short. */
    private static int rgb(int[] a, int i) {
        return a != null && i < a.length ? a[i] & 0xFFFFFF : 0;
    }
}
