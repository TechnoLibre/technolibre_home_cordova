package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Iterator;
import java.util.TreeSet;

/**
 * MediaKinds against the server's list (a copy of contracts/odoo-api.json
 * media.kinds): Odoo decides by extension, so the phone sends what Odoo takes.
 */
public class MediaKindsContractTest {

    static JSONObject kinds() throws Exception {
        try (InputStream in = MediaKindsContractTest.class.getResourceAsStream("/media/odoo-media-kinds.json")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
        }
    }

    @Test
    public void media_kinds_equal_the_contract() throws Exception {
        JSONObject k = kinds();
        TreeSet<String> union = new TreeSet<>();
        for (Iterator<String> it = k.getJSONObject("audio").keys(); it.hasNext(); ) {
            String ext = it.next();
            assertEquals(ext, MediaKinds.AUDIO, MediaKinds.kindOf("x." + ext, null));
            union.add(ext);
        }
        for (Iterator<String> it = k.getJSONObject("video").keys(); it.hasNext(); ) {
            String ext = it.next();
            assertEquals(ext, MediaKinds.VIDEO, MediaKinds.kindOf("x." + ext, null));
            union.add(ext);
        }
        assertEquals(union, new TreeSet<>(Arrays.asList(MediaKinds.mediaExtensions())));
    }

    @Test
    public void playlists_are_refused() throws Exception {
        JSONArray p = kinds().getJSONArray("playlists");
        for (int i = 0; i < p.length(); i++) assertNull(MediaKinds.kindOf("x." + p.getString(i), null));
    }
}
