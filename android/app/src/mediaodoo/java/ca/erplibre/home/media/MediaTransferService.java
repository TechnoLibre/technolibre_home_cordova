package ca.erplibre.home.media;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import androidx.core.app.NotificationCompat;

import org.json.JSONObject;

import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import ca.erplibre.home.ForegroundNotice;
import ca.erplibre.home.MainActivity;

/**
 * The foreground service (type dataSync) that runs the transfers with
 * Odoo, started only by the person's « Envoyer » or « Télécharger » and by
 * the app resuming its own unfinished jobs. Every start reaches
 * startForeground, even with nothing to run, since Android 12 ends an app
 * whose foreground start does not; a start Android refuses stops the
 * service and leaves the jobs queued. The runner works on one worker
 * thread, holding a partial wake lock (and, below Android 14, a Wi-Fi
 * lock, TransferLocks) only while it runs.
 *
 * When the queue only waits for the network, the service stays in the
 * foreground with the locks released and runs again when the default
 * network comes back, for at most WAIT_NETWORK_MAX_MS; a verifying file due
 * within WAKE_MAX_MS is waited for the same way. Both waits count against
 * Android 15's 6 h per 24 h of dataSync, hence their bounds; past them the
 * service stops with a notice and the next app start resumes. onTimeout
 * (that limit reached) persists time_limit, stops at once without joining
 * the worker, and posts a notice. A server stopped during a session (from
 * a start to finish) by a refused key, a full quota or a full server, a
 * full phone or a lost folder posts a notice that opens the app; a stop
 * jobs already held when the session began is not posted again.
 * START_NOT_STICKY: only the app restarts it.
 */
public final class MediaTransferService extends Service {

    static final int NOTIF_ID = 9501;
    static final int NOTICE_ID = 9502;
    static final String ACTION_PAUSE = "ca.erplibre.home.media.TRANSFER_PAUSE";
    static final String ACTION_CANCEL = "ca.erplibre.home.media.TRANSFER_CANCEL";
    static final String CHANNEL_ID = "media_transfer";
    static final long WAIT_NETWORK_MAX_MS = 30L * 60 * 1000;
    static final long WAKE_MAX_MS = 10L * 60 * 1000;
    /** The wake lock's own bound: Android's 6 h of dataSync per 24 h. */
    static final long WAKE_LOCK_MAX_MS = 6L * 60 * 60 * 1000;

    private static final String WAKE_TAG = "erplibre:media-transfer";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private ForegroundNotice notice;
    private TransferRunner runner;
    private PowerManager.WakeLock wake;
    private WifiManager.WifiLock wifi;
    private ConnectivityManager.NetworkCallback callback;
    private boolean working;
    private volatile boolean again;
    /** A start began a session that finish ends: its stops are recorded from its start (markStops). */
    private boolean session;
    private long waitingSince;
    private String batchId;
    private String albumName;
    private boolean sending = true;
    private int done;
    private int total;

    /** Whether a service instance exists, so that a control kicks it even when nothing became runnable. */
    static volatile boolean alive;

    private final Runnable waitExpired = this::finish;
    private final Runnable wakeUp = this::kick;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        alive = true;
        notice = new ForegroundNotice(this, NOTIF_ID, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        runner = MediaTransfers.runner(this);
        MediaTransfers.setServiceEvents((name, data) -> main.post(() -> onEvent(name, data)));
        callback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                main.post(MediaTransferService.this::networkChanged);
            }

