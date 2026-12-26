package ca.erplibre.home;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

/**
 * Source checks of what only a device with Shizuku runs: the option that
 * governs every name a reading shows, the thread a reading runs on, the
 * bind of the shell service and its end, and the descriptor that lets
 * Shizuku destroy the service it replaces.
 */
public class ShizukuPluginSourceTest {

    private static final String PLUGIN = "src/main/java/ca/erplibre/home/ShizukuPlugin.java";
    private static final String BRIDGE = "src/shizuku/java/ca/erplibre/home/ShizukuBridge.java";
    private static final String SERVICE = "src/shizuku/java/ca/erplibre/home/ShellService.java";

    private static String read(String path) throws IOException {
        return new String(Files.readAllBytes(Paths.get(path)), StandardCharsets.UTF_8);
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

    @Test
    public void option_governs_every_name() throws IOException {
        String ports = body(read(PLUGIN), "public void readPorts(PluginCall call)");
        int option = ports.indexOf("PackageVisibility.optionOn(");
        assertTrue("the option is read", option > 0);
        assertTrue(option < ports.indexOf("ShizukuBridge.call("));
        assertTrue(ports.contains("boolean names = PackageVisibility.optionOn(ctx);"));
        assertTrue(ports.contains("int arg = names ? ShellProtocol.FLAG_PACKAGES : 0;"));
        assertEquals(1, count(ports, "FLAG_PACKAGES"));
        assertTrue(ports.contains("ShizukuBridge.call(ctx, ShellProtocol.OP_PORTS, arg)"));
        assertTrue(ports.contains("PortsMath.view(r, NetworkLinks.read(), names)"));
    }

    @Test
    public void top_masks_names_with_the_option_off() throws IOException {
        String top = body(read(PLUGIN), "public void readTop(PluginCall call)");
        assertTrue(top.contains("onRead(call, () -> {"));
        int option = top.indexOf("boolean names = PackageVisibility.optionOn(ctx);");
        assertTrue("the option is read", option > 0);
        assertTrue(option < top.indexOf("ShizukuBridge.call(ctx, ShellProtocol.OP_TOP, 0)"));
        assertFalse(top.contains("ShizukuBridge.state("));
        // Option on: the first TOP_N ranks; option off: the hidden apps merged first, then TOP_N
        int on = top.indexOf("if (names) {");
        int off = top.indexOf("} else {", on);
        assertTrue(on > 0 && off > on);
        String onBranch = top.substring(on, off);
        String offBranch = top.substring(off, top.indexOf("\n                }", off));
        assertEquals(2, count(onBranch, "TopMath.limit("));
        assertFalse(onBranch.contains("maskHidden"));
        assertEquals(2, count(offBranch, "TopMath.maskHidden("));
        assertTrue(offBranch.contains("PackageVisibility.visible(ctx, "));
        assertFalse(offBranch.contains("TopMath.limit("));
        for (String b : new String[] {onBranch, offBranch}) assertEquals(2, count(b, "TopMath.TOP_N"));
        assertTrue(top.contains("TopMath.pageJson(r, cpu, ram, names, "));
        // The shell answers every rank: TOP_N applies in the app, after the masking
        assertTrue(read("src/main/java/ca/erplibre/home/ShellProtocol.java").contains("TopMath.read(run, Integer.MAX_VALUE)"));
    }

    @Test
    public void packages_refused_with_the_option_off() throws IOException {
        String packages = body(read(PLUGIN), "public void readPackages(PluginCall call)");
        assertTrue(packages.contains("onRead(call, () -> {"));
        int option = packages.indexOf("PackageVisibility.optionOn(");
        int refused = packages.indexOf("\"option_off\"");
        int call = packages.indexOf("ShizukuBridge.call(");
        assertTrue("the option is read", option > 0);
        assertTrue("option off is refused", refused > option);
        assertTrue("before the shell is called", call > refused);
        assertTrue(packages.contains("ShizukuBridge.call(ctx, ShellProtocol.OP_PACKAGES, user)"));
        assertTrue(packages.contains("android.os.Process.myUid() / PortsMath.PER_USER_RANGE"));
        // The gate is read once per reading, not once per dumped package
        assertTrue(packages.contains("PackageVisibility.visiblePredicate(ctx)"));
        assertFalse(packages.contains("PackageVisibility.visible(ctx, "));
        assertTrue(packages.contains("PackageDumpMath.complete(r, ctx.getPackageName())"));
        assertFalse(packages.contains("ShizukuBridge.state("));
    }

    @Test
    public void visible_predicate_reads_the_gate_once() throws IOException {
        String vis = read("src/main/java/ca/erplibre/home/PackageVisibility.java");
        String predicate = body(vis, "static Predicate<String> visiblePredicate(Context ctx)");
        int mode = predicate.indexOf("mode(ctx)");
        int set = predicate.indexOf("limitedSet(ctx)");
        int lambda = predicate.indexOf("->");
        assertTrue("the mode is read", mode > 0);
        assertTrue("the launcher set is built", set > mode);
        assertTrue("both before the predicate", lambda > set);
        assertFalse(predicate.substring(lambda).contains("(ctx)"));
    }

    @Test
    public void read_runs_off_the_main_thread() throws IOException {
        String plugin = read(PLUGIN);
        assertTrue(body(plugin, "public void readPorts(PluginCall call)").contains("onRead(call, () -> {"));
        String onRead = body(plugin, "private void onRead(PluginCall call, Runnable work)");
        assertTrue(onRead.contains("readExec.execute(() -> {"));
        // A RuntimeException of the work still ends the call
        int run = onRead.indexOf("work.run();");
        int caught = onRead.indexOf("catch (RuntimeException e)");
        assertTrue(run > 0 && caught > run);
        assertTrue(onRead.indexOf("call.reject(", caught) > caught);
    }

    @Test
    public void a_reading_reads_the_state_once() throws IOException {
        // ShizukuBridge.call reads the state itself and fails with the status
        String ports = body(read(PLUGIN), "public void readPorts(PluginCall call)");
        assertFalse(ports.contains("ShizukuBridge.state("));
        String call = body(read(BRIDGE), "static String call(Context ctx, int op, int arg)");
        assertEquals(1, count(call, "state(ctx)"));
    }

    @Test
    public void a_destroyed_plugin_binds_nothing_again() throws IOException {
        String destroy = body(read(PLUGIN), "protected void handleOnDestroy()");
        int release = destroy.indexOf("ShizukuBridge.release()");
        assertTrue(release > destroy.indexOf("readExec.shutdownNow()"));
        assertTrue(release > destroy.indexOf("stateExec.shutdownNow()"));
        String bridge = read(BRIDGE);
        String rel = body(bridge, "static void release()");
        assertTrue(rel.indexOf("released = true;") >= 0 && rel.indexOf("released = true;") < rel.indexOf("end();"));
        String bind = body(bridge, "private static IBinder bind(Context ctx)");
        int refused = bind.indexOf("if (released) throw new ShizukuMath.Failure(ShizukuMath.STATUS_BIND_FAILED);");
        assertTrue("a released bridge binds nothing", refused > 0 && refused < bind.indexOf("Shizuku.bindUserService("));
        int late = bind.indexOf("if (released) {", refused + 1);
        assertTrue("a bind that ends after release ends its service", late > bind.indexOf("latch.await("));
        assertTrue(bind.indexOf("end();", late) > late);
        assertTrue(body(bridge, "static void init(Context ctx, Runnable onChange)").contains("released = false;"));
        String connection = bridge.substring(bridge.indexOf("CONNECTION = new ServiceConnection()"));
        assertTrue(connection.substring(0, connection.indexOf("\n    };")).contains("if (released) end();"));
    }

    @Test
    public void bridge_destroys_its_service() throws IOException {
        String bridge = read(BRIDGE);
        String release = body(bridge, "private static void end()");
        assertTrue(release.contains("ShellProtocol.TX_DESTROY"));
        assertTrue(release.contains("Shizuku.unbindUserService(a, CONNECTION, true)"));
        assertFalse("release waits on no lock", release.contains("synchronized"));
        assertFalse(body(bridge, "static void release()").contains("synchronized"));
        String args = body(bridge, "private static UserServiceArgs args(Context ctx)");
        assertTrue(args.contains(".daemon(false)"));
        assertTrue(args.contains(".tag(ShizukuMath.SERVICE_TAG)"));
        assertTrue(args.contains(".processNameSuffix(ShizukuMath.PROCESS_SUFFIX)"));
        assertTrue(args.contains(".version(ShellProtocol.VERSION)"));
        assertTrue(args.contains("ShellService.class.getName()"));
    }

    @Test
    public void service_attaches_its_descriptor() throws IOException {
        String service = read(SERVICE);
        assertEquals(2, count(service, "attachInterface(null, ShellProtocol.DESCRIPTOR)"));
        assertTrue(body(service, "public ShellService()").contains("attachInterface(null, ShellProtocol.DESCRIPTOR)"));
        assertTrue(body(service, "public ShellService(Context ctx)")
            .contains("attachInterface(null, ShellProtocol.DESCRIPTOR)"));
        assertTrue(service.contains("public class ShellService extends Binder"));
        int write = service.indexOf("writeNoException()");
        assertTrue(write > 0 && write < service.indexOf("writeString("));
        int destroy = service.indexOf("if (code == ShellProtocol.TX_DESTROY)");
        String destroyBranch = service.substring(destroy, service.indexOf("}", destroy));
        assertTrue(destroyBranch.contains("System.exit(0)"));
        assertFalse(destroyBranch.contains("enforceInterface"));
        int readBranch = service.indexOf("if (code == ShellProtocol.TX_READ)");
        assertTrue(service.indexOf("data.enforceInterface(ShellProtocol.DESCRIPTOR)", readBranch) > readBranch);
    }

    @Test
    public void bridge_reads_the_reply_exception() throws IOException {
        String bridge = read(BRIDGE);
        String call = body(bridge, "static String call(Context ctx, int op, int arg)");
        int exception = call.indexOf("reply.readException()");
        assertTrue("the reply's exception is read", exception > 0);
        assertTrue(exception < call.indexOf("reply.readString()"));
        assertTrue(call.contains("data.writeInterfaceToken(ShellProtocol.DESCRIPTOR)"));
        assertTrue(call.contains("catch (RemoteException | RuntimeException e)"));
        assertTrue(call.contains("bind(ctx)"));
        String bind = body(bridge, "private static IBinder bind(Context ctx)");
        int lock = bind.indexOf("synchronized (BIND_LOCK)");
        assertTrue("one bind at a time", lock > 0);
        assertTrue(bind.indexOf("Shizuku.bindUserService(") > lock);
        assertTrue(bind.contains("ShizukuMath.BIND_TIMEOUT_MS"));
        assertTrue(bind.contains("catch (RuntimeException"));
        String connection = bridge.substring(bridge.indexOf("CONNECTION = new ServiceConnection()"));
        connection = connection.substring(0, connection.indexOf("\n    };"));
        assertFalse("the connection's callbacks take no lock", connection.contains("synchronized"));
    }
}
