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
 * Source check on MediaKeyActivity, which needs a device to run. It is
 * MediaTagActivity with another source for the tag: two extras only, the
 * StartWait token checked before anything is parsed, the text read by
 * MediaTag.parse (never through the NFC launch guard), an album and
 * nothing else, and the screen turned on only under the deck's
 * showOverLockScreen option with its screen-off wake armed.
 */
public class MediaKeyActivitySourceTest {

    /** Gradle runs unit tests from the module directory. */
    private static final Path ACTIVITY =
        Paths.get("src/main/java/ca/erplibre/home/media/MediaKeyActivity.java");

    /** The activity's source without its comments, so that only code is checked. */
    private static String code() throws IOException {
        String src = new String(Files.readAllBytes(ACTIVITY), StandardCharsets.UTF_8);
        return src.replaceAll("(?s)/\\*.*?\\*/", "").replaceAll("//[^\n]*", "");
    }

    /** From {@code signature} up to the brace that closes its body. */
    private static String body(String src, String signature) {
        int at = src.indexOf(signature);
        assertTrue(signature + " exists", at >= 0);
        int depth = 0;
        for (int i = src.indexOf('{', at); i < src.length(); i++) {
            char c = src.charAt(i);
            if (c == '{') depth++;
            if (c == '}' && --depth == 0) return src.substring(at, i + 1);
        }
        throw new AssertionError(signature + " has no closing brace");
    }

    @Test
    public void extends_MediaTagActivity_and_reads_only_its_two_extras() throws IOException {
        String src = code();
        assertTrue(src.contains("public final class MediaKeyActivity extends MediaTagActivity"));
        assertTrue(src.contains("static final String EXTRA_TAG = \"ca.erplibre.home.media.KEY_TAG\""));
        assertTrue(src.contains("static final String EXTRA_TOKEN = \"ca.erplibre.home.media.KEY_TOKEN\""));
        Matcher extras = Pattern.compile("get\\w*Extra\\w*\\(([^,)]*)").matcher(src);
        int n = 0;
        while (extras.find()) {
            n++;
            String key = extras.group(1).trim();
            assertTrue(key, key.equals("EXTRA_TAG") || key.equals("EXTRA_TOKEN"));
        }
        assertTrue("both extras are read", n == 2);
        assertFalse(src.contains("getExtras()"));
        assertFalse(src.contains("getData()"));
        for (String forbidden : new String[] {"onCreate(", "com.getcapacitor", "WebView", "MainActivity"}) {
            assertFalse(forbidden, src.contains(forbidden));
        }
    }

    @Test
    public void parses_through_MediaTag_parse_never_NfcLaunchGuard() throws IOException {
        String src = code();
        String hook = body(src, "protected MediaTag tagFromIntent(");
        assertTrue(hook.contains("MediaTag.parse(intent.getStringExtra(EXTRA_TAG))"));
        for (String forbidden : new String[] {"NfcLaunchGuard", "MediaTagIntent", "ofRecord", "NfcPlugin"}) {
            assertFalse(forbidden, src.contains(forbidden));
        }
        String rebuilt = body(src, "protected void onRebuilt(");
        String inside = rebuilt.substring(rebuilt.indexOf('{') + 1, rebuilt.length() - 1);
        assertTrue("a rebuilt activity marks and runs nothing", inside.trim().isEmpty());
    }

    @Test
    public void refuses_every_action_but_an_album() throws IOException {
        String hook = body(code(), "protected MediaTag tagFromIntent(");
        int parse = hook.indexOf("MediaTag.parse(");
        int check = hook.indexOf("if (tag.action != MediaTag.Action.ALBUM)");
        assertTrue("the action is checked after the parse", parse >= 0 && check > parse);
        assertTrue("and refused", hook.indexOf("refuseTag();", check) > check);
        int caught = hook.indexOf("catch (IllegalArgumentException e)");
        assertTrue("a refused text is refused too", caught > parse && hook.indexOf("refuseTag();", caught) > caught);
        assertTrue(hook.indexOf("return tag;") > check);
    }

    @Test
    public void checks_StartWait_before_parsing() throws IOException {
        String hook = body(code(), "protected MediaTag tagFromIntent(");
        int wait = hook.indexOf("StartWait.shared().arrived(intent.getLongExtra(EXTRA_TOKEN, 0L))");
        assertTrue(wait >= 0);
        assertTrue("checked before the text is read", wait < hook.indexOf("MediaTag.parse("));
        int late = hook.indexOf("finish();", wait);
        assertTrue("a late start finishes", late > wait && late < hook.indexOf("MediaTag.parse("));
        assertTrue("and gives no tag", hook.indexOf("return null;", late) < hook.indexOf("MediaTag.parse("));
    }

    @Test
    public void turns_the_screen_on_only_under_showOverLockScreen_and_the_screen_off_wake() throws IOException {
        String src = code();
        String hook = body(src, "protected MediaTag tagFromIntent(");
        // The deck lit for music disarms the plugin's screen-off wake: the
        // album then starts with the phone left asleep.
        assertTrue(hook.replaceAll("\\s+", " ").contains(
            "if (DeckPowerOptions.of(this).albumKeyTurnsScreenOn(StreamDeckPlugin.screenOffWakeArmed())) { turnScreenOn(); }"));
        assertTrue("only after the token", hook.indexOf("turnScreenOn()") > hook.indexOf("StartWait.shared()"));
        String on = body(src, "private void turnScreenOn(");
        int check = on.indexOf("Build.VERSION.SDK_INT >= 27");
        int api = on.indexOf("setTurnScreenOn(true)");
        int flag = on.indexOf("FLAG_TURN_SCREEN_ON");
        assertTrue(check >= 0 && api > check && flag > api);
        assertTrue("called nowhere else", src.indexOf("turnScreenOn();") == src.lastIndexOf("turnScreenOn();"));
        for (String forbidden : new String[] {"requestDismissKeyguard", "FLAG_DISMISS_KEYGUARD"}) {
            assertFalse(forbidden, src.contains(forbidden));
        }
    }
}
