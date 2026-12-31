package ca.erplibre.home.media;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import org.junit.Test;

/**
 * ReceivedPhotosQuery and its plugin: the gallery lists the photo album's
 * own rows only, newest first, without the broad photo permission.
 */
public class ReceivedPhotosQueryTest {

    private static final Path PLUGIN = Paths.get("src/main/java/ca/erplibre/home/media/ReceivedPhotosPlugin.java");
    private static final Path BRIDGE = Paths.get("../../src/plugins/receivedPhotosPlugin.ts");
    private static final Path ACTIVITY = Paths.get("src/main/java/ca/erplibre/home/MainActivity.java");
    private static final Path MANIFEST = Paths.get("src/main/AndroidManifest.xml");

    private static String read(Path p) throws IOException {
        return new String(Files.readAllBytes(p), StandardCharsets.UTF_8);
    }

    @Test
    public void from_android_10_the_album_folder_and_the_apps_own_rows() {
        ReceivedPhotosQuery q = ReceivedPhotosQuery.of(29, "ca.example.app", "");
        assertEquals("relative_path=? AND owner_package_name=?", q.selection);
        assertArrayEquals(new String[] {"Pictures/ERPLibre/", "ca.example.app"}, q.args);
        assertEquals("date_added DESC, _id DESC", ReceivedPhotosQuery.SORT);
    }

    @Test
    public void below_android_10_the_folder_one_level_deep_by_path() {
        ReceivedPhotosQuery q = ReceivedPhotosQuery.of(28, "ca.example.app", "/storage/emulated/0/Pictures/ERPLibre");
        assertEquals("_data LIKE ? ESCAPE '\\' AND _data NOT LIKE ? ESCAPE '\\'", q.selection);
        assertArrayEquals(new String[] {"/storage/emulated/0/Pictures/ERPLibre/%",
            "/storage/emulated/0/Pictures/ERPLibre/%/%"}, q.args);
    }

    @Test
    public void like_wildcards_in_the_path_are_escaped() {
        assertEquals("/a\\_b/100\\%/c\\\\d", ReceivedPhotosQuery.like("/a_b/100%/c\\d"));
        ReceivedPhotosQuery q = ReceivedPhotosQuery.of(24, "p", "/x_y/");
        assertEquals("/x\\_y/%", q.args[0]);
    }

    @Test
    public void the_plugin_lists_without_the_broad_photo_permission_and_is_registered() throws IOException {
        String src = read(PLUGIN);
        assertTrue(src.contains("@CapacitorPlugin(name = \"ReceivedPhotos\")"));
        assertTrue(src.contains("ReceivedPhotosQuery.of("));
        assertTrue(src.contains("worker.execute("));
        assertFalse(src.contains("permission.READ_MEDIA_IMAGES"));
        assertFalse(src.contains("@Permission("));
        assertFalse(src.contains("requestPermission"));
        assertFalse("the broad photo permission is not declared", read(MANIFEST).contains("READ_MEDIA_IMAGES"));
        assertTrue(read(BRIDGE).contains("registerPlugin<ReceivedPhotosPluginApi>(\"ReceivedPhotos\")"));
        assertTrue(read(BRIDGE).contains("list("));
        assertTrue(read(ACTIVITY).contains("registerPlugin(ReceivedPhotosPlugin.class);"));
    }
}
