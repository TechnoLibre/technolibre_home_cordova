package ca.erplibre.home;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.junit.Test;

/**
 * ChatPushPlugin.handleOnNewIntent skips only the launch intent that
 * BridgeActivity replays once the bridge is built, the very object the
 * plugin saw at load. Every other intent, a tap reaching the running
 * activity, goes through takeUrl and is emitted as pushOpen, whatever
 * another plugin did to the activity's intent before this one ran.
 */
public class ChatPushPluginLaunchTest {

    private static final String SRC = "src/main/java/ca/erplibre/home/ChatPushPlugin.java";

    private static String source() throws Exception {
        File file = new File(SRC);
        assertTrue(file.getAbsolutePath(), file.isFile());
        return new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
    }

    /** The body of the method declared by {@code signature}, up to its closing brace at 4 spaces. */
    private static String body(String src, String signature) {
        int start = src.indexOf(signature);
        assertTrue(signature, start >= 0);
        int end = src.indexOf("\n    }\n", start);
        assertTrue(signature + " has no end", end > start);
        return src.substring(start, end);
    }

    @Test
    public void theLaunchIntentItselfIsAReplay() {
        Object launch = new Object();
        assertTrue(ChatPushPlugin.replaysLaunch(launch, launch));
    }

    @Test
    public void aWarmTapIsNotAReplay() {
        Object launch = new Object();
        Object tap = new Object();
        assertFalse(ChatPushPlugin.replaysLaunch(launch, tap));
    }

    @Test
    public void withoutALaunchIntentNothingIsAReplay() {
        assertFalse(ChatPushPlugin.replaysLaunch(null, new Object()));
        assertFalse(ChatPushPlugin.replaysLaunch(null, null));
    }

    /**
     * Another plugin's handleOnNewIntent may set the new intent as the
     * activity's (setIntent) before this one runs: a comparison with
     * getIntent() then takes the warm tap for the launch and drops it.
     */
    @Test
    public void theGuardDoesNotCompareWithTheActivityIntent() throws Exception {
        String onNew = body(source(), "protected void handleOnNewIntent(Intent intent)");
        assertFalse(onNew, onNew.contains("getIntent()"));
        assertTrue(onNew, onNew.contains("replaysLaunch(launchIntent, intent)"));
    }

    @Test
    public void theLaunchIntentIsTheOneSeenAtLoad() throws Exception {
        String load = body(source(), "public void load()");
        assertTrue(load, load.contains("launchIntent = "));
        assertTrue(load, load.contains(".getIntent()"));
    }

    /** The plugin reads the activity's intent and never replaces it, so its guard is not another's trap. */
    @Test
    public void thePluginNeverReplacesTheActivityIntent() throws Exception {
        assertFalse(source().contains("setIntent("));
    }
}