            @Override
            public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                main.post(MediaTransferService.this::networkChanged);
            }
        };
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        if (cm != null) {
            try {
                cm.registerDefaultNetworkCallback(callback);
            } catch (RuntimeException e) {
                callback = null;
            }
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (ACTION_PAUSE.equals(action) || ACTION_CANCEL.equals(action)) {
            // the album shown, else the running job's; with neither, nothing is touched
            String batch = batchId != null ? batchId : runner.runningBatch();
            if (batch != null && ACTION_PAUSE.equals(action)) runner.pause(batch);
            else if (batch != null) runner.cancel(batch, null);
            // a run decides again: the same wait, or nothing left and the service stops
            if (!working) kick();
            return START_NOT_STICKY;
        }
        if (!notice.start(channel(), progressNotification())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!session) {
            session = true;
            runner.markStops();
        }
        kick();
        return START_NOT_STICKY;
    }

    /**
     * Runs the queue on the worker; a kick while it runs makes it run once
     * more. again is read once more on the main thread after the worker's
     * last pass, so a kick landing between that pass and its end runs the
     * queue again instead of being lost to finish.
     */
    private void kick() {
        main.removeCallbacks(wakeUp);
        if (working) {
            again = true;
            return;
        }
        working = true;
        worker.execute(() -> {
            TransferRunner.Idle idle;
            do {
                again = false;
                acquireLocks();
                try {
                    idle = runner.runUntilIdle();
                } finally {
                    releaseLocks();
                }
            } while (again);
            final TransferRunner.Idle last = idle;
            main.post(() -> {
                working = false;
                if (again) {
                    again = false;
                    kick();
                    return;
                }
                afterRun(last);
            });
        });
    }

    private void afterRun(TransferRunner.Idle idle) {
        long now = System.currentTimeMillis();
        if (idle.waitingNetwork) {
            if (waitingSince == 0) {
                waitingSince = now;
                main.postDelayed(waitExpired, WAIT_NETWORK_MAX_MS);
            }
            notice.update(waitingNotification());
            return;
        }
        waitingSince = 0;
        main.removeCallbacks(waitExpired);
        if (idle.wakeAt != Long.MAX_VALUE && idle.wakeAt - now <= WAKE_MAX_MS) {
            main.postDelayed(wakeUp, Math.max(0L, idle.wakeAt - now));
            return;
        }
        finish();
    }

    private void networkChanged() {
        if (waitingSince == 0 || working) return;
        runner.networkBack();
        kick();
    }

    /** Leaves the foreground and stops, posting a notice when a job newly waits for the person. */
    private void finish() {
        main.removeCallbacks(waitExpired);
        main.removeCallbacks(wakeUp);
        session = false;
        postStopNotice(null);
        notice.stop();
        stopSelf();
    }

    /**
     * Android 15's dataSync limit: every unfinished job reads time_limit,
     * the request in flight is cancelled, and the service stops at once.
     */
    @Override
    public void onTimeout(int startId, int fgsType) {
        session = false;
        runner.stopAll(TransferJob.TIME_LIMIT);
        postStopNotice(TransferJob.TIME_LIMIT);
        notice.stop();
        stopSelf();
    }

    @Override
    public void onDestroy() {
        alive = false;
        main.removeCallbacks(waitExpired);
        main.removeCallbacks(wakeUp);
        MediaTransfers.setServiceEvents(null);
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        if (cm != null && callback != null) {
            try {
                cm.unregisterNetworkCallback(callback);
            } catch (RuntimeException ignored) {
                // never registered, or already gone
            }
        }
        worker.shutdown();
        releaseLocks();
        super.onDestroy();
    }

    private synchronized void acquireLocks() {
        PowerManager pm = getSystemService(PowerManager.class);
        if (pm != null && wake == null) {
            wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_TAG);
            wake.setReferenceCounted(false);
            wake.acquire(WAKE_LOCK_MAX_MS);
        }
        int mode = TransferLocks.wifiMode(Build.VERSION.SDK_INT);
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (mode != TransferLocks.NONE && wm != null && wifi == null) {
            wifi = wm.createWifiLock(mode, WAKE_TAG);
            wifi.setReferenceCounted(false);
            wifi.acquire();
        }
    }

    private synchronized void releaseLocks() {
        if (wake != null) {
            if (wake.isHeld()) wake.release();
            wake = null;
        }
        if (wifi != null) {
            if (wifi.isHeld()) wifi.release();
            wifi = null;
        }
    }

    /**
     * Follows the batch shown: a job that starts running (transferState
     * running) names it at once, before its first confirmed offset, and
     * each transferProgress updates its count.
     */
    private void onEvent(String name, JSONObject d) {
        boolean progress = "transferProgress".equals(name);
        boolean started = "transferState".equals(name) && TransferJob.RUNNING.equals(d.optString("state"));
        if (!progress && !started) return;
        String batch = d.optString("batchId", null);
        if (batch == null) return;
        if (!batch.equals(batchId)) {
            batchId = batch;
            TransferJob j = runner.queue().get(d.optString("jobId"));
            albumName = j == null ? "" : j.albumName;
            sending = j == null || TransferJob.UP.equals(j.direction);
        }
        if (progress) {
            done = d.optInt("done");
            total = d.optInt("total");
        } else {
            List<TransferJob> jobs = runner.queue().batch(batch);
            total = jobs.size();
            done = 0;
            for (TransferJob j : jobs) if (j.finished()) done++;
        }
        notice.update(progressNotification());
    }

    private Map<String, String> strings() {
        return MediaTransfers.strings(this);
    }

    private ForegroundNotice.Channel channel() {
        return new ForegroundNotice.Channel(CHANNEL_ID, TransferStrings.text(strings(), "channel", null), null,
            NotificationManager.IMPORTANCE_LOW);
    }

    private PendingIntent openApp() {
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
            | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE
            | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** A plain service start: allowed while the service is in the foreground. */
    private PendingIntent action(String action, int code) {
        Intent i = new Intent(this, MediaTransferService.class).setAction(action);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_IMMUTABLE
            | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private Notification progressNotification() {
        Map<String, String> s = strings();
        Map<String, String> files = new HashMap<>();
        files.put("done", Integer.toString(done));
        files.put("total", Integer.toString(total));
        String title = TransferStrings.text(s, sending ? "sending" : "receiving",
            Collections.singletonMap("album", albumName == null ? "" : albumName));
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(sending ? android.R.drawable.stat_sys_upload : android.R.drawable.stat_sys_download)
            .setContentTitle(title)
            .setContentText(total > 0 ? TransferStrings.text(s, "files", files) : null)
            .setProgress(Math.max(total, 1), done, total == 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openApp())
            .addAction(0, TransferStrings.text(s, "pause", null), action(ACTION_PAUSE, 1))
            .addAction(0, TransferStrings.text(s, "cancel", null), action(ACTION_CANCEL, 2))
            .build();
    }

    private Notification waitingNotification() {
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle(TransferStrings.text(strings(), "waiting_network", null))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openApp())
            .addAction(0, TransferStrings.text(strings(), "cancel", null), action(ACTION_CANCEL, 2))
            .build();
    }

    /**
     * Posts NOTICE_ID when a job waits for the person: state when given,
     * else the first stop a job reached during this service's runs and
     * still holds (TransferRunner.takeNewStop); a stop left from before is
     * not posted again.
     */
    private void postStopNotice(String state) {
        String fresh = runner.takeNewStop();
        String key = state != null ? state : fresh;
        if (key == null) return;
        NotificationManager m = getSystemService(NotificationManager.class);
        if (m == null) return;
        ForegroundNotice.ensureChannel(this, channel());
        Notification n = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_error)
            .setContentTitle(TransferStrings.text(strings(), key, null))
            .setAutoCancel(true)
            .setContentIntent(openApp())
            .build();
        try {
            m.notify(NOTICE_ID, n);
        } catch (RuntimeException ignored) {
            // notifications refused: the transfers page says the same
        }
    }
}
