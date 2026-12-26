package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

/**
 * Source checks of MediaTransferService, whose Android calls need a device:
 * a dataSync foreground service, not sticky, that always reaches
 * startForeground, holds its locks only while it runs, waits for the
 * network with the locks released, and handles Android 15's limit at once.
 */
public class MediaTransferServiceSourceTest {

    private static final String SERVICE = "src/mediaodoo/java/ca/erplibre/home/media/MediaTransferService.java";
    private static final String ENV = "src/mediaodoo/java/ca/erplibre/home/media/SafTransferEnv.java";

    private static String read(String path) throws IOException {
        return new String(Files.readAllBytes(Paths.get(path)), StandardCharsets.UTF_8);
    }

    private static String body(String src, String signature) {
        int at = src.indexOf(signature);
        assertTrue(signature + " exists", at >= 0);
        return src.substring(at, src.indexOf("\n    }", at));
    }

    @Test
    public void is_a_data_sync_service_not_sticky() throws IOException {
        String src = read(SERVICE);
        assertTrue(src.contains("new ForegroundNotice(this, NOTIF_ID, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)"));
        assertTrue(src.contains("START_NOT_STICKY"));
        assertFalse(src.contains("START_STICKY;"));
        assertEquals(9501, MediaTransferService.NOTIF_ID);
        assertEquals(9502, MediaTransferService.NOTICE_ID);
        assertEquals("media_transfer", MediaTransferService.CHANNEL_ID);
    }

    @Test
    public void on_timeout_persists_stops_and_tells() throws IOException {
        String t = body(read(SERVICE), "public void onTimeout(int startId, int fgsType)");
        assertTrue(t.contains("stopAll(TransferJob.TIME_LIMIT)"));
        assertTrue(t.contains("stopSelf()"));
        assertTrue(t.contains("postStopNotice(TransferJob.TIME_LIMIT)"));
        assertTrue(read(SERVICE).contains("m.notify(NOTICE_ID, n)"));
    }

    @Test
    public void on_timeout_stops_without_joining_the_worker() throws IOException {
        String t = body(read(SERVICE), "public void onTimeout(int startId, int fgsType)");
        assertFalse(t.contains("join("));
        assertFalse(t.contains("awaitTermination("));
        assertFalse(read(SERVICE).contains("awaitTermination("));
    }

    @Test
    public void locks_are_held_only_while_running() throws IOException {
        String src = read(SERVICE);
        String kick = body(src, "private void kick()");
        int acquire = kick.indexOf("acquireLocks();");
        int run = kick.indexOf("runner.runUntilIdle()");
        int fin = kick.indexOf("finally");
        int release = kick.indexOf("releaseLocks();");
        assertTrue(acquire >= 0 && acquire < run && run < fin && fin < release);
        String locks = body(src, "private synchronized void acquireLocks()");
        assertTrue(locks.contains("PowerManager.PARTIAL_WAKE_LOCK"));
        assertTrue(locks.contains("TransferLocks.wifiMode(Build.VERSION.SDK_INT)"));
        assertTrue(locks.contains("mode != TransferLocks.NONE"));
        assertTrue(src.contains("\"erplibre:media-transfer\""));
    }

    @Test
    public void waits_for_an_unmetered_network() throws IOException {
        String src = read(SERVICE);
        assertTrue(src.contains("registerDefaultNetworkCallback(callback)"));
        assertTrue(body(src, "public void onDestroy()").contains("unregisterNetworkCallback(callback)"));
        String env = read(ENV);
        assertTrue(env.contains("NET_CAPABILITY_NOT_METERED"));
        assertTrue(env.contains("NET_CAPABILITY_VALIDATED"));
        assertTrue(env.contains("NetworkRule.allowed("));
    }

    @Test
    public void stays_while_waiting_for_the_network() throws IOException {
        String src = read(SERVICE);
        String after = body(src, "private void afterRun(TransferRunner.Idle idle)");
        int wait = after.indexOf("if (idle.waitingNetwork)");
        int ret = after.indexOf("return;", wait);
        int finish = after.indexOf("finish();");
        assertTrue(wait >= 0 && ret > wait && finish > ret);
        assertTrue(after.substring(wait, ret).contains("WAIT_NETWORK_MAX_MS"));
        assertFalse(after.substring(wait, ret).contains("stopSelf"));
        assertTrue(body(src, "private void networkChanged()").contains("runner.networkBack()"));
        assertTrue(after.contains("WAKE_MAX_MS"));
        assertEquals(30L * 60 * 1000, MediaTransferService.WAIT_NETWORK_MAX_MS);
        assertEquals(10L * 60 * 1000, MediaTransferService.WAKE_MAX_MS);
    }

