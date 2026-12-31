package ca.erplibre.home.streamdeck;

/**
 * Draws the Neo's info strip as the page's renderInfoBar does: rotated
 * 180° (the strip is mounted upside down like the keys), black, the title
 * bold at 32 % of the height on the upper line, cut with « … » to fit,
 * then on the lower line, at 26 %, the time on the right and the album
 * and track in light grey in the room left. A null view draws a black
 * strip. Free of Android types: the canvas comes from a factory.
 */
final class NeoStripRenderer {

    private static final int BLACK = 0xff000000;
    private static final int WHITE = 0xffffffff;
    /** The page's #cbd5e1. */
    private static final int GREY = 0xffcbd5e1;
    private static final int PAD = 6;
    private static final int QUALITY = 85;

    /** The width of a text in the font being fitted. */
    interface Measure { float of(String text); }

    private NeoStripRenderer() {}

    /** text cut with « … » to fit maxW pixels, as the page's fit does; "" when nothing fits. */
    static String fit(String text, float maxW, Measure m) {
        if (m.of(text) <= maxW) return text;
        int[] points = text.codePoints().toArray();
        int n = points.length;
        while (n > 0 && m.of(new String(points, 0, n) + "…") > maxW) n--;
        return n > 0 ? new String(points, 0, n) + "…" : "";
    }

    /** The JPEG of the strip of w × h pixels showing v. */
    static byte[] render(int w, int h, NeoStripView v, StripCanvas.Factory factory) {
        StripCanvas c = factory.create(w, h);
        c.rotate180();
        c.fill(BLACK);
        if (v != null) {
            float titleSize = (float) Math.floor(h * 0.32);
            c.text(fit(v.title, w - 2 * PAD, t -> c.measure(t, titleSize, true)),
                PAD, h * 0.28f, titleSize, true, WHITE, false);
            float size = (float) Math.floor(h * 0.26);
            float timeW = c.measure(v.time, size, false);
            c.text(v.time, w - PAD, h * 0.72f, size, false, WHITE, true);
            c.text(fit(v.line, w - 3 * PAD - timeW, t -> c.measure(t, size, false)),
                PAD, h * 0.72f, size, false, GREY, false);
        }
        return c.jpeg(QUALITY);
    }
}
