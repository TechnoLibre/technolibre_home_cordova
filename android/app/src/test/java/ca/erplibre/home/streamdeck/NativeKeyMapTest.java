package ca.erplibre.home.streamdeck;

import static org.junit.Assert.*;
import org.junit.Test;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.List;

/**
 * Every page of a deck's layout, as the page pushes it
 * (setNativeMediaKeys), and the page the deck shows: the action of each
 * key and its face per state, the page a key turns to (next and previous
 * wrapping, a go clamped), the keys to write after a page turn or a
 * player change (only those whose image differs from the one written,
 * empty keys black), media keys on any page, the page a later push
 * keeps while the plugin owns the deck, and the Neo touch points handed,
 * whatever page the deck shows.
 */
public class NativeKeyMapTest {

    private static final DeckSpec NEO = DeckRegistry.lookup(0x009a);
    private static final Base64Arg.Decoder B64 = s -> Base64.getDecoder().decode(s);
    private static final NativeMediaKeys.State PLAYING = new NativeMediaKeys.State(true, true, false, "off");
    private static final NativeMediaKeys.State PAUSED = new NativeMediaKeys.State(true, false, false, "off");

    private static String b64(String s) {
        return Base64.getEncoder().encodeToString(s.getBytes(StandardCharsets.UTF_8));
    }

    private static JSONObject key(int index, String action, String... stateThenFace) throws Exception {
        JSONObject faces = new JSONObject();
        for (int i = 0; i + 1 < stateThenFace.length; i += 2) faces.put(stateThenFace[i], b64(stateThenFace[i + 1]));
        return new JSONObject().put("key", index).put("action", action).put("faces", faces);
    }

    private static JSONObject page(JSONObject... keys) throws Exception {
        JSONArray a = new JSONArray();
        for (JSONObject k : keys) a.put(k);
        return new JSONObject().put("keys", a);
    }

    private static NativeKeyMap.Layout layout(JSONObject... pages) {
        JSONArray a = new JSONArray();
        for (JSONObject p : pages) a.put(p);
        return NativeKeyMap.parse(a, b64("black"), NEO, B64);
    }

    /** Three pages: toggle and next on page 0, volume, a go to page 0 and
     *  a page_previous on page 1, a note key on page 2; a page_next on
     *  key 7 of each. */
    private static NativeKeyMap.Layout music() throws Exception {
        return layout(
            page(key(0, "media_toggle", "playing", "pause", "paused", "play"),
                 key(1, "media_next", "default", "next"),
                 key(7, "page_next", "default", "p0>")),
            page(key(0, "media_volume_up", "default", "vol+"),
                 key(1, "page_go", "default", "go0").put("page", 0),
                 key(6, "page_previous", "default", "<p1"),
                 key(7, "page_next", "default", "p1>")),
            page(key(0, "note_new", "default", "moon"),
                 key(7, "page_next", "default", "p2>")));
    }

    /** "key=face" of each write, in key order. */
    private static List<String> written(List<NativeKeyMap.Write> writes) {
        List<String> out = new ArrayList<>();
        for (NativeKeyMap.Write w : writes) out.add(w.key + "=" + new String(w.image, StandardCharsets.UTF_8));
        return out;
    }

    @Test
    public void every_page_and_key_is_kept_with_its_faces() throws Exception {
        NativeKeyMap map = new NativeKeyMap();
        assertEquals(0, map.put("D1", music(), 0, false));
        assertEquals("media_toggle", map.actionOf("D1", 0));
        assertEquals("page_next", map.actionOf("D1", 7));
        assertNull(map.actionOf("D1", 3));
        assertNull(map.actionOf("D2", 0));
        assertEquals(3, map.pageCount("D1"));
        assertEquals(Collections.singletonMap("D1", 0), map.pages());
    }

    @Test
    public void keys_outside_the_deck_bad_faces_and_pages_past_the_cap_are_left_out() throws Exception {
        JSONObject[] pages = new JSONObject[NativeKeyMap.MAX_PAGES + 2];
        for (int i = 0; i < pages.length; i++) pages[i] = page(key(0, "media_next", "default", "n" + i));
        pages[0] = page(
            key(NEO.keyCount, "media_next", "default", "x"),
            key(-1, "media_next", "default", "x"),
            key(4, "media_shuffle").put("faces", new JSONObject().put("on", "%%%").put("off", b64("off"))),
            new JSONObject().put("action", "media_next"),
            key(5, "media_next", "bogus", "x"));
        NativeKeyMap.Layout l = layout(pages);
        assertEquals(NativeKeyMap.MAX_PAGES, l.pageCount());
        NativeKeyMap map = new NativeKeyMap();
        map.put("D1", l, 0, false);
        assertEquals("media_shuffle", map.actionOf("D1", 4));
        assertNull(map.actionOf("D1", 0));
        // A face of an unknown state is no face: key 5 has none to write.
        assertEquals(Arrays.asList("0=black", "1=black", "2=black", "3=black", "4=off", "6=black", "7=black"),
            written(map.writes("D1", NEO.keyCount, PAUSED)));
    }

