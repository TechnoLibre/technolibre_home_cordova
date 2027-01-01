package ca.erplibre.home.media;

import android.annotation.SuppressLint;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.os.StatFs;
import android.provider.MediaStore;

import java.io.File;
import java.io.FileOutputStream;
import java.io.FilterOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.security.SecureRandom;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * The phone's photo album « Pictures/ERPLibre », as PhotoWriter's Store.
 *
 * API 29+: rows of the primary volume's image collection whose
 * RELATIVE_PATH is RELATIVE_PATH. A new row is inserted with IS_PENDING = 1
 * (hidden from the gallery and other apps), written through its file
 * descriptor, synced, then published with IS_PENDING = 0; the name saved is
 * the row's DISPLAY_NAME read back, which MediaStore changes for a name
 * another app holds. No permission is needed: the app reads and writes its
 * own rows, and names() sees only those, so a name another app holds is
 * left to MediaStore's own renaming.
 *
 * API 24–28: the folder ERPLibre of the public Pictures directory, which
 * needs WRITE_EXTERNAL_STORAGE, asked by MediaDropPlugin before the page
 * opens. A new photo is written as a hidden part file (ImportNames.
 * PART_PREFIX, which the media scanner skips), synced, renamed to a free
 * name, then given a MediaStore row by its path (DATA) and handed to the
 * media scanner, so the phone's gallery and the app's own list show it.
 */
final class MediaStorePhotos implements PhotoWriter.Store {

    /** The album's folder from the volume's root, as MediaStore spells RELATIVE_PATH. */
    static final String RELATIVE_PATH = "Pictures/ERPLibre/";
    /** The album's name, shown on the page and on the phone. */
    static final String ALBUM = "Pictures/ERPLibre";
    /** MediaStore.VOLUME_EXTERNAL_PRIMARY (API 29), where the app's own rows need no permission. */
    static final String VOLUME = "external_primary";
    /** First API with RELATIVE_PATH and IS_PENDING. */
    static final int SCOPED_SDK = 29;

    private static final SecureRandom RANDOM = new SecureRandom();

    private final Context ctx;
    private final int sdk;

    /** sdk is Build.VERSION.SDK_INT outside the tests. */
    MediaStorePhotos(Context ctx, int sdk) {
        this.ctx = ctx;
        this.sdk = sdk;
    }

    @Override
    public Set<String> names() throws IOException {
        Set<String> names = new HashSet<>();
        if (sdk >= SCOPED_SDK) {
            String[] projection = {MediaStore.MediaColumns.DISPLAY_NAME};
            try (Cursor c = ctx.getContentResolver().query(collection(), projection,
                    MediaStore.MediaColumns.RELATIVE_PATH + "=?", new String[] {RELATIVE_PATH}, null)) {
                while (c != null && c.moveToNext()) {
                    if (!c.isNull(0)) names.add(c.getString(0));
                }
            } catch (RuntimeException e) {
                throw new IOException("album unreadable", e);
            }
            return names;
        }
        String[] listed = legacyDir().list();
        if (listed != null) {
            for (String n : listed) names.add(n);
        }
        return names;
    }

    @Override
    public PhotoWriter.Pending create(String name, String mime) throws IOException {
        return sdk >= SCOPED_SDK ? scoped(name, mime) : legacy(name, mime);
    }

    @Override
    public Long freeBytes() {
        try {
            return new StatFs(Environment.getExternalStorageDirectory().getPath()).getAvailableBytes();
        } catch (RuntimeException e) {
            return null;
        }
    }

    // MediaStore.Images.Media.getContentUri(String) exists from API 29, which every caller checks.
    @SuppressLint("NewApi")
    private static Uri collection() {
        return MediaStore.Images.Media.getContentUri(VOLUME);
    }

    // RELATIVE_PATH and IS_PENDING exist from API 29: create() calls this from there only.
    @SuppressLint("InlinedApi")
    private PhotoWriter.Pending scoped(String name, String mime) throws IOException {
        ContentResolver resolver = ctx.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, RELATIVE_PATH);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri;
        try {
            uri = resolver.insert(collection(), values);
        } catch (RuntimeException e) {
            throw new IOException("insert refused", e);
        }
        if (uri == null) throw new IOException("insert refused");
        return new PhotoWriter.Pending() {
            private Long free;

            @Override
            public OutputStream open() throws IOException {
                ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "w");
                if (pfd == null) throw new IOException("no descriptor");
                free = AlbumWriter.freeOf(pfd);
                return synced(new FileOutputStream(pfd.getFileDescriptor()), pfd);
            }

