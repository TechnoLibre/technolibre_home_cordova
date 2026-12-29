package ca.erplibre.home.streamdeck;

import static org.junit.Assert.*;
import org.junit.Test;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/**
 * The page's key and strip writes against the plugin's ownership of a
 * deck: dropped while the keys run natively on a deck with a layout,
 * accepted again once the plugin hands the deck back, and a page write
 * queued before the takeover never written after the native page.
 */
public class PageWriteGateTest {

    private static final DeckSpec NEO = DeckRegistry.lookup(0x009a);
    private static final Base64Arg.Decoder B64 = s -> Base64.getDecoder().decode(s);

    /** A write that records whether it was dropped. */
    static final class Job extends WriteJob {
        final String slot;
        final String name;
        boolean dropped;

        Job(String slot, String name) {
            this.slot = slot;
            this.name = name;
        }

        @Override public String slotKey() { return slot; }
        @Override public void resolveDropped() { dropped = true; }
        @Override public void runTransport() { }
    }

    private static String b64(String s) {
        return Base64.getEncoder().encodeToString(s.getBytes(StandardCharsets.UTF_8));
    }

    /** One page: a toggle on key 0, every other key empty and black. */
    private static NativeKeyMap.Layout layout() throws Exception {
        JSONObject faces = new JSONObject().put("playing", b64("pause")).put("paused", b64("play"));
        JSONObject key = new JSONObject().put("key", 0).put("action", "media_toggle").put("faces", faces);
        JSONArray pages = new JSONArray().put(new JSONObject().put("keys", new JSONArray().put(key)));
        return NativeKeyMap.parse(pages, b64("black"), NEO, B64);
    }

    private static Map<String, WriterQueue> open(String deckId, WriterQueue q) {
        Map<String, WriterQueue> m = new HashMap<>();
        m.put(deckId, q);
        return m;
    }

    /** The name of each job the writer takes, until the queue is empty. */
    private static String drain(WriterQueue q) throws InterruptedException {
        StringBuilder out = new StringBuilder();
        while (q.pendingCount() > 0) {
            WriteJob j = q.take();
            out.append(out.length() == 0 ? "" : ",").append(nameOf(j));
        }
        return out.toString();
    }

    private static String nameOf(WriteJob j) {
        WriteJob inner = j instanceof PageWriteGate.PageJob ? ((PageWriteGate.PageJob) j).job : j;
        return ((Job) inner).name;
    }

    @Test
    public void a_page_key_write_is_dropped_while_the_plugin_owns_the_deck() throws Exception {
        NativeKeyMap keys = new NativeKeyMap();
        PageWriteGate gate = new PageWriteGate(keys);
        WriterQueue q = new WriterQueue();
        gate.put("D1", q, layout(), 0);
        assertTrue(gate.setActive(true, open("D1", q)));
        assertTrue(gate.ownsKeys("D1"));

        Job page = new Job("key:3", "gallery");
        assertFalse(gate.offerKey("D1", q, page));
        assertTrue(page.dropped);
        assertEquals(0, q.pendingCount());
        Job a = new Job("key:1", "a");
        Job b = new Job("key:2", "b");
        assertEquals(0, gate.offerKeys("D1", q, Arrays.asList(a, b)));
        assertTrue(a.dropped && b.dropped);
        assertEquals(3, gate.dropped());
    }

    @Test
    public void a_page_strip_write_is_dropped_while_the_plugin_owns_the_strip() throws Exception {
        PageWriteGate gate = new PageWriteGate(new NativeKeyMap());
        WriterQueue q = new WriterQueue();
        gate.setActive(true, open("D1", q));
        Job strip = new Job("infobar:0", "cover");
        assertFalse(gate.offerStrip(q, strip));
        assertTrue(strip.dropped);
        assertEquals(0, q.pendingCount());
        assertEquals(1, gate.dropped());
    }

    @Test
    public void a_deck_without_a_layout_keeps_its_page_key_writes() throws Exception {
        PageWriteGate gate = new PageWriteGate(new NativeKeyMap());
        WriterQueue q = new WriterQueue();
        gate.setActive(true, open("D1", q));
        assertFalse(gate.ownsKeys("D1"));
        Job page = new Job("key:3", "note");
        assertTrue(gate.offerKey("D1", q, page));
        assertFalse(page.dropped);
        assertEquals("note", drain(q));
        assertEquals(0, gate.dropped());
    }

    @Test
    public void page_writes_are_accepted_again_once_the_plugin_hands_the_deck_back() throws Exception {
        PageWriteGate gate = new PageWriteGate(new NativeKeyMap());
        WriterQueue q = new WriterQueue();
        gate.put("D1", q, layout(), 0);
        gate.setActive(true, open("D1", q));
        assertFalse(gate.offerKey("D1", q, new Job("key:3", "early")));
        assertTrue(gate.setActive(false, open("D1", q)));
        assertFalse(gate.setActive(false, open("D1", q)));
        assertFalse(gate.ownsKeys("D1"));

        Job key = new Job("key:3", "face");
        Job strip = new Job("infobar:0", "strip");
        assertTrue(gate.offerKey("D1", q, key));
        assertTrue(gate.offerStrip(q, strip));
        assertEquals("face,strip", drain(q));
        assertFalse(key.dropped || strip.dropped);
    }

