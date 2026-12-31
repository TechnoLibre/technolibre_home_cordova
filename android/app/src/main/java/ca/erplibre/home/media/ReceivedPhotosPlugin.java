package ca.erplibre.home.media;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import android.annotation.SuppressLint;
import android.content.ContentUris;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Log;

import org.json.JSONObject;

import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/**
 * Lists the photos of the phone's photo album « Pictures/ERPLibre » (the
 * drop page's photo target), for the gallery's « Photos reçues ». It reads
 * MediaStore only: from Android 10, the rows the app wrote itself, with no
 * permission, MediaStore showing an app its own rows without one, and
 * never READ_MEDIA_IMAGES. Below Android 10, where MediaStore records no
 * owner, every image in the folder, whoever put it there, read through
 * the storage grant the photos were written with; without it the list is
 * empty.
 *
 * list() resolves {photos: [{id, uri, name, mimeType, size, addedAt,
 * modifiedAt, width, height}]}, newest first (ReceivedPhotosQuery), at
 * most ReceivedPhotosQuery.LIMIT: uri is the row's content:// URI, the
 * dates in ms, size, width and height null when MediaStore gives none.
 * The query runs on a worker thread; a provider that refuses it answers an
 * empty list.
 */
@CapacitorPlugin(name = "ReceivedPhotos")
public class ReceivedPhotosPlugin extends Plugin {

    private static final String TAG = "ReceivedPhotosPlugin";

    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void list(PluginCall call) {
        try {
            worker.execute(() -> {
                JSObject answer = new JSObject();
                answer.put("photos", read());
                call.resolve(answer);
            });
        } catch (RejectedExecutionException e) {
            call.reject("failed", "failed", e);
        }
    }

    // getContentUri(String) is API 29+ and the legacy folder below it: collection() checks the API.
    @SuppressLint("NewApi")
    private static Uri collection() {
        return Build.VERSION.SDK_INT >= MediaStorePhotos.SCOPED_SDK
            ? MediaStore.Images.Media.getContentUri(MediaStorePhotos.VOLUME)
            : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
    }

    // getExternalStoragePublicDirectory is deprecated from API 29; the path is read below it only.
    @SuppressWarnings("deprecation")
    private static String legacyDir() {
        return new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "ERPLibre")
            .getAbsolutePath();
    }

    private JSArray read() {
        JSArray photos = new JSArray();
        int sdk = Build.VERSION.SDK_INT;
        ReceivedPhotosQuery q = ReceivedPhotosQuery.of(sdk, getContext().getPackageName(),
            sdk >= MediaStorePhotos.SCOPED_SDK ? "" : legacyDir());
        Uri collection = collection();
        String[] projection = {
            MediaStore.MediaColumns._ID,
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.MIME_TYPE,
            MediaStore.MediaColumns.SIZE,
            MediaStore.MediaColumns.DATE_ADDED,
            MediaStore.MediaColumns.DATE_MODIFIED,
            MediaStore.MediaColumns.WIDTH,
            MediaStore.MediaColumns.HEIGHT,
        };
        try (Cursor c = getContext().getContentResolver().query(collection, projection, q.selection, q.args,
                ReceivedPhotosQuery.SORT)) {
            while (c != null && c.moveToNext() && photos.length() < ReceivedPhotosQuery.LIMIT) {
                long id = c.getLong(0);
                JSObject p = new JSObject();
                p.put("id", String.valueOf(id));
                p.put("uri", ContentUris.withAppendedId(collection, id).toString());
                p.put("name", c.isNull(1) ? "" : c.getString(1));
                p.put("mimeType", c.isNull(2) ? "image/jpeg" : c.getString(2));
                p.put("size", c.isNull(3) ? JSONObject.NULL : c.getLong(3));
                p.put("addedAt", c.isNull(4) ? 0L : c.getLong(4) * 1000L);
                p.put("modifiedAt", c.isNull(5) ? 0L : c.getLong(5) * 1000L);
                p.put("width", c.isNull(6) ? JSONObject.NULL : c.getInt(6));
                p.put("height", c.isNull(7) ? JSONObject.NULL : c.getInt(7));
                photos.put(p);
            }
        } catch (RuntimeException e) {
            // A refused or missing collection (no storage grant below Android 10): nothing to list
            Log.w(TAG, "list: " + e.getClass().getSimpleName());
        }
        return photos;
    }

    @Override
    protected void handleOnDestroy() {
        worker.shutdown();
        super.handleOnDestroy();
    }
}
