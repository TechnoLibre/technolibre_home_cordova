package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * Which streams of an audio or video share are forwarded and opened: a
 * content URI under the sender's read grant, from another app's provider
 * that is not one of the personal-data providers, and carried by the
 * intent's ClipData, which is what the grant covers.
 */
public class ShareStreamsTest {

    private static final String OWN = "ca.erplibre.home";
    private static final int GRANT = ShareStreams.FLAG_GRANT_READ_URI_PERMISSION;

    @Test
    public void own_provider_denied_authorities_and_missing_grant_are_refused() {
        assertEquals(0x00000001, ShareStreams.FLAG_GRANT_READ_URI_PERMISSION);
        assertFalse(ShareStreams.accepted("content", "ca.erplibre.home.fileprovider", GRANT, OWN));
        assertFalse(ShareStreams.accepted("content", "ca.erplibre.home", GRANT, OWN));
        assertFalse(ShareStreams.accepted("content", "CA.ERPLIBRE.HOME.FileProvider", GRANT, OWN));
        assertFalse(ShareStreams.accepted("content", "0@ca.erplibre.home.fileprovider", GRANT, OWN));
        assertFalse(ShareStreams.accepted("content", "CONTACTS", GRANT, OWN));
        assertFalse(ShareStreams.accepted("content", "com.android.contacts", GRANT, OWN));
        assertFalse(ShareStreams.accepted("content", "0@sms", GRANT, OWN));
        assertFalse(ShareStreams.accepted("content", "call_log", GRANT, OWN));
        for (String denied : new String[] {"icc", "mms", "mms-sms", "telephony", "com.android.calendar",
            "settings", "user_dictionary"}) {
            assertFalse(denied, ShareStreams.accepted("content", denied, GRANT, OWN));
        }
        assertFalse("no read grant", ShareStreams.accepted("content", "com.example.docs", 0, OWN));
        assertFalse("another flag only", ShareStreams.accepted("content", "com.example.docs", 0x2, OWN));
        assertFalse(ShareStreams.accepted("file", "com.example.docs", GRANT, OWN));
        assertFalse(ShareStreams.accepted(null, "com.example.docs", GRANT, OWN));
        assertFalse(ShareStreams.accepted("content", null, GRANT, OWN));
        assertFalse(ShareStreams.accepted("content", "", GRANT, OWN));
        assertFalse("a user prefix alone", ShareStreams.accepted("content", "0@", GRANT, OWN));

        assertTrue(ShareStreams.accepted("content", "media", GRANT, OWN));
        assertTrue(ShareStreams.accepted("CONTENT", "media", GRANT, OWN));
        assertTrue(ShareStreams.accepted("content", "com.android.providers.media.documents", GRANT, OWN));
        assertTrue(ShareStreams.accepted("content", "com.android.externalstorage.documents", GRANT, OWN));
        assertTrue(ShareStreams.accepted("content", "com.example.docs", GRANT | 0x40, OWN));
        assertTrue("a provider whose name only starts like the app's",
            ShareStreams.accepted("content", "ca.erplibre.homework", GRANT, OWN));
    }

    @Test
    public void only_clip_data_streams_are_covered() {
        String a = "content://com.example.docs/document/a";
        String b = "content://com.example.docs/document/b";
        String c = "content://com.example.docs/document/c";
        assertEquals(Arrays.asList(a, c), ShareStreams.covered(Arrays.asList(a, b, c), Arrays.asList(c, a)));
        assertEquals(Collections.<String>emptyList(),
            ShareStreams.covered(Collections.singletonList(b), Arrays.asList(a, null)));
        assertEquals(Collections.<String>emptyList(), ShareStreams.covered(Arrays.asList(a, null), null));
        List<String> twice = ShareStreams.covered(Arrays.asList(a, a, null), Collections.singletonList(a));
        assertEquals("a stream named twice is kept once", Collections.singletonList(a), twice);
        assertEquals(Collections.<String>emptyList(), ShareStreams.covered(null, Collections.singletonList(a)));
    }

    @Test
    public void the_forwarding_names_are_the_apps_own() {
        assertEquals("ca.erplibre.home.action.MEDIA_SHARE", ShareStreams.ACTION_MEDIA_SHARE);
        assertEquals("ca.erplibre.home.media.SHARE_NONCE", ShareStreams.EXTRA_NONCE);
        assertEquals("ca.erplibre.home.media.SHARE_HANDLED", ShareStreams.EXTRA_HANDLED);
        assertEquals("ca.erplibre.home.media.SHARE_DROPPED", ShareStreams.EXTRA_DROPPED);
    }

    @Test
    public void the_nonce_is_32_lower_hex_made_once() {
        assertTrue(ShareNonce.VALUE.matches("[0-9a-f]{32}"));
        assertEquals(ShareNonce.VALUE, ShareNonce.VALUE);
        assertTrue(ShareNonce.matches(ShareNonce.VALUE));
        assertFalse(ShareNonce.matches(null));
        assertFalse(ShareNonce.matches(""));
        String other = (ShareNonce.VALUE.charAt(0) == '0' ? "1" : "0") + ShareNonce.VALUE.substring(1);
        assertFalse(ShareNonce.matches(other));
        assertFalse(ShareNonce.matches(ShareNonce.VALUE.substring(1)));
        assertFalse(ShareNonce.matches(ShareNonce.VALUE + "0"));
    }
}