    @Test
    public void notification_offers_pause_and_cancel() throws IOException {
        String src = read(SERVICE);
        assertTrue(src.contains("action(ACTION_PAUSE, 1)"));
        assertTrue(src.contains("action(ACTION_CANCEL, 2)"));
        assertTrue(src.contains("PendingIntent.FLAG_IMMUTABLE"));
        assertTrue(src.contains("new Intent(this, MainActivity.class)"));
        assertTrue(body(src, "private PendingIntent action(").contains("PendingIntent.getService("));
        assertFalse(src.contains("getForegroundService("));
    }

    @Test
    public void a_refused_start_leaves_the_jobs_queued() throws IOException {
        String start = body(read(SERVICE), "public int onStartCommand(");
        int refused = start.indexOf("if (!notice.start(channel(), progressNotification()))");
        int stop = start.indexOf("stopSelf();", refused);
        int ret = start.indexOf("return START_NOT_STICKY;", stop);
        int kick = start.indexOf("kick();", refused);
        assertTrue(refused >= 0 && stop > refused && ret > stop && kick > ret);
    }

    @Test
    public void every_foreground_start_calls_start_foreground() throws IOException {
        String start = body(read(SERVICE), "public int onStartCommand(");
        int fg = start.indexOf("notice.start(");
        int kick = start.lastIndexOf("kick();");
        assertTrue(fg >= 0 && fg < kick);
        assertFalse("nothing returns before startForeground on a plain start",
            start.substring(start.indexOf("ACTION_CANCEL.equals(action)) {"), fg).contains("runUntilIdle"));
    }

    @Test
    public void a_key_needed_or_stopped_server_posts_the_notice() throws IOException {
        java.util.List<String> stops = java.util.Arrays.asList(TransferRunner.PERSON_STOPS);
        for (String s : new String[] {TransferJob.KEY_NEEDED, TransferJob.QUOTA_EXCEEDED, TransferJob.SERVER_FULL,
            TransferJob.TIME_LIMIT, TransferJob.NO_SPACE, TransferJob.DENIED}) {
            assertTrue(s, stops.contains(s));
        }
        String src = read(SERVICE);
        assertTrue(body(src, "private void postStopNotice(String state)").contains("runner.takeNewStop()"));
        assertTrue(body(src, "private void finish()").contains("postStopNotice(null)"));
        String start = body(src, "public int onStartCommand(");
        assertTrue("a session records its stops from its start", start.contains("runner.markStops()"));
    }

    @Test
    public void a_kick_after_the_last_pass_runs_again() throws IOException {
        String src = read(SERVICE);
        assertTrue(src.contains("private volatile boolean again;"));
        String kick = body(src, "private void kick()");
        int post = kick.indexOf("main.post(");
        int check = kick.indexOf("if (again)", post);
        int rerun = kick.indexOf("kick();", check);
        int after = kick.indexOf("afterRun(last)", post);
        assertTrue(post >= 0 && check > post && rerun > check && after > rerun);
    }

    @Test
    public void notification_actions_never_touch_every_batch() throws IOException {
        String src = read(SERVICE);
        String start = body(src, "public int onStartCommand(");
        assertTrue(start.contains("runner.runningBatch()"));
        assertFalse(start.contains("runner.pause(batchId)"));
        assertFalse(start.contains("runner.cancel(batchId, null)"));
        assertFalse(start.contains("cancel(null"));
        assertTrue(body(src, "private void onEvent(String name, JSONObject d)").contains("TransferJob.RUNNING"));
    }

    @Test
    public void controls_start_the_service_only_for_work() throws IOException {
        String t = read("src/mediaodoo/java/ca/erplibre/home/media/MediaTransfers.java");
        for (String m : new String[] {"public static void resume(", "public static void cancel(",
            "public static void retry(", "public static void clearFinished(", "public static void keyChanged("}) {
            String b = body(t, m);
            assertTrue(m, b.contains("startIfWork(c)"));
            assertFalse(m, b.contains(" start(c)"));
        }
        assertTrue(body(t, "static void startIfWork(Context c)").contains("runner(c).hasWork("));
    }

    @Test
    public void uploads_read_only_what_the_library_may_read() throws IOException {
        String env = read(ENV);
        assertTrue(body(env, "public FileSource source(TransferJob j)").contains("MediaLibraryPlugin.readAllowed(ctx).item(j.uri)"));
        assertTrue(env.contains("c.getLong(1) * 1000L"));
        assertFalse(env.contains("st_mtime"));
        assertTrue(body(env, "private DownloadWriter writer(TransferJob j)").contains("MediaImportPlugin.writeTrees(ctx).tree(j.rootUri)"));
        String open = body(env, "private InputStream open(Uri uri, long offset)");
        assertTrue(open.contains("S_ISREG"));
        assertTrue(open.contains("getChannel().position(offset)"));
        assertTrue(open.contains("in.skip(left)"));
    }
}
