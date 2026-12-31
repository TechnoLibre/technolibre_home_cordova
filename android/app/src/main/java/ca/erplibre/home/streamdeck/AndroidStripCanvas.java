package ca.erplibre.home.streamdeck;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Typeface;

import java.io.ByteArrayOutputStream;

/**
 * StripCanvas over an ARGB Bitmap: sans-serif text, anti-aliased, its y
 * the middle of the font's ascent and descent; jpeg compresses the bitmap.
 * Any thread; one instance draws one strip.
 */
final class AndroidStripCanvas implements StripCanvas {

    static final StripCanvas.Factory FACTORY = AndroidStripCanvas::new;

    private final int w;
    private final int h;
    private final Bitmap bitmap;
    private final Canvas canvas;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

    private AndroidStripCanvas(int w, int h) {
        this.w = w;
        this.h = h;
        bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        canvas = new Canvas(bitmap);
    }

    private void font(float sizePx, boolean bold) {
        paint.setTypeface(bold ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        paint.setTextSize(sizePx);
    }

    @Override public void rotate180() { canvas.rotate(180f, w / 2f, h / 2f); }

    @Override public void fill(int argb) { canvas.drawColor(argb); }

    @Override
    public float measure(String text, float sizePx, boolean bold) {
        font(sizePx, bold);
        return paint.measureText(text);
    }

    @Override
    public void text(String text, float x, float y, float sizePx, boolean bold, int argb, boolean right) {
        font(sizePx, bold);
        paint.setColor(argb);
        paint.setTextAlign(right ? Paint.Align.RIGHT : Paint.Align.LEFT);
        Paint.FontMetrics fm = paint.getFontMetrics();
        canvas.drawText(text, x, y - (fm.ascent + fm.descent) / 2f, paint);
    }

    @Override
    public byte[] jpeg(int quality) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out);
        return out.toByteArray();
    }
}
