package ca.erplibre.home.media;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Which streams of an audio or video share MediaShareActivity forwards and
 * MediaImportPlugin opens, with no Android type in a signature so it runs
 * under JUnit.
 *
 * A stream is read with the app's identity, so it must come under the
 * sender's own read grant: with FLAG_GRANT_READ_URI_PERMISSION the system
 * checks, when the sender starts the activity, that the sender may read
 * the URI before granting it. The grant covers the intent's ClipData URIs,
 * never EXTRA_STREAM itself (covered). The app's own providers and the
 * providers of personal data (contacts, call log, messages, calendar,
 * settings) are refused even with a grant. MediaStore ("media") and the
 * documents providers are accepted: a share copies a file the person
 * already has into a folder of their own and returns nothing to the
 * sender, and its bytes must still pass MediaSniff.
 *
 * The forward from MediaShareActivity to MainActivity carries
 * ACTION_MEDIA_SHARE, the process nonce under EXTRA_NONCE (ShareNonce),
 * the number of streams over ImportLimits.MAX_FILES under EXTRA_DROPPED,
 * and the kept URIs as its ClipData with the read grant. EXTRA_HANDLED
 * marks an intent whose share already reached the plugin.
 */
final class ShareStreams {

    /** Action of the forwarded share; MainActivity has no filter for it, so only an explicit intent reaches it. */
    static final String ACTION_MEDIA_SHARE = "ca.erplibre.home.action.MEDIA_SHARE";
    /** String extra of the forwarded share: ShareNonce.VALUE. */
    static final String EXTRA_NONCE = "ca.erplibre.home.media.SHARE_NONCE";
    /** Boolean extra set on a forwarded share once the plugin took it. */
    static final String EXTRA_HANDLED = "ca.erplibre.home.media.SHARE_HANDLED";
    /** Int extra of the forwarded share: the streams left out past ImportLimits.MAX_FILES. */
    static final String EXTRA_DROPPED = "ca.erplibre.home.media.SHARE_DROPPED";

    /** {@code Intent.FLAG_GRANT_READ_URI_PERMISSION}, kept here as a plain int. */
    static final int FLAG_GRANT_READ_URI_PERMISSION = 0x00000001;

    /** Providers of personal data, never read for a sender, grant or not. */
    private static final Set<String> DENIED = new HashSet<>(Arrays.asList(
        "call_log", "contacts", "com.android.contacts", "icc", "sms", "mms", "mms-sms", "telephony",
        "com.android.calendar", "settings", "user_dictionary"));

    private ShareStreams() {}

    /**
     * @param scheme the stream's scheme, as the re-parsed URI reads it
     * @param authority the stream's authority, as the re-parsed URI reads it
     * @param intentFlags the flags of the intent that carries the stream
     * @param ownPackage this app's package; its providers are named after it
     * @return true for a {@code content} URI (any case) under the read grant
     *     whose authority, compared without case and without its
     *     {@code <user>@} prefix (which ContentResolver strips to find the
     *     provider), is set, is neither the app's own ({@code <package>} or
     *     {@code <package>.*}) nor one of DENIED
     */
    static boolean accepted(String scheme, String authority, int intentFlags, String ownPackage) {
        if ((intentFlags & FLAG_GRANT_READ_URI_PERMISSION) == 0) return false;
        if (scheme == null || !scheme.equalsIgnoreCase("content")) return false;
        if (authority == null) return false;
        String a = authority.substring(authority.lastIndexOf('@') + 1).toLowerCase(Locale.ROOT);
        if (a.isEmpty() || DENIED.contains(a)) return false;
        String own = ownPackage == null ? "" : ownPackage.toLowerCase(Locale.ROOT);
        return own.isEmpty() || !(a.equals(own) || a.startsWith(own + "."));
    }

    /**
     * @param streams the shared streams as strings, in their order; null
     *     entries allowed
     * @param clipUris the ClipData items' URIs as strings; null entries allowed
     * @return the streams that are among clipUris, in their order, each once
     */
    static List<String> covered(List<String> streams, List<String> clipUris) {
        if (streams == null || clipUris == null) return Collections.emptyList();
        Set<String> clip = new HashSet<>(clipUris);
        Set<String> kept = new LinkedHashSet<>();
        for (String s : streams) {
            if (s != null && clip.contains(s)) kept.add(s);
        }
        return new ArrayList<>(kept);
    }
}
