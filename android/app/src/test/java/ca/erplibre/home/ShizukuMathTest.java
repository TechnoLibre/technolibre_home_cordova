package ca.erplibre.home;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * The Shizuku status rule and uid kind, and source checks of what only a
 * device runs: the -PnoShizuku flag and its removal manifest, the exported
 * provider, the stub against the real bridge, the exceptions every Shizuku
 * call may throw, and the threads the plugin reads the state on.
 */
public class ShizukuMathTest {

    private static final String REAL = "src/shizuku/java/ca/erplibre/home/ShizukuBridge.java";
    private static final String STUB = "src/noshizuku/java/ca/erplibre/home/ShizukuBridge.java";
    private static final String PLUGIN = "src/main/java/ca/erplibre/home/ShizukuPlugin.java";
    private static final String MAIN_MANIFEST = "src/main/AndroidManifest.xml";
    private static final String REMOVAL_MANIFEST = "src/noshizuku/AndroidManifest.xml";

    /** A static method declaration: its name and its parameter list. */
    private static final Pattern STATIC_METHOD =
        Pattern.compile("static\\s+[\\w.<>\\[\\]]+\\s+(\\w+)\\s*\\(([^)]*)\\)");

    private static String read(String path) throws IOException {
        return new String(Files.readAllBytes(Paths.get(path)), StandardCharsets.UTF_8);
    }

    private static List<Path> javaFiles(String dir) throws IOException {
        try (Stream<Path> walk = Files.walk(Paths.get(dir))) {
            return walk.filter(p -> p.toString().endsWith(".java")).collect(Collectors.toList());
        }
    }

    /** From {@code signature} up to the first line closing a member body. */
    private static String body(String src, String signature) {
        int at = src.indexOf(signature);
        assertTrue(signature + " exists", at >= 0);
        return src.substring(at, src.indexOf("\n    }", at));
    }

    private static int count(String haystack, String needle) {
        int n = 0;
        for (int at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) n++;
        return n;
    }

    /** The non-private static method declarations of {@code src}, whitespace collapsed. */
    private static Set<String> staticSignatures(String src) {
        Set<String> out = new TreeSet<>();
        Matcher m = STATIC_METHOD.matcher(src);
        while (m.find()) {
            int line = src.lastIndexOf('\n', m.start()) + 1;
            if (src.substring(line, m.start()).contains("private")) continue;
            out.add((m.group(1) + "(" + m.group(2) + ")").replaceAll("\\s+", " "));
        }
        return out;
    }

    /** The bodies of the static methods of {@code src}, each from its declaration to its closing line. */
    private static List<String> staticBodies(String src) {
        List<String> out = new ArrayList<>();
        Matcher m = STATIC_METHOD.matcher(src);
        while (m.find()) {
            int end = src.indexOf("\n    }", m.start());
            out.add(src.substring(m.start(), end < 0 ? src.length() : end));
        }
        return out;
    }

    // ── Status and uid ───────────────────────────────────────────────────────

    @Test
    public void status_for_each_state() {
        assertEquals("removed", ShizukuMath.status(false, true, true, false, true, false));
        assertEquals("not_installed", ShizukuMath.status(true, false, false, false, false, false));
        assertEquals("not_running", ShizukuMath.status(true, true, false, false, false, false));
        assertEquals("unsupported", ShizukuMath.status(true, true, true, true, false, false));
        assertEquals("granted", ShizukuMath.status(true, true, true, false, true, false));
        assertEquals("denied", ShizukuMath.status(true, true, true, false, false, true));
        assertEquals("not_granted", ShizukuMath.status(true, true, true, false, false, false));
    }

    @Test
    public void binder_alive_wins_over_installed() {
        assertEquals("granted", ShizukuMath.status(true, false, true, false, true, false));
    }

    @Test
    public void uid_kind() {
        assertEquals("shell", ShizukuMath.uidKind(2000));
        assertEquals("root", ShizukuMath.uidKind(0));
        assertEquals("other", ShizukuMath.uidKind(1000));
    }

    @Test
    public void state_json_carries_nulls() throws JSONException {
        JSONObject s = ShizukuMath.stateJson(false, "removed", null, null);
        assertFalse(s.getBoolean("inBuild"));
        assertEquals("removed", s.getString("status"));
        assertTrue(s.isNull("uid"));
        assertTrue(s.isNull("version"));
        JSONObject g = ShizukuMath.stateJson(true, "granted", 2000, 13);
        assertEquals(2000, g.getInt("uid"));
        assertEquals(13, g.getInt("version"));
    }

