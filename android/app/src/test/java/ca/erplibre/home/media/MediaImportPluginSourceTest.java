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
 * method has its bridge function, and the plugin is registered.
 */
public class MediaImportPluginSourceTest {

    /** Gradle runs unit tests from the module directory. */
    private static final Path PLUGIN =
        Paths.get("src/main/java/ca/erplibre/home/media/MediaImportPlugin.java");

    private static final Path ACTIVITY =
        Paths.get("src/main/java/ca/erplibre/home/MainActivity.java");

    /** The TS bridge, from the module directory. */
    private static final Path BRIDGE = Paths.get("../../src/plugins/mediaImportPlugin.ts");

    private static String read(Path path) throws IOException {
        return new String(Files.readAllBytes(path), StandardCharsets.UTF_8);
    }

    /** From {@code signature} up to the first line closing a member body. */
    private static String body(String signature) throws IOException {
        String src = read(PLUGIN);
        int at = src.indexOf(signature);
        assertTrue(signature + " exists", at >= 0);
        return src.substring(at, src.indexOf("\n    }", at));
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
        String grants = body("private MediaUris.Allowed writeTrees()");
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
