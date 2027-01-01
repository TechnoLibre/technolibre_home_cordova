package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;

/** The transfer service's texts: the app's mirror first, French before any mirror. */
public class TransferStringsTest {

    @Test
    public void the_keys_are_exactly_the_documented_ones() {
        assertEquals(new HashSet<>(Arrays.asList("channel", "sending", "receiving", "files", "pause", "resume",
            "cancel", "waiting_network", "key_needed", "time_limit", "no_space", "quota_exceeded", "server_full",
            "denied", "done", "failed")), TransferStrings.FALLBACK.keySet());
    }

    @Test
    public void a_mirrored_value_wins_over_the_french_fallback() {
        Map<String, String> mirror = new HashMap<>();
        mirror.put("pause", "Pause it");
        assertEquals("Pause it", TransferStrings.text(mirror, "pause", null));
        assertEquals("Annuler", TransferStrings.text(mirror, "cancel", null));
        mirror.put("cancel", "");
        assertEquals("Annuler", TransferStrings.text(mirror, "cancel", null));
    }

    @Test
    public void album_and_counts_are_substituted() {
        assertEquals("Envoi de « Live »", TransferStrings.text(null, "sending",
            Collections.singletonMap("album", "Live")));
        Map<String, String> args = new HashMap<>();
        args.put("done", "2");
        args.put("total", "5");
        assertEquals("2 sur 5 fichiers", TransferStrings.text(null, "files", args));
    }

    @Test
    public void an_unknown_key_reads_as_itself() {
        assertEquals("nope", TransferStrings.text(null, "nope", null));
    }
}
