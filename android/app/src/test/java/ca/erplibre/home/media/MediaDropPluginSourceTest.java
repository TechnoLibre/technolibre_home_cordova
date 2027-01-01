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
 * Source check on MediaDropPlugin, whose page needs a Capacitor bridge, a
 * Wi-Fi network and a device. The page binds to the Wi-Fi address only and
 * opens under a VPN with a warning; it stops when the app leaves the
 * foreground, when that Wi-Fi network is lost and when the plugin is
 * destroyed; a build without the server rejects removed before anything
 * else; one page is open at a time; its album is a tree held with write.
 */
public class MediaDropPluginSourceTest {

    /** Gradle runs unit tests from the module directory. */
    private static final Path PLUGIN =
        Paths.get("src/main/java/ca/erplibre/home/media/MediaDropPlugin.java");

    private static final Path IMPORT_PLUGIN =
        Paths.get("src/main/java/ca/erplibre/home/media/MediaImportPlugin.java");

    private static final Path WIFI =
        Paths.get("src/main/java/ca/erplibre/home/WifiLink.java");

    private static final Path ACTIVITY =
        Paths.get("src/main/java/ca/erplibre/home/MainActivity.java");

    /** The TS bridge, from the module directory. */
    private static final Path BRIDGE = Paths.get("../../src/plugins/mediaDropPlugin.ts");

    private static String read(Path path) throws IOException {
        return new String(Files.readAllBytes(path), StandardCharsets.UTF_8);
    }

    /** From {@code signature} up to the first line closing a member body of the file at path. */
    private static String body(Path path, String signature) throws IOException {
        String src = read(path);
        int at = src.indexOf(signature);
        assertTrue(signature + " exists", at >= 0);
        return src.substring(at, src.indexOf("\n    }", at));
    }

    private static String body(String signature) throws IOException {
        return body(PLUGIN, signature);
    }

    @Test
    public void binds_the_wifi_address_only() throws IOException {
        String open = body("private void open(");
        int link = open.indexOf("WifiLink.read(");
        int server = open.indexOf("DropServers.open(new DropServers.Config(link.address,");
        assertTrue("the server is opened on the Wi-Fi address read", link >= 0 && server > link);
        String src = read(PLUGIN);
        assertFalse(src.contains("0.0.0.0"));
        assertFalse(src.contains("InetAddress.getByName"));
        assertFalse(src.contains("ServerSocket"));
        String wifi = read(WIFI);
        assertTrue(wifi.contains("public final class WifiLink"));
        assertTrue(wifi.contains("public static WifiLink read(Context ctx)"));
        assertTrue(wifi.contains("public final Network network;"));
        assertTrue(wifi.contains("public final Inet4Address address;"));
        assertTrue(wifi.contains("public final String ssid;"));
    }

    @Test
    public void a_vpn_opens_the_page_with_a_warning() throws IOException {
        String open = body("private void open(");
        int link = open.indexOf("WifiLink.read(");
        int vpn = open.indexOf("WifiLink.vpnActive(");
        int server = open.indexOf("DropServers.open(");
        assertTrue("the VPN is read once the Wi-Fi is known, before the page opens",
            link >= 0 && vpn > link && server > vpn);
        assertTrue("no Wi-Fi is still refused", open.contains("\"not_wifi\""));
        assertTrue("the answer says whether a VPN runs", read(PLUGIN).contains("put(\"vpn\", vpn)"));
        String check = body(WIFI, "public static boolean vpnActive(Context ctx)");
        assertTrue(check.contains("getAllNetworks()"));
        assertTrue(check.contains("NetworkCapabilities.TRANSPORT_VPN"));
        assertTrue("a refused read answers true", check.contains("catch (RuntimeException e) {\n            return true;"));
    }

    @Test
    public void stops_when_the_app_leaves_the_foreground() throws IOException {
        assertTrue(body("protected void handleOnStop()").contains("stopCurrent(STOP_LEFT_APP)"));
        assertTrue(read(PLUGIN).contains("STOP_LEFT_APP = \"left_app\""));
    }

    @Test
    public void stops_when_wifi_is_lost_and_on_destroy() throws IOException {
        String src = read(PLUGIN);
        assertTrue(src.contains("addTransportType(NetworkCapabilities.TRANSPORT_WIFI)"));
        assertTrue(src.contains("registerNetworkCallback("));
        String lost = body("public void onLost(Network network)");
        assertTrue(lost.contains("network.equals(opening.link.network)"));
        assertTrue(lost.contains("STOP_WIFI_LOST"));
        assertTrue(src.contains("STOP_WIFI_LOST = \"wifi_lost\""));
        assertTrue("the callback is removed once the page stops",
            body("public void stopped(String reason)").contains("unregisterNetworkCallback("));
        String destroy = body("protected void handleOnDestroy()");
        int stop = destroy.indexOf("stopCurrent(");
        int shutdown = destroy.indexOf("worker.shutdown()");
        assertTrue("the stop runs before the worker ends", stop >= 0 && shutdown > stop);
    }