    @Test
    public void a_page_write_queued_before_the_takeover_is_never_written_after_the_native_page() throws Exception {
        PageWriteGate gate = new PageWriteGate(new NativeKeyMap());
        WriterQueue q = new WriterQueue();
        gate.put("D1", q, layout(), 0);
        Job page = new Job("key:5", "thumbnail");
        Job strip = new Job("infobar:0", "cover");
        Job lcd = new Job("lcd:full", "lcd");
        assertTrue(gate.offerKey("D1", q, page));
        assertTrue(gate.offerStrip(q, strip));
        q.offerCoalesce(lcd);

        gate.setActive(true, open("D1", q));
        q.offerCoalesce(new Job("key:0", "native"));
        assertTrue(page.dropped);
        assertTrue(strip.dropped);
        assertFalse(lcd.dropped);
        assertEquals("lcd,native", drain(q));
        assertEquals(2, gate.dropped());
    }

    @Test
    public void a_layout_pushed_during_the_takeover_drops_the_page_key_writes_queued_before() throws Exception {
        NativeKeyMap keys = new NativeKeyMap();
        PageWriteGate gate = new PageWriteGate(keys);
        WriterQueue q = new WriterQueue();
        gate.setActive(true, open("D1", q));
        Job page = new Job("key:5", "thumbnail");
        assertTrue(gate.offerKey("D1", q, page));

        assertEquals(0, gate.put("D1", q, layout(), 0));
        assertTrue(page.dropped);
        assertEquals(0, q.pendingCount());
        assertTrue(gate.ownsKeys("D1"));
    }

    @Test
    public void a_push_keeps_the_page_shown_while_the_plugin_owns_the_deck() throws Exception {
        NativeKeyMap keys = new NativeKeyMap();
        PageWriteGate gate = new PageWriteGate(keys);
        WriterQueue q = new WriterQueue();
        NativeKeyMap.Layout two = NativeKeyMap.parse(new JSONArray()
            .put(new JSONObject().put("keys", new JSONArray()))
            .put(new JSONObject().put("keys", new JSONArray())), null, NEO, B64);
        assertEquals(1, gate.put("D1", q, two, 1));
        gate.setActive(true, Collections.emptyMap());
        assertEquals(1, gate.put("D1", q, two, 0));
        gate.setActive(false, Collections.emptyMap());
        assertEquals(0, gate.put("D1", q, two, 0));
    }

    @Test
    public void a_native_write_replaces_a_queued_page_write_of_its_key() throws Exception {
        PageWriteGate gate = new PageWriteGate(new NativeKeyMap());
        WriterQueue q = new WriterQueue();
        Job page = new Job("key:0", "page");
        gate.offerKey("D1", q, page);
        q.offerCoalesce(new Job("key:0", "native"));
        assertTrue(page.dropped);
        assertEquals("native", drain(q));
    }

    @Test
    public void a_page_turn_asked_during_the_takeover_keeps_the_page_the_plugin_shows() throws Exception {
        NativeKeyMap keys = new NativeKeyMap();
        PageWriteGate gate = new PageWriteGate(keys);
        WriterQueue q = new WriterQueue();
        NativeKeyMap.Layout two = NativeKeyMap.parse(new JSONArray()
            .put(new JSONObject().put("keys", new JSONArray()))
            .put(new JSONObject().put("keys", new JSONArray())), null, NEO, B64);
        gate.put("D1", q, two, 0);
        assertEquals(1, gate.setPage("D1", 1));
        gate.setActive(true, open("D1", q));
        assertEquals("the plugin's page stays", 1, gate.setPage("D1", 0));
        assertEquals(1, keys.pageOf("D1"));
        gate.setActive(false, open("D1", q));
        assertEquals(0, gate.setPage("D1", 0));
        assertEquals(-1, gate.setPage("D2", 1));
    }

    @Test
    public void an_unplugged_deck_has_its_layout_forgotten() throws Exception {
        NativeKeyMap keys = new NativeKeyMap();
        PageWriteGate gate = new PageWriteGate(keys);
        WriterQueue q = new WriterQueue();
        gate.put("D1", q, layout(), 0);
        gate.forget("D1");
        assertEquals(0, keys.pageCount("D1"));
        assertTrue(keys.deckIds().isEmpty());
        gate.setActive(true, open("D1", q));
        assertFalse("plugged again, the page's writes pass until it hands a layout", gate.ownsKeys("D1"));
        Job lock = new Job("key:3", "lock");
        assertTrue(gate.offerKey("D1", q, lock));
        assertFalse(lock.dropped);
    }

    @Test
    public void an_unplugged_deck_has_its_touch_points_taken_back_too() throws Exception {
        NativeKeyMap keys = new NativeKeyMap();
        PageWriteGate gate = new PageWriteGate(keys);
        WriterQueue q = new WriterQueue();
        gate.put("D1", q, layout(), 0);
        keys.putTouch("D1", true);
        keys.putTouch("D2", true);
        gate.forget("D1");
        assertFalse("plugged again, its taps are the page's until it hands them", keys.touchHanded("D1"));
        assertTrue("another deck keeps its own", keys.touchHanded("D2"));
    }
}
