package ca.erplibre.home.streamdeck;

/**
 * The feature reports DeckSession writes on EP0 to set the brightness, to
 * blank every key and to colour a Neo touch point; free of Android types
 * so JUnit covers them.
 *
 * Each goes out as a HID SET_REPORT (request type REQUEST_TYPE, request
 * REQUEST) whose wValue is (Feature << 8) | report id, the report id
 * being the first payload byte. Gen 2 decks (TransportKind.V2) take a
 * 32-byte report, gen 1 decks a 17-byte one, as in
 * python-elgato-streamdeck.
 */
final class FeatureReports {

    /** Host to device, class request, to the interface. */
    static final int REQUEST_TYPE = 0x21;
    /** HID SET_REPORT. */
    static final int REQUEST = 0x09;
    private static final int FEATURE = 0x03;

    private static final int V2_LEN = 32;
    private static final int V1_LEN = 17;

    /** One feature report: its control-transfer wValue and payload. */
    static final class Report {
        final int wValue;
        final byte[] bytes;

        private Report(byte[] bytes) {
            this.bytes = bytes;
            this.wValue = (FEATURE << 8) | (bytes[0] & 0xFF);
        }
    }

    private FeatureReports() {}

    /** Brightness {@code percent}, clamped to 0..100. */
    static Report brightness(DeckSpec.TransportKind kind, int percent) {
        byte p = (byte) Math.max(0, Math.min(100, percent));
        if (kind == DeckSpec.TransportKind.V2) {
            return new Report(payload(V2_LEN, 0x03, 0x08, p));
        }
        return new Report(payload(V1_LEN, 0x05, 0x55, 0xAA, 0xD1, 0x01, p));
    }

    /** Blanks every key image. */
    static Report reset(DeckSpec.TransportKind kind) {
        if (kind == DeckSpec.TransportKind.V2) {
            return new Report(payload(V2_LEN, 0x03, 0x02));
        }
        return new Report(payload(V1_LEN, 0x0B, 0x63));
    }

    /**
     * The colour of key {@code key} as 0xRRGGBB, a gen 2 report: on the
     * Neo the two touch points are keys keyCount and keyCount + 1, whose
     * LEDs take it, as python-elgato-streamdeck's set_key_color.
     */
    static Report keyColor(int key, int rgb) {
        return new Report(payload(V2_LEN, 0x03, 0x06, key,
            (rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF));
    }

    /** {@code len} bytes starting with {@code head}, zero after. */
    private static byte[] payload(int len, int... head) {
        byte[] out = new byte[len];
        for (int i = 0; i < head.length; i++) out[i] = (byte) head[i];
        return out;
    }
}
