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
 * Source checks of MediaSyncPlugin, whose calls need a Capacitor bridge and
 * a device: what JavaScript may name (library URIs, a held write tree, a
 * checked folder name, checked download files), the key kept in memory
 * only, a removed build refusing everything but available, and a hash that
 * runs on its own thread and can be cancelled.
 */
public class MediaSyncPluginSourceTest {

    private static final Path PLUGIN = Paths.get("src/main/java/ca/erplibre/home/media/MediaSyncPlugin.java");
    private static final Path KEYS = Paths.get("src/main/java/ca/erplibre/home/media/TransferKeys.java");
    private static final Path ACTIVITY = Paths.get("src/main/java/ca/erplibre/home/MainActivity.java");

    private static String read(Path p) throws IOException {
        return new String(Files.readAllBytes(p), StandardCharsets.UTF_8);
    }

    private static String body(String signature) throws IOException {
        String src = read(PLUGIN);
        int at = src.indexOf(signature);
        assertTrue(signature + " exists", at >= 0);
        return src.substring(at, src.indexOf("\n    }", at));
    }

    @Test
    public void uploads_take_uris_the_library_may_read() throws IOException {
        String up = body("public void enqueueUpload(PluginCall call)");
        int check = up.indexOf("MediaLibraryPlugin.readAllowed(getContext())");
        int item = up.indexOf(".item(");
        int reject = up.indexOf("MediaUris.NOT_ALLOWED");
        int enqueue = up.indexOf("enqueue(call, jobs)");
        assertTrue(check >= 0 && item > check && reject > item && enqueue > reject);
        assertTrue(body("private void enqueue(PluginCall call").contains("MediaTransfers.enqueue("));
    }

    @Test
    public void downloads_need_a_held_write_tree() throws IOException {
        String down = body("public void enqueueDownload(PluginCall call)");
        assertTrue(down.contains("MediaImportPlugin.writeTrees(getContext()).tree(rootUri)"));
        assertTrue(down.indexOf("tree(rootUri)") < down.indexOf("enqueue(call, jobs)"));
    }

    @Test
    public void a_new_album_name_goes_through_folder_name() throws IOException {
        String down = body("public void enqueueDownload(PluginCall call)");
        assertTrue(down.contains("ImportNames.folderName(newAlbum)"));
        assertTrue(down.contains("\"folder_invalid\""));
    }

    @Test
    public void downloads_validate_every_file_natively() throws IOException {
        String down = body("public void enqueueDownload(PluginCall call)");
        assertTrue(down.contains("MediaSyncArgs.downloadFile("));
        assertTrue(down.indexOf("MediaSyncArgs.downloadFile(") < down.indexOf("enqueue(call, jobs)"));
    }

    @Test
    public void set_server_checks_the_key_shape() throws IOException {
        String set = body("public void setServer(PluginCall call)");
        int check = set.indexOf("MediaSyncArgs.serverKey(");
        int put = set.indexOf("TransferKeys.put(");
        assertTrue(check >= 0 && put > check);
        assertTrue(set.substring(check, put).contains("\"invalid_arguments\""));
        assertTrue(set.indexOf("MediaTransfers.keyChanged(") > put);
    }

    @Test
    public void the_key_stays_in_memory() throws IOException {
        for (Path p : new Path[] {PLUGIN, KEYS}) {
            String src = read(p);
            assertFalse(p.toString(), src.contains("getSharedPreferences"));
            assertFalse(p.toString(), src.contains("FileOutputStream"));
            assertFalse(p.toString(), src.contains("putString(\"key\""));
            assertFalse(p.toString(), src.contains("Log."));
        }
    }

    @Test
    public void key_needed_is_retained_until_consumed() throws IOException {
        assertTrue(read(PLUGIN).contains("notifyListeners(name, JSObject.fromJSONObject(data), \"keyNeeded\".equals(name))"));
    }

    @Test
    public void hashing_runs_on_its_own_thread_and_is_cancellable() throws IOException {
        String src = read(PLUGIN);
        assertTrue(src.contains("private final ExecutorService hashing = Executors.newSingleThreadExecutor();"));
        String hash = body("public void hashFiles(PluginCall call)");
        assertTrue(hash.contains("hashing.execute("));
        assertTrue(body("private void hashAll(").contains("StreamHash.sha256("));
        assertTrue(body("private void hashAll(").contains("MediaLibraryPlugin.readAllowed(getContext())"));
        assertTrue(body("public void cancelHash(PluginCall call)").contains(".set(true)"));
    }

    @Test
    public void a_removed_build_rejects_removed() throws IOException {
        String src = read(PLUGIN);
        assertTrue(src.contains("BuildConfig.MEDIA_ODOO && MediaTransfers.AVAILABLE"));
        Matcher m = Pattern.compile("@PluginMethod\\s+public void (\\w+)\\(PluginCall call\\) \\{\\n([^\\n]*)")
            .matcher(src);
        int methods = 0;
        while (m.find()) {
            methods++;
            if (m.group(1).equals("available")) continue;
            assertTrue(m.group(1), m.group(2).contains("if (removed(call)) return;"));
        }
        assertTrue("methods: " + methods, methods >= 16);
        assertTrue(body("private boolean removed(PluginCall call)").contains("call.reject(\"removed\""));
    }

    @Test
    public void delete_local_needs_a_held_write_tree_and_a_document_uri() throws IOException {
        String del = body("private void deleteOne(PluginCall call, String uri)");
        int item = del.indexOf("MediaImportPlugin.writeTrees(getContext()).item(uri)");
        int dir = del.indexOf("Document.MIME_TYPE_DIR");
        int kind = del.indexOf("MediaKinds.kindOf(");
        int delete = del.indexOf("DocumentsContract.deleteDocument(");
        assertTrue(item >= 0 && dir > item && kind > item && delete > dir && delete > kind);
        assertFalse(del.contains(".tree(uri)"));
    }

    @Test
    public void a_job_info_carries_what_the_hash_cache_needs_and_no_key() throws IOException {
        String info = body("static JSObject info(TransferJob j)");
        for (String k : new String[] {"\"uri\"", "\"mtime\"", "\"size\"", "\"sha256\"", "\"localAlbumId\"", "\"processed\""}) {
            assertTrue(k, info.contains("o.put(" + k));
        }
        assertFalse(info.contains("\"key\""));
    }

    @Test
    public void no_persistable_grant_is_taken() throws IOException {
        assertFalse(read(PLUGIN).contains("takePersistableUriPermission"));
    }

    @Test
    public void is_registered_after_media_drop() throws IOException {
        String act = read(ACTIVITY);
        int drop = act.indexOf("registerPlugin(MediaDropPlugin.class);");
        int sync = act.indexOf("registerPlugin(MediaSyncPlugin.class);");
        assertTrue(drop >= 0 && sync > drop);
    }
}
