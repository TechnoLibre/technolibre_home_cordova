package ca.erplibre.home.streamdeck;

/**
 * What NeoStripRenderer draws on: an Android Canvas over a Bitmap in the
 * app (AndroidStripCanvas), a recorder under JUnit. Coordinates are
 * pixels; a text's y is its vertical middle, as the page's canvas draws
 * with textBaseline "middle".
 */
public interface StripCanvas {

    /** Makes a canvas of w × h pixels. */
    interface Factory { StripCanvas create(int w, int h); }

    /** Turns every later drawing by 180° around the centre. */
    void rotate180();

    /** Fills the whole canvas with argb. */
    void fill(int argb);

    /** The width of text in a sans-serif font of sizePx, bold or not. */
    float measure(String text, float sizePx, boolean bold);

    /** Draws text with its left edge at x, or its right edge at x when right. */
    void text(String text, float x, float y, float sizePx, boolean bold, int argb, boolean right);

    /** The canvas as JPEG bytes at quality (0 to 100). */
    byte[] jpeg(int quality);
}