    @Test
    public void constants() {
        assertEquals("moe.shizuku.privileged.api", ShizukuMath.SHIZUKU_PACKAGE);
        assertEquals(4827, ShizukuMath.REQUEST_CODE);
        assertEquals(1_500, ShizukuMath.BINDER_WAIT_MS);
        assertEquals(100, ShizukuMath.BINDER_POLL_MS);
        assertEquals(10_000, ShizukuMath.BIND_TIMEOUT_MS);
        assertEquals(60_000, ShizukuMath.REQUEST_TIMEOUT_MS);
        assertEquals(3, ShizukuMath.READS_THREADS);
        assertEquals("erplibre-shell", ShizukuMath.SERVICE_TAG);
        assertEquals("shell", ShizukuMath.PROCESS_SUFFIX);
        ShizukuMath.Failure f = new ShizukuMath.Failure("not_running");
        assertEquals("not_running", f.code);
    }

    // ── The build flag and the manifests ─────────────────────────────────────

    @Test
    public void no_shizuku_flag_swaps_sources_and_strips_the_manifest() throws IOException {
        String gradle = read("build.gradle");
        assertTrue(gradle.contains("def shizuku = !project.hasProperty('noShizuku')"));
        assertTrue(gradle.contains("buildConfigField \"boolean\", \"SHIZUKU\", \"${shizuku}\""));
        assertTrue(gradle.contains("addStaticSourceDirectory(shizuku ? 'src/shizuku/java' : 'src/noshizuku/java')"));
        assertTrue(gradle.contains("addStaticManifestFile('src/noshizuku/AndroidManifest.xml')"));
        int deps = gradle.indexOf("\ndependencies {");
        assertTrue("dependencies block", deps > 0);
        int open = gradle.indexOf("if (shizuku) {", deps);
        assertTrue("conditional dependencies", open > 0);
        String block = gradle.substring(open, gradle.indexOf('}', open));
        assertTrue(block.contains("implementation \"dev.rikka.shizuku:api:13.1.5\""));
        assertTrue(block.contains("implementation \"dev.rikka.shizuku:provider:13.1.5\""));
        assertEquals(2, count(gradle, "dev.rikka.shizuku"));
        String removal = read(REMOVAL_MANIFEST);
        assertTrue(removal.contains("rikka.shizuku.ShizukuProvider"));
        assertTrue(removal.contains("<uses-permission\n        android:name=\"moe.shizuku.manager.permission.API_V23\""));
        assertTrue(removal.contains("moe.shizuku.client.V3_SUPPORT"));
        assertEquals(3, count(removal, "tools:node=\"remove\""));
    }

    @Test
    public void provider_is_exported_behind_interact_across_users_full() throws IOException {
        String manifest = read(MAIN_MANIFEST);
        int at = manifest.indexOf("android:name=\"rikka.shizuku.ShizukuProvider\"");
        assertTrue("Shizuku provider declared", at > 0);
        int start = manifest.lastIndexOf("<provider", at);
        String provider = manifest.substring(start, manifest.indexOf("/>", at));
        assertTrue(provider.contains("android:exported=\"true\""));
        assertTrue(provider.contains("android:permission=\"android.permission.INTERACT_ACROSS_USERS_FULL\""));
        assertTrue(provider.contains("android:authorities=\"${applicationId}.shizuku\""));
        assertTrue(provider.contains("android:multiprocess=\"false\""));
        int file = manifest.indexOf("android:name=\"androidx.core.content.FileProvider\"");
        String fileProvider = manifest.substring(file, manifest.indexOf("</provider>", file));
        assertTrue(fileProvider.contains("android:exported=\"false\""));
        int queries = manifest.indexOf("<queries>");
        String q = manifest.substring(queries, manifest.indexOf("</queries>", queries));
        assertTrue(q.contains("<package android:name=\"moe.shizuku.privileged.api\" />"));
        assertTrue(manifest.contains("<uses-permission android:name=\"moe.shizuku.manager.permission.API_V23\" />"));
    }

    // ── The real bridge and its stub ─────────────────────────────────────────