            @Override
            public Long free() {
                return free;
            }

            @Override
            public String publish() throws IOException {
                ContentValues published = new ContentValues();
                published.put(MediaStore.MediaColumns.IS_PENDING, 0);
                if (resolver.update(uri, published, null, null) < 1) throw new IOException("not published");
                return displayName(resolver, uri);
            }

            @Override
            public void discard() {
                try {
                    resolver.delete(uri, null, null);
                } catch (RuntimeException e) {
                    // A pending row the provider cannot delete stays hidden, and MediaStore expires it
                }
            }
        };
    }

    // getExternalStoragePublicDirectory is deprecated from API 29, and this path runs below it only.
    @SuppressWarnings("deprecation")
    private static File legacyDir() {
        return new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "ERPLibre");
    }

    private PhotoWriter.Pending legacy(String name, String mime) throws IOException {
        File dir = legacyDir();
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no folder");
        File part = new File(dir, partName());
        if (!part.createNewFile()) throw new IOException("part taken");
        return new PhotoWriter.Pending() {
            private Long free;

            @Override
            public OutputStream open() throws IOException {
                FileOutputStream out = new FileOutputStream(part);
                try {
                    free = new StatFs(dir.getPath()).getAvailableBytes();
                } catch (RuntimeException e) {
                    free = null;
                }
                return synced(out, null);
            }

            @Override
            public Long free() {
                return free;
            }

            @Override
            public String publish() throws IOException {
                Set<String> folded = new HashSet<>();
                String[] listed = dir.list();
                if (listed != null) {
                    for (String n : listed) folded.add(ImportNames.fold(n));
                }
                String chosen = ImportNames.unique(name, folded);
                if (chosen == null) throw new IOException("name taken");
                File target = new File(dir, chosen);
                if (!part.renameTo(target)) throw new IOException("rename refused");
                legacyRow(target, mime);
                try {
                    MediaScannerConnection.scanFile(ctx, new String[] {target.getAbsolutePath()},
                        new String[] {mime}, null);
                } catch (RuntimeException e) {
                    // The photo is saved; the next scan of the storage indexes it
                }
                return target.getName();
            }

            @Override
            public void discard() {
                if (!part.delete()) part.deleteOnExit();
            }
        };
    }

    /** Below API 29: the MediaStore row of target, named by its path, so the app finds its photo at once. */
    // MediaColumns.DATA is deprecated from API 29, and this path runs below it only.
    @SuppressWarnings("deprecation")
    private void legacyRow(File target, String mime) {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DATA, target.getAbsolutePath());
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, target.getName());
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(MediaStore.MediaColumns.SIZE, target.length());
        try {
            ctx.getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
        } catch (RuntimeException e) {
            // The scanner, called next, makes the row itself
        }
    }

    /** DISPLAY_NAME of uri, or null when it cannot be read. */
    private static String displayName(ContentResolver resolver, Uri uri) {
        String[] projection = {MediaStore.MediaColumns.DISPLAY_NAME};
        try (Cursor c = resolver.query(uri, projection, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getString(0);
        } catch (RuntimeException e) {
            // The photo is saved; the name it was asked under stands in
        }
        return null;
    }

    /** file, which flushes, syncs its descriptor and closes pfd (when given) on close. */
    private static OutputStream synced(FileOutputStream file, ParcelFileDescriptor pfd) {
        return new FilterOutputStream(file) {
            private boolean closed;

            @Override
            public void write(byte[] b, int off, int len) throws IOException {
                file.write(b, off, len);
            }

            @Override
            public void close() throws IOException {
                if (closed) return;
                closed = true;
                try {
                    file.flush();
                    file.getFD().sync();
                } finally {
                    file.close();
                    if (pfd != null) pfd.close();
                }
            }
        };
    }

    /** PART_PREFIX and 16 lower-case hex digits. */
    private static String partName() {
        byte[] b = new byte[8];
        RANDOM.nextBytes(b);
        StringBuilder s = new StringBuilder(ImportNames.PART_PREFIX);
        for (byte x : b) s.append(String.format(Locale.ROOT, "%02x", x & 0xFF));
        return s.toString();
    }
}
