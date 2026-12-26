package ca.erplibre.home.media;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import androidx.core.content.ContextCompat;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

/**
 * The transfers with Odoo of this build: one TransferQueue in the app's
 * files directory and one TransferRunner per process, run by
 * MediaTransferService. MediaSyncPlugin calls only these static methods,
 * which the -PnoMediaOdoo stub of the same name refuses. New jobs start the
 * service; a control (resume, retry, cancel, a key handed) starts it only
 * when the queue then has work (TransferRunner.hasWork) or the service
 * exists and must decide again, so that returning to the app with only
 * stopped jobs starts nothing. start answers false when
 * Android refuses a foreground start (the app in the background), and the
 * jobs then stay queued for the next start. The texts of the service are
 * kept in the preferences PREFS, under TransferStrings.KEY.
 */
public final class MediaTransfers {

    public static final boolean AVAILABLE = true;

    static final String PREFS = "media_transfer";

    /** Where the runner's events go: the plugin forwards them to JavaScript. */
    public interface Events {
        void on(String name, JSONObject data);
    }

    private static volatile Events events;
    private static volatile Events service;
    private static TransferRunner runner;

    private MediaTransfers() {}

    public static void setEvents(Events e) {
        events = e;
    }

    static void setServiceEvents(Events e) {
        service = e;
    }

    static void emit(String name, JSONObject data) {
        Events s = service;
        if (s != null) s.on(name, data);
        Events e = events;
        if (e != null) e.on(name, data);
    }

    static synchronized TransferRunner runner(Context c) {
        if (runner == null) {
            Context app = c.getApplicationContext();
            okhttp3.OkHttpClient http = MediaRpc.client();
            runner = new TransferRunner(TransferQueue.load(app.getFilesDir()),
                new ChunkUploader(http, new MediaRpc(http), Thread::sleep),
                new RangeDownloader(http, Thread::sleep), new SafTransferEnv(app));
        }
        return runner;
    }

    /** Queues jobs and starts the service; false when Android refused the start now (the jobs stay queued). */
    static boolean enqueue(Context c, List<TransferJob> jobs) throws TransferQueue.QueueFull {
        TransferRunner r = runner(c);
        r.queue().add(jobs);
        r.clearStop();
        return start(c);
    }

    static List<TransferJob> jobs(Context c) {
        return runner(c).queue().all();
    }

    public static void pause(Context c, String batchId) {
        runner(c).pause(batchId);
    }

    public static void resume(Context c, String server, String batchId, boolean automatic) {
        runner(c).resume(server, batchId, automatic);
        startIfWork(c);
    }

    public static void cancel(Context c, String batchId, String jobId) {
        runner(c).cancel(batchId, jobId);
        startIfWork(c);
    }

    public static void retry(Context c, String batchId) {
        runner(c).retry(batchId);
        startIfWork(c);
    }

    public static void clearFinished(Context c, String batchId) {
        runner(c).clearFinished(batchId);
        startIfWork(c);
    }

    /** Marks finished jobs as reconciled by JavaScript. */
    public static void markProcessed(Context c, List<String> jobIds) {
        TransferQueue q = runner(c).queue();
        for (String id : jobIds) {
            TransferJob j = q.get(id);
            if (j == null || !j.finished()) continue;
            j.processed = true;
            q.update(j);
        }
    }

    /** The key of server was handed or renewed: its block is lifted and its jobs may run. */
    public static void keyChanged(Context c, String server) {
        runner(c).unblock(server);
        startIfWork(c);
    }

    /** Keeps the service's texts, so that a service running with the WebView gone reads them. */
    public static void setStrings(Context c, Map<String, String> strings) {
        if (strings == null || strings.isEmpty()) return;
        prefs(c).edit().putString(TransferStrings.KEY, new JSONObject(strings).toString()).apply();
    }

    static Map<String, String> strings(Context c) {
        Map<String, String> out = new HashMap<>();
        String raw = prefs(c).getString(TransferStrings.KEY, null);
        if (raw == null) return out;
        try {
            JSONObject o = new JSONObject(raw);
            for (Iterator<String> it = o.keys(); it.hasNext(); ) {
                String k = it.next();
                out.put(k, o.optString(k, ""));
            }
        } catch (JSONException e) {
            out.clear();
        }
        return out;
    }

    private static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /**
     * Starts the service when a run has work, a verifying file due within
     * the service's own wait included, or when the service exists (it then
     * runs again and stops if nothing is left).
     */
    private static void startIfWork(Context c) {
        if (MediaTransferService.alive || runner(c).hasWork(MediaTransferService.WAKE_MAX_MS)) start(c);
    }

    /** Starts the service in the foreground; false when Android refuses it now. */
    public static boolean start(Context c) {
        try {
            ContextCompat.startForegroundService(c, new Intent(c, MediaTransferService.class));
            return true;
        } catch (IllegalStateException | SecurityException e) {
            return false;
        }
    }
}