    @Test
    public void stub_matches_the_bridge_signatures() throws IOException {
        Set<String> real = staticSignatures(read(REAL));
        assertTrue("the bridge declares its API", real.size() >= 4);
        assertTrue(real.contains("init(Context ctx, Runnable onChange)"));
        assertTrue(real.contains("state(Context ctx)"));
        assertTrue(real.contains("request(Context ctx)"));
        assertTrue(real.contains("release()"));
        assertEquals(real, staticSignatures(read(STUB)));
    }

    @Test
    public void stub_touches_no_shizuku_class() throws IOException {
        List<Path> files = javaFiles("src/noshizuku/java");
        assertFalse("the stub exists", files.isEmpty());
        for (Path p : files) {
            String code = read(p.toString());
            for (String banned : new String[] {"rikka.", "moe.shizuku", "ProcessBuilder", "Runtime.getRuntime"}) {
                assertFalse(p + " names " + banned, code.contains(banned));
            }
        }
    }

    @Test
    public void only_the_shizuku_source_set_imports_rikka() throws IOException {
        for (Path p : javaFiles("src/main/java")) {
            String code = read(p.toString());
            assertFalse(p.toString(), code.contains("import rikka."));
            assertFalse(p.toString(), code.contains("import moe.shizuku"));
        }
        assertTrue(read(REAL).contains("import rikka.shizuku.Shizuku;"));
    }

    @Test
    public void bridge_catches_runtime_exceptions() throws IOException {
        String real = read(REAL);
        assertTrue(real.contains("catch (RuntimeException"));
        assertFalse(real.contains("catch (IllegalStateException"));
        int calling = 0;
        for (String method : staticBodies(real)) {
            if (!method.contains("Shizuku.")) continue;
            calling++;
            assertTrue(method.substring(0, method.indexOf('(')), method.contains("catch (RuntimeException"));
        }
        assertTrue("methods call Shizuku", calling >= 3);
    }

    // ── The plugin's threads ─────────────────────────────────────────────────

    @Test
    public void state_runs_off_the_main_thread() throws IOException {
        String plugin = read(PLUGIN);
        String change = body(plugin, "private void onShizukuChange()");
        int exec = change.indexOf("stateExec.execute(");
        assertTrue("onShizukuChange posts to stateExec", exec > 0);
        assertTrue(change.indexOf("notifyListeners(") > exec);
        assertEquals(1, count(change, "notifyListeners("));
        String state = body(read(REAL), "static JSONObject state(Context ctx)");
        assertTrue(state.contains("pingBinder"));
        assertFalse(state.contains("addBinderReceivedListener"));
        assertTrue(plugin.contains("ExecutorService stateExec = Executors.newSingleThreadExecutor()"));
        assertTrue(plugin.contains("ExecutorService readExec = Executors.newFixedThreadPool(ShizukuMath.READS_THREADS)"));
    }

    @Test
    public void pending_requests_end_on_death_and_timeout() throws IOException {
        String plugin = read(PLUGIN);
        String change = body(plugin, "private void onShizukuChange()");
        assertTrue(change.contains("endPending("));
        assertTrue(plugin.contains("ShizukuMath.REQUEST_TIMEOUT_MS"));
        assertTrue(plugin.contains("ScheduledExecutorService"));
        String init = body(read(REAL), "static void init(Context ctx, Runnable onChange)");
        assertTrue(init.contains("addBinderDeadListener("));
        assertTrue(init.contains("addBinderReceivedListenerSticky("));
        assertTrue(init.contains("addRequestPermissionResultListener("));
        assertTrue(init.contains("onChange"));
    }

    @Test
    public void plugin_is_registered() throws IOException {
        String main = read("src/main/java/ca/erplibre/home/MainActivity.java");
        int security = main.indexOf("registerPlugin(SecurityPlugin.class)");
        assertTrue(security > 0);
        assertTrue(main.indexOf("registerPlugin(ShizukuPlugin.class)") > security);
        String plugin = read(PLUGIN);
        assertTrue(plugin.contains("@CapacitorPlugin(name = \"ShizukuPlugin\")"));
        assertTrue(body(plugin, "public void load()").contains("ShizukuBridge.init("));
        assertTrue(body(plugin, "protected void handleOnDestroy()").contains("ShizukuBridge.release()"));
    }
}
