package ca.erplibre.home.media;

import android.content.Context;

import org.json.JSONObject;

import java.util.Collections;
import java.util.List;
import java.util.Map;

/**
 * The transfers with Odoo of a -PnoMediaOdoo build: AVAILABLE is false,
 * jobs answers no job and every other method refuses ("removed"). It names
 * no network class, so the APK holds neither the engines nor the service;
 * the src/mediaodoo class of the same name is the real one.
 */
public final class MediaTransfers {

    public static final boolean AVAILABLE = false;

    public interface Events {
        void on(String name, JSONObject data);
    }

    private MediaTransfers() {}

    public static void setEvents(Events e) {
        // nothing ever emits
    }

    static boolean enqueue(Context c, List<TransferJob> jobs) throws TransferQueue.QueueFull {
        throw new UnsupportedOperationException("removed");
    }

    static List<TransferJob> jobs(Context c) {
        return Collections.emptyList();
    }

    public static void pause(Context c, String batchId) {
        throw new UnsupportedOperationException("removed");
    }

    public static void resume(Context c, String server, String batchId, boolean automatic) {
        throw new UnsupportedOperationException("removed");
    }

    public static void cancel(Context c, String batchId, String jobId) {
        throw new UnsupportedOperationException("removed");
    }

    public static void retry(Context c, String batchId) {
        throw new UnsupportedOperationException("removed");
    }

    public static void clearFinished(Context c, String batchId) {
        throw new UnsupportedOperationException("removed");
    }

    public static void markProcessed(Context c, List<String> jobIds) {
        throw new UnsupportedOperationException("removed");
    }

    public static void keyChanged(Context c, String server) {
        throw new UnsupportedOperationException("removed");
    }

    public static void setStrings(Context c, Map<String, String> strings) {
        throw new UnsupportedOperationException("removed");
    }

    public static boolean start(Context c) {
        return false;
    }
}
