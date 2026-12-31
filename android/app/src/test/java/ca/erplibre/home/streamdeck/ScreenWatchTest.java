package ca.erplibre.home.streamdeck;

import static org.junit.Assert.*;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

/**
 * ScreenWatch's reading of the screen broadcasts, and a source check on
 * StreamDeckPlugin, which needs a Capacitor bridge to run: the watch is
 * attached in load, detached in handleOnDestroy, each change reaches JS
 * as screenChanged {on, locked}, and the user unlocking as lockChanged
 * {locked}, the lock read then, with a resync of the lock poll.
 */
public class ScreenWatchTest {

    /** Gradle runs unit tests from the module directory. */
    private static final Path PLUGIN =
        Paths.get("src/main/java/ca/erplibre/home/streamdeck/StreamDeckPlugin.java");

    /** The method at signature, up to the brace that closes it at the signature's own indent. */
    private static String body(String src, String signature) {
        int at = src.indexOf(signature);
        assertTrue(signature + " exists", at >= 0);
        int line = src.lastIndexOf('\n', at) + 1;
        String indent = src.substring(line, at).replaceAll("[^ ].*", "");
        return src.substring(at, src.indexOf("\n" + indent + "}", at));
    }

    @Test
    public void screen_on_and_off_are_read_and_any_other_action_is_not() {
        assertEquals(Boolean.TRUE, ScreenWatch.screenOn("android.intent.action.SCREEN_ON"));
        assertEquals(Boolean.FALSE, ScreenWatch.screenOn("android.intent.action.SCREEN_OFF"));
        assertNull(ScreenWatch.screenOn("android.intent.action.USER_PRESENT"));
        assertNull(ScreenWatch.screenOn(null));
    }

    @Test
    public void only_user_present_reads_as_the_user_unlocking() {
        assertTrue(ScreenWatch.userPresent("android.intent.action.USER_PRESENT"));
        assertFalse(ScreenWatch.userPresent("android.intent.action.SCREEN_ON"));
        assertFalse(ScreenWatch.userPresent("android.intent.action.SCREEN_OFF"));
        assertFalse(ScreenWatch.userPresent(null));
    }

    @Test
    public void the_plugin_attaches_the_watch_in_load_and_detaches_it_on_destroy() throws IOException {
        String src = new String(Files.readAllBytes(PLUGIN), StandardCharsets.UTF_8);
        assertTrue(body(src, "public void load()").contains("screenWatch.attach("));
        assertTrue(body(src, "protected void handleOnDestroy()").contains("screenWatch.detach("));
    }

    @Test
    public void each_change_reaches_js_as_screen_changed() throws IOException {
        String src = new String(Files.readAllBytes(PLUGIN), StandardCharsets.UTF_8);
        assertTrue(src.contains("emitter.emit(\"screenChanged\", ev)"));
        String state = body(src, "public void screenState(PluginCall call)");
        assertTrue(state.contains("ret.put(\"on\", screenOnNow())"));
        assertTrue(body(src, "private boolean screenOnNow()").contains("isInteractive()"));
        assertTrue(state.contains("ret.put(\"locked\", deviceLocked())"));
    }

    @Test
    public void the_lock_is_read_from_the_keyguard_and_sent_on_each_change() throws IOException {
        String src = new String(Files.readAllBytes(PLUGIN), StandardCharsets.UTF_8);
        String locked = body(src, "private boolean deviceLocked()");
        assertTrue(locked.contains("isDeviceLocked()"));
        // A keyguard that cannot be read counts as locked.
        assertTrue(locked.contains("return true;"));
        // The lock is read once per event: the page and the native media
        // route get the same reading.
        String screen = body(src, "public void screen(boolean on)");
        assertTrue(screen.contains("boolean locked = deviceLocked();"));
        assertTrue(screen.contains("ev.put(\"locked\", locked)"));
        String present = body(src, "public void userPresent()");
        // The lock read at the unlock, and the poll's next reading sent
        // whatever it is.
        assertTrue(present.contains("boolean locked = deviceLocked();"));
        assertTrue(present.contains("ev.put(\"locked\", locked)"));
        assertTrue(present.contains("lockPoll.resync()"));
        assertTrue(present.contains("emit(\"lockChanged\", ev)"));
    }
}
