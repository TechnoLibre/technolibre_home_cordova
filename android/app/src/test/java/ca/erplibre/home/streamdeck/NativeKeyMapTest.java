package ca.erplibre.home.streamdeck;

import static org.junit.Assert.*;
import org.junit.Test;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;

/**
 * The media keys of the page each deck shows, as the page pushes them
 * (setNativeMediaKeys): the action of each key and its face for each
 * state. Only media keys are kept; a key outside the deck, an action
 * that is not a media key, a face that does not decode or whose image
 * header names a size larger than the key is left out, and a later
 * push replaces the deck's whole map.
 */
public class NativeKeyMapTest {

    private static final DeckSpec NEO = DeckRegistry.lookup(0x009a);
    private static final Base64Arg.Decoder B64 = s -> Base64.getDecoder().decode(s);

    private static String b64(String s) {
        return Base64.getEncoder().encodeToString(s.getBytes(StandardCharsets.UTF_8));
    }

    private static JSONObject key(int index, String action, String... stateThenFace) throws Exception {
        JSONObject faces = new JSONObject();
        for (int i = 0; i + 1 < stateThenFace.length; i += 2) faces.put(stateThenFace[i], stateThenFace[i + 1]);
        return new JSONObject().put("key", index).put("action", action).put("faces", faces);
    }

    @Test
    public void the_media_keys_and_their_faces_are_kept() throws Exception {
        JSONArray keys = new JSONArray()
            .put(key(1, "media_toggle", "playing", b64("pause"), "paused", b64("play")))
            .put(key(2, "media_next", "default", b64("next")));
        List<NativeKeyMap.Key> parsed = NativeKeyMap.parse(keys, NEO, B64);
        NativeKeyMap map = new NativeKeyMap();
        map.put("D1", parsed);
        assertEquals("media_toggle", map.actionOf("D1", 1));
        assertEquals("media_next", map.actionOf("D1", 2));
        assertNull(map.actionOf("D1", 3));
        assertNull(map.actionOf("D2", 1));
        assertEquals("pause", new String(map.keysOf("D1").get(0).faceOf("playing"), StandardCharsets.UTF_8));
        assertNull(map.keysOf("D1").get(1).faceOf("playing"));
    }

    @Test
    public void keys_outside_the_deck_other_actions_and_bad_faces_are_left_out() throws Exception {
        JSONArray keys = new JSONArray()
            .put(key(NEO.keyCount, "media_next", "default", b64("x")))
            .put(key(-1, "media_next", "default", b64("x")))
            .put(key(0, "media_album", "default", b64("x")))
            .put(key(3, "page_next", "default", b64("x")))
            .put(key(4, "media_shuffle", "on", "%%%", "off", b64("off")))
            .put(new JSONObject().put("action", "media_next"));
        List<NativeKeyMap.Key> parsed = NativeKeyMap.parse(keys, NEO, B64);
        assertEquals(1, parsed.size());
        assertEquals(4, parsed.get(0).index);
        assertNull(parsed.get(0).faceOf("on"));
        assertNotNull(parsed.get(0).faceOf("off"));
    }

    @Test
    public void a_later_push_replaces_the_map_and_an_empty_one_clears_it() throws Exception {
        NativeKeyMap map = new NativeKeyMap();
        map.put("D1", NativeKeyMap.parse(new JSONArray().put(key(1, "media_toggle")), NEO, B64));
        map.put("D1", NativeKeyMap.parse(new JSONArray().put(key(2, "media_next")), NEO, B64));
        assertNull(map.actionOf("D1", 1));
        assertEquals("media_next", map.actionOf("D1", 2));
        assertEquals(Arrays.asList("D1"), Arrays.asList(map.deckIds().toArray()));
        map.put("D1", NativeKeyMap.parse(new JSONArray(), NEO, B64));
        assertNull(map.actionOf("D1", 2));
        assertTrue(map.deckIds().isEmpty());
    }

    @Test
    public void a_missing_array_parses_as_no_key() {
        assertTrue(NativeKeyMap.parse(null, NEO, B64).isEmpty());
    }
}
