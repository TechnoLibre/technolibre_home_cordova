package ca.erplibre.home.track;

import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

/**
 * Source check on the tap of the recording notification, whose PendingIntent
 * needs a device to inspect: the notification's content intent opens the
 * entry it records on the map through ChatPushOpen, whose intent targets
 * MainActivity with the path and the open key as extras, the flags that
 * bring the existing task forward, and an immutable PendingIntent; the
 * activity is singleTask, so a tap never starts a second instance.
 */
public class TrackNotificationOpenSourceTest {

    /** Gradle runs unit tests from the module directory. */
    private static final Path SERVICE = Paths.get("src/main/java/ca/erplibre/home/track/TrackRecorderService.java");
    private static final Path OPEN = Paths.get("src/main/java/ca/erplibre/home/chatpush/ChatPushOpen.java");
    private static final Path MANIFEST = Paths.get("src/main/AndroidManifest.xml");

    private static String read(Path path) throws IOException {
        return new String(Files.readAllBytes(path), StandardCharsets.UTF_8);
    }

    /** From {@code signature} up to the brace that closes its body. */
    private static String body(Path path, String signature) throws IOException {
        String src = read(path);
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
    public void the_notification_opens_its_entry_on_the_map() throws IOException {
        String build = body(SERVICE, "private Notification buildNotification()");
        assertTrue("the entry is read from the preferences", build.contains("prefs.getString(K_ENTRY_ID, null)"));
        assertTrue("the tap opens the entry's track on the map",
                build.contains(".setContentIntent(ChatPushOpen.mapTrack(this, entryId))"));
        assertTrue("the Stop button stays", build.contains("getString(R.string.track_stop), stopPending)"));
    }

    @Test
    public void the_map_intent_is_the_notification_open_intent() throws IOException {
        String mapTrack = body(OPEN, "public static PendingIntent mapTrack(Context c, String entryId)");
        assertTrue(mapTrack.contains("return intent(c, mapTrackPath(entryId));"));
    }

    @Test
    public void the_open_intent_targets_main_activity_with_its_extras_and_immutable_flags() throws IOException {
        String intent = body(OPEN, "static PendingIntent intent(Context c, String url)");
        assertTrue(intent.contains("new Intent(c, ca.erplibre.home.MainActivity.class)"));
        assertTrue(intent.contains(".putExtra(EXTRA_URL, url)"));
        assertTrue(intent.contains(".putExtra(EXTRA_KEY, openKey(c))"));
        assertTrue(intent.contains("Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP"));
        assertTrue(intent.contains("PendingIntent.getActivity("));
        assertTrue(intent.contains("PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE"));
    }

    @Test
    public void the_activity_is_single_task() throws IOException {
        String manifest = read(MANIFEST);
        int activity = manifest.indexOf("android:name=\".MainActivity\"");
        assertTrue("MainActivity is declared", activity >= 0);
        int end = manifest.indexOf('>', activity);
        assertTrue(manifest.substring(activity, end).contains("android:launchMode=\"singleTask\""));
    }
}
