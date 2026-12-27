package ca.erplibre.home.media;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Source check on MediaImportPlugin, whose picker and copies need a
 * Capacitor bridge and a device. JavaScript names a source by its id and a
 * target by a tree held with write, never a source URI; the picker asks
 * openable audio and video, several at once; copies run off the main
 * thread, one import at a time; no grant is ever persisted; every plugin
 * method has its bridge function, and the plugin is registered. A share
 * reaches it only through MediaShareActivity's forward: the process nonce
 * first, a relaunched intent once, and each URI re-parsed from its string
 * and checked again, in the activity and in the plugin.
 */
public class MediaImportPluginSourceTest {

    /** Gradle runs unit tests from the module directory. */
    private static final Path PLUGIN =
        Paths.get("src/main/java/ca/erplibre/home/media/MediaImportPlugin.java");

    private static final Path ACTIVITY =
        Paths.get("src/main/java/ca/erplibre/home/MainActivity.java");

    private static final Path SHARE_ACTIVITY =
        Paths.get("src/main/java/ca/erplibre/home/media/MediaShareActivity.java");

    private static final Path NONCE =
        Paths.get("src/main/java/ca/erplibre/home/media/ShareNonce.java");

    /** The TS bridge, from the module directory. */
    private static final Path BRIDGE = Paths.get("../../src/plugins/mediaImportPlugin.ts");

    private static String read(Path path) throws IOException {
        return new String(Files.readAllBytes(path), StandardCharsets.UTF_8);
    }

    /** From {@code signature} up to the first line closing a member body. */
    private static String body(String signature) throws IOException {
        return body(PLUGIN, signature);
    }

    /** From {@code signature} up to the first line closing a member body of the file at path. */
    private static String body(Path path, String signature) throws IOException {
        String src = read(path);
        int at = src.indexOf(signature);
        assertTrue(signature + " exists", at >= 0);
        return src.substring(at, src.indexOf("\n    }", at));
    }

    /**
     * In code, a URI re-parsed from its string ({@code Uri u =
     * Uri.parse(raw.toString())}) comes before ShareStreams.accepted, which
     * reads that re-parsed URI's scheme and authority.
     */
    private static void reparsesBeforeAccepting(String code) {
        Matcher parse = Pattern.compile("Uri (\\w+) = Uri\\.parse\\((\\w+)\\.toString\\(\\)\\)").matcher(code);
        assertTrue("a URI is re-parsed from its string", parse.find());
        String u = parse.group(1);
        int accepted = code.indexOf("ShareStreams.accepted(" + u + ".getScheme(), " + u + ".getAuthority(),");
        assertTrue("accepted reads the re-parsed URI", accepted > parse.start());
        assertFalse("the parcelled URI is never checked",
            code.contains("ShareStreams.accepted(" + parse.group(2) + "."));
    }

    @Test
    public void import_takes_source_ids_never_uris() throws IOException {
        String src = read(PLUGIN);
        String imp = body("public void importFiles(PluginCall call)");
        assertTrue(imp.contains("call.getString(\"sourceId\")"));
        assertTrue(imp.contains("\"unknown_source\""));
        assertFalse("no call argument names a source URI", src.contains("getString(\"uri\")"));
        assertFalse(src.contains("getArray(\"uris\")"));
        assertFalse(src.contains("getString(\"uris\")"));
        // the only URI read from a call is the target's root
        Matcher m = Pattern.compile("getString\\(\"(\\w*[uU]ri\\w*)\"\\)").matcher(src);
        while (m.find()) assertTrue(m.group(1), "rootUri".equals(m.group(1)));
    }

    @Test
    public void targets_need_a_held_write_grant() throws IOException {
        String grants = body("static MediaUris.Allowed writeTrees(Context ctx)");
        assertTrue(grants.contains("isWritePermission()"));
        assertTrue(grants.contains("getPersistedUriPermissions()"));
        assertTrue(body("public void importFiles(PluginCall call)").contains("writeTrees().tree("));
        assertTrue(body("public void freeSpace(PluginCall call)").contains("writeTrees().tree("));
        assertTrue(body("public void importFiles(PluginCall call)").contains("ImportNames.folderName("));
        assertTrue(body("public void importFiles(PluginCall call)").contains("\"folder_invalid\""));
    }

    @Test
    public void picker_asks_audio_and_video_several_files() throws IOException {
        String pick = body("public void pickFiles(PluginCall call)");
        assertTrue(pick.contains("Intent.ACTION_OPEN_DOCUMENT"));
        assertTrue(pick.contains("Intent.CATEGORY_OPENABLE"));
        assertTrue(pick.contains("Intent.EXTRA_ALLOW_MULTIPLE, true"));
        assertTrue(pick.contains("Intent.EXTRA_MIME_TYPES"));
        assertTrue(read(PLUGIN).contains("{\"audio/*\", \"video/*\"}"));
        assertTrue(pick.contains("\"no_picker\""));
        String picked = body("private void filesPicked(PluginCall call, ActivityResult result)");
        assertTrue(picked.contains("getClipData()"));
        assertTrue(picked.contains("getData()"));
        assertTrue("names are read off the main thread", picked.contains("onInfos("));
    }

    @Test
    public void source_names_are_cleaned_and_sizes_may_be_unknown() throws IOException {
        String src = read(PLUGIN);
        assertTrue(src.contains("OpenableColumns.DISPLAY_NAME"));
        assertTrue(src.contains("OpenableColumns.SIZE"));
        assertTrue(src.contains("ImportNames.clean("));
        assertTrue(src.contains("MAX_SOURCES = 4"));
        assertTrue(src.contains("SecureRandom"));
    }

