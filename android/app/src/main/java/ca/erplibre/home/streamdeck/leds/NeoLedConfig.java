package ca.erplibre.home.streamdeck.leds;

/**
 * What the Neo's two touch point LEDs show, as the app last asked
 * (StreamDeckPlugin.setNeoLeds); immutable. Index 0 is the left touch
 * point, 1 the right one. Colours are 0xRRGGBB at full strength, scaled
 * by brightness when written.
 */
public final class NeoLedConfig {

    /** Both LEDs off. */
    public static final NeoLedConfig OFF =
        new NeoLedConfig(false, new int[] {0, 0}, new int[] {0, 0}, 0, 0);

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

    public NeoLedConfig(boolean shown, int[] idle, int[] flash, long flashMs, int brightness) {
        this.shown = shown;
        this.idle = new int[] {rgb(idle, 0), rgb(idle, 1)};
        this.flash = new int[] {rgb(flash, 0), rgb(flash, 1)};
        this.flashMs = Math.max(0, flashMs);
        this.brightness = Math.max(0, Math.min(100, brightness));
    }

    /** The colour of LED i at rest. */
    public int idle(int i) { return idle[i]; }

    /** The colour of LED i during its flash. */
    public int flash(int i) { return flash[i]; }

    /** Entry i of a, as 24-bit RGB; 0 when a is too short. */
    private static int rgb(int[] a, int i) {
        return a != null && i < a.length ? a[i] & 0xFFFFFF : 0;
    }
}