    @Test
    public void next_and_previous_wrap_a_go_is_clamped_other_keys_turn_nothing() {
        assertEquals(1, NativeKeyMap.turn("page_next", 0, 3, -1));
        assertEquals(0, NativeKeyMap.turn("page_next", 2, 3, -1));
        assertEquals(2, NativeKeyMap.turn("page_previous", 0, 3, -1));
        assertEquals(1, NativeKeyMap.turn("page_previous", 2, 3, -1));
        assertEquals(2, NativeKeyMap.turn("page_go", 0, 3, 2));
        assertEquals(2, NativeKeyMap.turn("page_go", 0, 3, 9));
        assertEquals(0, NativeKeyMap.turn("page_go", 1, 3, -4));
        assertEquals(0, NativeKeyMap.turn("page_next", 0, 1, -1));
        assertEquals(-1, NativeKeyMap.turn("media_next", 0, 3, -1));
        assertEquals(-1, NativeKeyMap.turn(null, 0, 3, -1));
    }

    @Test
    public void a_page_key_press_turns_the_page_and_the_keys_follow_it() throws Exception {
        NativeKeyMap map = new NativeKeyMap();
        map.put("D1", music(), 0, false);
        assertEquals(1, map.press("D1", 7));
        assertEquals(1, map.pageOf("D1"));
        // A media key of the other page is read from there.
        assertEquals("media_volume_up", map.actionOf("D1", 0));
        assertEquals(0, map.press("D1", 1));
        assertEquals(1, map.press("D1", 7));
        assertEquals(0, map.press("D1", 6));
        assertEquals(1, map.press("D1", 7));
        assertEquals(2, map.press("D1", 7));
        assertEquals("note_new", map.actionOf("D1", 0));
        assertEquals(0, map.press("D1", 7));
        // Neither a media key nor an unknown deck turns a page.
        assertEquals(-1, map.press("D1", 0));
        assertEquals(0, map.pageOf("D1"));
        assertEquals(-1, map.press("D2", 7));
    }

    @Test
    public void the_first_write_covers_the_page_then_only_what_changed() throws Exception {
        NativeKeyMap map = new NativeKeyMap();
        map.put("D1", music(), 0, false);
        assertEquals(Arrays.asList("0=pause", "1=next", "2=black", "3=black", "4=black", "5=black", "6=black", "7=p0>"),
            written(map.writes("D1", NEO.keyCount, PLAYING)));
        assertTrue(map.writes("D1", NEO.keyCount, PLAYING).isEmpty());
        // The player pauses: the toggle alone is written again.
        assertEquals(Collections.singletonList("0=play"), written(map.writes("D1", NEO.keyCount, PAUSED)));
    }

    @Test
    public void a_page_turn_writes_the_keys_whose_image_differs() throws Exception {
        NativeKeyMap map = new NativeKeyMap();
        map.put("D1", music(), 0, false);
        map.writes("D1", NEO.keyCount, PLAYING);
        map.press("D1", 7);
        assertEquals(Arrays.asList("0=vol+", "1=go0", "6=<p1", "7=p1>"),
            written(map.writes("D1", NEO.keyCount, PLAYING)));
        // Back to page 0: its keys come back, the empty key 6 black.
        map.press("D1", 1);
        assertEquals(Arrays.asList("0=pause", "1=next", "6=black", "7=p0>"),
            written(map.writes("D1", NEO.keyCount, PLAYING)));
    }

    @Test
    public void fast_presses_write_the_last_page_once() throws Exception {
        NativeKeyMap map = new NativeKeyMap();
        map.put("D1", music(), 0, false);
        map.writes("D1", NEO.keyCount, PLAYING);
        for (int i = 0; i < 4; i++) map.press("D1", 7);
        // 0 → 1 → 2 → 0 → 1: one write list, of page 1 against page 0.
        assertEquals(1, map.pageOf("D1"));
        assertEquals(Arrays.asList("0=vol+", "1=go0", "6=<p1", "7=p1>"),
            written(map.writes("D1", NEO.keyCount, PLAYING)));
        assertTrue(map.writes("D1", NEO.keyCount, PLAYING).isEmpty());
    }

    @Test
    public void without_a_player_a_key_shows_the_state_the_page_drew() throws Exception {
        NativeKeyMap map = new NativeKeyMap();
        map.put("D1", layout(page(
            key(0, "media_toggle", "playing", "pause", "paused", "play"),
            key(1, "media_shuffle", "on", "sh-on", "off", "sh-off").put("now", "on"),
            key(2, "media_repeat", "off", "r-off", "all", "r-all", "one", "r-one"))), 0, false);
        assertEquals(Arrays.asList("0=play", "1=sh-on", "2=r-off", "3=black", "4=black", "5=black", "6=black", "7=black"),
            written(map.writes("D1", NEO.keyCount, null)));
    }

