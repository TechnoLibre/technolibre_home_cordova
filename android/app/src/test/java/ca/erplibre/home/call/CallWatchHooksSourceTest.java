package ca.erplibre.home.call;

import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

/**
 * Where the plugins hand the bus and the calls to CallWatch: read in their
 * sources, since a Capacitor Plugin does not run on the JVM.
 */
public class CallWatchHooksSourceTest {

    /** Gradle runs unit tests from the module directory. */
    private static final Path SOCKET = Paths.get("src/main/java/ca/erplibre/home/ChatSocketPlugin.java");
    private static final Path CALL = Paths.get("src/main/java/ca/erplibre/home/call/CallPlugin.java");
    private static final Path TELECOM = Paths.get("src/main/java/ca/erplibre/home/call/CallTelecomBackend.java");
    private static final Path LEGACY = Paths.get("src/main/java/ca/erplibre/home/call/CallLegacyBackend.java");

    private static String body(Path path, String signature) throws IOException {
        String src = new String(Files.readAllBytes(path), StandardCharsets.UTF_8);
        int at = src.indexOf(signature);
        assertTrue(signature + " exists", at >= 0);
        return src.substring(at, src.indexOf("\n    }", at));
    }

    private static void before(String body, String first, String then) {
        int a = body.indexOf(first);
        int b = body.indexOf(then);
        assertTrue(first + " is there", a >= 0);
        assertTrue(then + " is there", b >= 0);
        assertTrue(first + " comes before " + then, a < b);
    }

    @Test
    public void thePageOpeningAnAccountTakesItBeforeItsSocketConnects() throws IOException {
        String open = body(SOCKET, "public void open(PluginCall call)");
        before(open, "CallWatch.get(getContext()).pageOpens(id, this)", "newWebSocket(");
    }

    @Test
    public void theDestroyedPageHandsItsAccountsOverOnceItsSocketsAreCancelled() throws IOException {
        String destroy = body(SOCKET, "protected void handleOnDestroy()");
        before(destroy, "ChatSockets.cancelAll(", "CallWatch.get(getContext()).pageGone(this)");
    }

    @Test
    public void theWatchConfigReachesTheWatch() throws IOException {
        assertTrue(body(CALL, "public void watch(PluginCall call)").contains("CallWatch.get(getContext()).configure("));
    }

    @Test
    public void anAnswerAndAConnectingOrActiveCallMarkTheInvitationAnswered() throws IOException {
        String emit = body(CALL, "public static void emit(JSObject ev, boolean keep)");
        assertTrue(emit.contains("CallInvitations.get().answered(callId)"));
        String state = body(CALL, "public void setState(PluginCall call)");
        before(state, "\"connecting\".equals(state) || \"active\".equals(state)", "CallInvitations.get().answered(callId)");
    }

    @Test
    public void bothBackendsHandTheEndOfTheHeldCallToTheWatchBeforeTheSessionDrops() throws IOException {
        for (Path p : new Path[] {TELECOM, LEGACY}) {
            String end = body(p, "void end(String callId, String cause)");
            before(end, "p.ended(callId, cause, CallSession.live())", "CallSession.drop(callId)");
            String hook = body(p, "public void ended(String callId, String cause, NativeSession live)");
            assertTrue(p.toString(), hook.contains("CallWatch.callEnded(callId, cause, live)"));
        }
    }
}