    @Test
    public void removed_build_rejects_removed() throws IOException {
        String start = body("public void start(PluginCall call)");
        int removed = start.indexOf("if (!(BuildConfig.MEDIA_DROP && DropServers.AVAILABLE))");
        assertTrue(removed >= 0);
        assertTrue("checked before anything else", removed < start.indexOf("call.get"));
        assertTrue(start.contains("\"removed\""));
        assertTrue(body("public void available(PluginCall call)")
            .contains("BuildConfig.MEDIA_DROP && DropServers.AVAILABLE"));
    }

    @Test
    public void one_page_at_a_time() throws IOException {
        String start = body("public void start(PluginCall call)");
        assertTrue(start.contains("current.compareAndSet(null, opening)"));
        assertTrue(start.contains("\"busy\""));
        assertTrue(start.contains("worker.execute("));
        assertTrue("a page that stops frees the place",
            body("public void stopped(String reason)").contains("current.compareAndSet(this, null)"));
    }

    @Test
    public void targets_need_a_held_write_grant() throws IOException {
        String grants = body(IMPORT_PLUGIN, "static MediaUris.Allowed writeTrees(Context ctx)");
        assertTrue(grants.contains("isWritePermission()"));
        String start = body("public void start(PluginCall call)");
        assertTrue(start.contains("MediaImportPlugin.writeTrees(getContext()).tree(rootUri)"));
        assertTrue(start.contains("MediaUris.NOT_ALLOWED"));
        assertTrue(start.contains("ImportNames.folderName("));
        assertTrue(start.contains("\"folder_invalid\""));
        String open = body("private void open(");
        assertTrue(open.contains("new AlbumWriter("));
        assertTrue(open.contains("\"denied\""));
        assertTrue(open.contains("\"gone\""));
        assertFalse(read(PLUGIN).contains("takePersistableUriPermission"));
    }

    @Test
    public void the_photo_album_asks_storage_below_android_10_only() throws IOException {
        String src = read(PLUGIN);
        assertTrue(src.contains("@Permission(alias = MediaDropPlugin.STORAGE, strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE })"));
        String start = body("public void start(PluginCall call)");
        assertTrue(start.indexOf("target.optBoolean(\"photos\", false)") > start.indexOf("DropServers.AVAILABLE"));
        String photos = body("private void startPhotos(PluginCall call)");
        assertTrue(photos.contains("Build.VERSION.SDK_INT < MediaStorePhotos.SCOPED_SDK"));
        assertTrue(photos.contains("requestPermissionForAlias(STORAGE, call, \"storageAnswered\")"));
        assertTrue(body("private void storageAnswered(PluginCall call)").contains("\"storage_denied\""));
        assertTrue(body("private void openPhotos(PluginCall call)").contains("current.compareAndSet(null, opening)"));
        String open = body("private void open(");
        assertTrue(open.contains("new PhotoSink(new PhotoWriter(new MediaStorePhotos("));
        assertTrue(src.contains("answer.put(\"kind\", sink.kind());"));
        String store = read(Paths.get("src/main/java/ca/erplibre/home/media/MediaStorePhotos.java"));
        assertTrue(store.contains("RELATIVE_PATH = \"Pictures/ERPLibre/\""));
        assertTrue("hidden until written", store.contains("values.put(MediaStore.MediaColumns.IS_PENDING, 1);"));
        assertTrue("then published", store.contains("published.put(MediaStore.MediaColumns.IS_PENDING, 0);"));
        assertTrue(store.contains("getFD().sync()"));
        assertFalse("never the broad photo permission", store.contains("READ_MEDIA_IMAGES"));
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
        assertTrue("available, start and stop", methods == 3);
        assertTrue(bridge.contains("registerPlugin<MediaDropPluginApi>(\"MediaDrop\")"));
        assertTrue(read(PLUGIN).contains("@CapacitorPlugin(\n    name = \"MediaDrop\","));
    }

    @Test
    public void plugin_is_registered_after_the_import() throws IOException {
        String activity = read(ACTIVITY);
        int imp = activity.indexOf("registerPlugin(MediaImportPlugin.class);");
        int drop = activity.indexOf("registerPlugin(MediaDropPlugin.class);");
        assertTrue(imp >= 0 && drop > imp);
    }
}