    @Test
    public void copies_off_the_main_thread_one_import_at_a_time() throws IOException {
        String src = read(PLUGIN);
        assertTrue(src.contains("ExecutorService copies = Executors.newSingleThreadExecutor()"));
        assertTrue(src.contains("ExecutorService infos = Executors.newSingleThreadExecutor()"));
        assertTrue(src.contains("AtomicReference<String> running"));
        String imp = body("public void importFiles(PluginCall call)");
        assertTrue(imp.contains("running.compareAndSet(null, importId)"));
        assertTrue(imp.contains("\"busy\""));
        assertTrue(imp.contains("copies.execute("));
        assertTrue(body("protected void handleOnDestroy()").contains("copies.shutdownNow()"));
        assertTrue(body("protected void handleOnDestroy()").contains("infos.shutdownNow()"));
    }

    @Test
    public void each_file_is_checked_before_it_is_opened() throws IOException {
        String run = body("private void runImport(");
        int refuse = run.indexOf("ImportLimits.refuse(");
        int open = run.indexOf("openInputStream(");
        assertTrue(refuse >= 0 && open > refuse);
        assertTrue(run.contains("FileNotFoundException"));
        assertTrue(run.contains("SKIP_GONE"));
        assertTrue(run.contains("SKIP_UNREADABLE"));
        assertTrue(run.contains("dropIfEmpty("));
        assertTrue(run.contains("PROGRESS_EVERY_MS") || read(PLUGIN).contains("PROGRESS_EVERY_MS"));
    }

    @Test
    public void a_share_without_the_process_nonce_is_ignored() throws IOException {
        String take = body("private void takeShare(Intent intent)");
        int action = take.indexOf("ShareStreams.ACTION_MEDIA_SHARE.equals(");
        int nonce = take.indexOf("ShareNonce.matches(intent.getStringExtra(ShareStreams.EXTRA_NONCE))");
        int clip = take.indexOf("getClipData()");
        assertTrue(action >= 0 && nonce > action);
        assertTrue("the nonce is checked before any URI is read", clip > nonce);
        String n = read(NONCE);
        assertTrue(n.contains("MessageDigest.isEqual("));
        assertTrue(n.contains("SecureRandom"));
        assertTrue(read(SHARE_ACTIVITY).contains("ShareStreams.EXTRA_NONCE, ShareNonce.VALUE"));
        assertTrue("load and a new intent both take a share", body("public void load()").contains("takeShare("));
        assertTrue(body("protected void handleOnNewIntent(Intent intent)").contains("takeShare(intent)"));
    }

    @Test
    public void a_relaunched_share_is_not_offered_twice() throws IOException {
        String take = body("private void takeShare(Intent intent)");
        int fresh = take.indexOf("NfcLaunchGuard.isFresh(intent.getFlags(), handled)");
        int mark = take.indexOf("intent.putExtra(ShareStreams.EXTRA_HANDLED, true)");
        int clip = take.indexOf("getClipData()");
        assertTrue(fresh >= 0 && mark > fresh && clip > mark);
        assertTrue(take.contains("getBooleanExtra(ShareStreams.EXTRA_HANDLED, false)"));
        String pending = body("public void takePendingShare(PluginCall call)");
        assertTrue("given once", pending.contains("pendingShare = null"));
        assertTrue("retained until the web layer listens",
            read(PLUGIN).contains("notifyListeners(\"mediaShare\", event, true)"));
    }

    @Test
    public void every_forwarded_uri_is_checked_again() throws IOException {
        String take = body("private void takeShare(Intent intent)");
        reparsesBeforeAccepting(take);
        assertTrue(take.contains("ImportLimits.MAX_FILES"));
        assertTrue(take.contains("addSource(\"share-\""));
        String share = read(SHARE_ACTIVITY);
        reparsesBeforeAccepting(share);
        assertTrue("only streams the ClipData carries", share.contains("ShareStreams.covered("));
        assertTrue(share.contains("ImportLimits.MAX_FILES"));
        assertTrue(share.contains("Intent.FLAG_GRANT_READ_URI_PERMISSION"));
        assertTrue(share.contains("ShareStreams.ACTION_MEDIA_SHARE"));
        assertFalse("the activity never opens a stream", share.contains("openInputStream"));
        assertFalse(share.contains("takePersistableUriPermission"));
    }

    @Test
    public void never_takes_a_persistable_grant() throws IOException {
        assertFalse(read(PLUGIN).contains("takePersistableUriPermission"));
    }

    @Test
    public void every_plugin_method_is_in_the_bridge() throws IOException {
        String bridge = read(BRIDGE);
        Matcher m = Pattern.compile("@PluginMethod\\s+public void (\\w+)\\(").matcher(read(PLUGIN));
        int methods = 0;
        while (m.find()) {
            methods++;
            assertTrue(m.group(1) + " is in the bridge", bridge.contains(m.group(1) + "("));
        }
        assertTrue("the plugin declares its five methods", methods >= 5);
    }

    @Test
    public void plugin_is_registered_after_the_player() throws IOException {
        String activity = read(ACTIVITY);
        int player = activity.indexOf("registerPlugin(MediaPlayerPlugin.class);");
        int imp = activity.indexOf("registerPlugin(MediaImportPlugin.class);");
        assertTrue(player >= 0 && imp > player);
    }
}