    @Test
    public void forgotten_writes_are_written_again() throws Exception {
        NativeKeyMap map = new NativeKeyMap();
        map.put("D1", music(), 0, false);
        map.writes("D1", NEO.keyCount, PLAYING);
        map.forgetPainted("D1");
        assertEquals(NEO.keyCount, map.writes("D1", NEO.keyCount, PLAYING).size());
        map.forgetPainted();
        assertEquals(NEO.keyCount, map.writes("D1", NEO.keyCount, PLAYING).size());
    }

    @Test
    public void a_later_push_keeps_the_page_while_owned_and_takes_the_pushed_one_otherwise() throws Exception {
        NativeKeyMap map = new NativeKeyMap();
        map.put("D1", music(), 0, false);
        map.press("D1", 7);
        // Owned: the plugin's page stays, clamped to the new layout.
        assertEquals(1, map.put("D1", music(), 0, true));
        assertEquals(0, map.put("D1", layout(page(key(0, "media_next", "default", "n"))), 2, true));
        // Not owned, or a deck never pushed: the page pushed, clamped.
        assertEquals(2, map.put("D1", music(), 2, false));
        assertEquals(2, map.put("D2", music(), 5, true));
        // The images on the deck are kept: a push writes only what differs.
        map.writes("D1", NEO.keyCount, PLAYING);
        map.put("D1", music(), 2, false);
        assertTrue(map.writes("D1", NEO.keyCount, PLAYING).isEmpty());
    }

    @Test
    public void set_page_is_clamped_and_an_empty_push_forgets_the_deck() throws Exception {
        NativeKeyMap map = new NativeKeyMap();
        assertEquals(-1, map.setPage("D1", 1));
        map.put("D1", music(), 0, false);
        assertEquals(2, map.setPage("D1", 7));
        assertEquals(0, map.setPage("D1", -3));
        assertEquals(-1, map.put("D1", layout(), 0, false));
        assertNull(map.actionOf("D1", 0));
        assertEquals(-1, map.pageOf("D1"));
        assertTrue(map.deckIds().isEmpty());
        assertTrue(map.pages().isEmpty());
    }

    @Test
    public void an_album_key_keeps_its_tag_within_the_media_tag_bound() throws Exception {
        StringBuilder big = new StringBuilder();
        for (int i = 0; i < NativeKeyMap.MAX_TAG_BYTES; i++) big.append('é');
        NativeKeyMap map = new NativeKeyMap();
        map.put("D1", layout(page(
            key(0, "media_album", "default", "A1").put("tag", "{\"a\":\"album\"}"),
            key(1, "media_album", "default", "A2").put("tag", big.toString()),
            key(2, "media_album", "default", "A3"),
            key(3, "media_next", "default", "n").put("tag", "x"))), 0, false);
        assertEquals("{\"a\":\"album\"}", map.keyAt("D1", 0).tag);
        assertNull(map.keyAt("D1", 1).tag);
        assertNull(map.keyAt("D1", 2).tag);
        assertNull(map.keyAt("D1", 3).tag);
    }

    @Test
    public void a_missing_array_parses_as_no_page() {
        assertEquals(0, NativeKeyMap.parse(null, null, NEO, B64).pageCount());
    }

    @Test
    public void the_touch_points_handed_are_kept_per_deck() {
        NativeKeyMap map = new NativeKeyMap();
        assertFalse(map.touchHanded("D1"));
        assertFalse(map.anyTouchHanded());
        map.putTouch("D1", true);
        assertTrue(map.touchHanded("D1"));
        assertFalse(map.touchHanded("D2"));
        assertTrue(map.anyTouchHanded());
        map.putTouch("D1", false);
        assertFalse(map.touchHanded("D1"));
        assertFalse(map.anyTouchHanded());
    }

    @Test
    public void the_touch_points_handed_outlive_page_turns_and_pushes() throws Exception {
        NativeKeyMap map = new NativeKeyMap();
        map.put("D1", music(), 0, false);
        map.putTouch("D1", true);
        assertEquals(1, map.press("D1", 7));
        assertTrue(map.touchHanded("D1"));
        assertEquals(2, map.setPage("D1", 2));
        assertTrue(map.touchHanded("D1"));
        assertEquals(2, map.put("D1", music(), 0, true));
        assertTrue(map.touchHanded("D1"));
        assertEquals(-1, map.put("D1", layout(), 0, true));
        assertTrue("only putTouch hands them back", map.touchHanded("D1"));
    }
}
