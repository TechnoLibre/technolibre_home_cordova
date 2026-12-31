package ca.erplibre.home.streamdeck.leds;

/**
 * Whether each touch point's track change leads somewhere, read from the
 * player's queue: [previous, next], as the page's neoLedUsable reads its
 * snapshot. A live queue moves back past its first track and on before
 * its last; with repeat all, or shuffle over more than one track, both
 * ways always lead somewhere. Nothing live, neither does. Pure.
 */
public final class NeoLedUsable {

    private NeoLedUsable() {}

    /** [previous, next] for a queue of count tracks at index (0-based),
     *  active when it is live; repeat is "off", "one" or "all". */
    public static boolean[] of(boolean active, int index, int count, boolean shuffle, String repeat) {
        if (!active || count <= 0) return new boolean[] {false, false};
        if ("all".equals(repeat) || (shuffle && count > 1)) return new boolean[] {true, true};
        return new boolean[] {index > 0, index < count - 1};
    }
}
