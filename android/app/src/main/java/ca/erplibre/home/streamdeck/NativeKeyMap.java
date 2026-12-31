package ca.erplibre.home.streamdeck;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * Every page of each deck's layout, by deckId, as the page pushes it
 * (StreamDeckPlugin.setNativeMediaKeys) whenever a face changes, and the
 * page the deck shows: each key's action and the image of its face for
 * each state it can show, rendered by the page while it runs, the page a
 * page_go key turns to, and the black image of an empty key. While the
 * page is suspended, the plugin reads here the action of a pressed key on
 * the page shown (NativeMediaRoute), turns the page for a page key
 * (press, turn: next and previous wrap, a go is clamped), and writes the
 * keys whose image differs from the one last written there (writes), so
 * a page turn writes one page at most and presses faster than the writes
 * leave one write list, of the last page. A push replaces the deck's
 * whole layout and keeps the images written; it keeps the page shown
 * while the plugin owns the deck, and takes the pushed one otherwise. A
 * push also says whether the page hands the deck's Neo touch points
 * (putTouch).
 * Bounded: MAX_PAGES pages of the deck's keys, a face per known state, no
 * image larger than a key. Every method holds the monitor: the USB reader
 * reads and turns pages while the plugin and main threads push and write.
 * Free of Android types.
 */
final class NativeKeyMap {

    /** Pages kept at most, as many as a layout may have. */
    static final int MAX_PAGES = 10;

    /** UTF-8 bytes of an album key's tag at most, MediaTag's bound. */
    static final int MAX_TAG_BYTES = 512;

    /** The face states a key may have (NativeMediaKeys.faceState). */
    static final Set<String> FACE_STATES = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        "default", "playing", "paused", "on", "off", "all", "one")));

    /** One key: its index, action, the page a page_go turns to, an album
     *  key's media tag, and its face image per state. */
    static final class Key {
        final int index;
        final String action;
        /** The page of a page_go key; -1 for any other key. */
        final int target;
        /** The face state the page drew for a shuffle or repeat key,
         *  shown while no player is connected; null for the others. */
        final String now;
        /** An album key's media tag text, as the page resolved and encoded
         *  it; null for any other key and for an album the library does
         *  not hold. */
        final String tag;
        private final Map<String, byte[]> faces;

        Key(int index, String action, int target, String now, String tag, Map<String, byte[]> faces) {
            this.index = index;
            this.action = action;
            this.target = target;
            this.now = now;
            this.tag = tag;
            this.faces = faces;
        }

        /** The image of the face shown in state, null without one. */
        byte[] faceOf(String state) { return faces.get(state); }

        /**
         * The image this key shows: a media key the face of the player's
         * state s (NativeMediaKeys.faceState), or with no player connected
         * (s null) the face the page drew (now), else stopped's; any key
         * its "default" face when it has no other. Null without a face.
         */
        byte[] faceFor(NativeMediaKeys.State s) {
            if (NativeMediaRoute.MEDIA_ACTIONS.contains(action)) {
                String state = s != null ? NativeMediaKeys.faceState(action, s)
                    : now != null ? now : NativeMediaKeys.faceState(action, STOPPED);
                byte[] face = faces.get(state);
                if (face != null) return face;
            }
            return faces.get("default");
        }
    }

    /** The player read for a key's face when none is connected and the page drew none. */
    private static final NativeMediaKeys.State STOPPED = new NativeMediaKeys.State(false, false, false, "off");

    /** A deck's pages, each its keys by index, and the black of an empty key. */
    static final class Layout {
        final List<Map<Integer, Key>> pages;
        /** The image of an empty key; null leaves empty keys unwritten. */
        final byte[] blank;

        Layout(List<Map<Integer, Key>> pages, byte[] blank) {
            this.pages = pages;
            this.blank = blank;
        }

        int pageCount() { return pages.size(); }
    }

    /** One key image to write. */
    static final class Write {
        final int key;
        final byte[] image;

        Write(int key, byte[] image) {
            this.key = key;
            this.image = image;
        }
    }

    private static final class Deck {
        Layout layout;
        int page;
        /** Key → the image last written there. */
        final Map<Integer, byte[]> painted = new HashMap<>();
    }

    private final Map<String, Deck> decks = new HashMap<>();
    /** The decks whose touch points the page handed. */
    private final Set<String> touch = new HashSet<>();

    /**
     * The layout of a push's pages array, [{keys: [{key, action, faces:
     * {state: base64}, page?, now?, tag?}]}], and its blank (base64), for
     * a deck of spec. Pages past MAX_PAGES are left out; so is a key outside
     * the deck's keys, or without an index; the tag of a key other than an
     * album key, or over MAX_TAG_BYTES; a face of an unknown state, that
     * does not decode, or whose image is larger than a key
     * (KeyImages.checkSize), is left out of its key, and so is a blank in
     * that case. A missing array is no page.
     */
    static Layout parse(JSONArray pages, String blank, DeckSpec spec, Base64Arg.Decoder decoder) {
        List<Map<Integer, Key>> out = new ArrayList<>();
        int count = pages == null ? 0 : Math.min(pages.length(), MAX_PAGES);
        for (int p = 0; p < count; p++) {
            JSONObject po = pages.optJSONObject(p);
            JSONArray keys = po == null ? null : po.optJSONArray("keys");
            Map<Integer, Key> page = new HashMap<>();
            for (int i = 0; keys != null && i < keys.length(); i++) {
                Key k = parseKey(keys.optJSONObject(i), spec, decoder);
                if (k != null) page.put(k.index, k);
            }
            out.add(page);
        }
        return new Layout(out, image(blank, spec, decoder));
    }

    private static Key parseKey(JSONObject o, DeckSpec spec, Base64Arg.Decoder decoder) {
        if (o == null || !o.has("key")) return null;
        int index = o.optInt("key", -1);
        if (KeyImages.checkKey(index, spec) != null) return null;
        String action = o.optString("action", "");
        Map<String, byte[]> faces = new HashMap<>();
        JSONObject f = o.optJSONObject("faces");
        if (f != null) {
            for (Iterator<String> it = f.keys(); it.hasNext(); ) {
                String state = it.next();
                if (!FACE_STATES.contains(state)) continue;
                byte[] img = image(f.optString(state, null), spec, decoder);
                if (img != null) faces.put(state, img);
            }
        }
        int target = "page_go".equals(action) ? o.optInt("page", 0) : -1;
        String now = o.optString("now", "");
        String tag = NativeMediaRoute.isAlbumKey(action) ? o.optString("tag", "") : "";
        if (tag.isEmpty() || tag.getBytes(StandardCharsets.UTF_8).length > MAX_TAG_BYTES) tag = null;
        return new Key(index, action, target, FACE_STATES.contains(now) ? now : null, tag, faces);
    }

    /** The image of b64, null when it is missing, does not decode or is larger than a key. */
    private static byte[] image(String b64, DeckSpec spec, Base64Arg.Decoder decoder) {
        if (b64 == null) return null;
        Base64Arg.Decoded d = Base64Arg.decode(b64, decoder);
        if (d.error != null || KeyImages.checkSize(d.bytes, spec) != null) return null;
        return d.bytes;
    }

    /**
     * The page a press of a key bound to action turns to from page, of
     * count pages: page_next and page_previous wrap, page_go goes to
     * target clamped to the pages; -1 for any other action.
     */
    static int turn(String action, int page, int count, int target) {
        int n = Math.max(1, count);
        if ("page_next".equals(action)) return (page + 1) % n;
        if ("page_previous".equals(action)) return (page - 1 + n) % n;
        if ("page_go".equals(action)) return clamp(target, n);
        return -1;
    }

    private static int clamp(int page, int count) {
        return Math.min(Math.max(0, page), Math.max(0, count - 1));
    }

    /**
     * Replaces the layout of deckId and returns the page it shows: its
     * page now, clamped to the new layout, when keepPage and the deck had
     * a layout (the plugin owns it), else page clamped. The images
     * written are kept. An empty layout forgets the deck: -1.
     */
    synchronized int put(String deckId, Layout layout, int page, boolean keepPage) {
        if (layout.pageCount() == 0) {
            decks.remove(deckId);
            return -1;
        }
        Deck d = decks.get(deckId);
        boolean keep = keepPage && d != null;
        if (d == null) {
            d = new Deck();
            decks.put(deckId, d);
        }
        d.layout = layout;
        d.page = clamp(keep ? d.page : page, layout.pageCount());
        return d.page;
    }

    /** The key at index key of the page deckId shows, null when none is bound there. */
    synchronized Key keyAt(String deckId, int key) {
        Deck d = decks.get(deckId);
        return d == null ? null : d.layout.pages.get(d.page).get(key);
    }

    /** The action of key on the page deckId shows, null when none is bound there. */
    synchronized String actionOf(String deckId, int key) {
        Key k = keyAt(deckId, key);
        return k == null ? null : k.action;
    }

    /**
     * A press of key on deckId: a page key turns the deck's page (turn)
     * and the page shown now is returned; -1, nothing changed, for any
     * other key or a deck without a layout.
     */
    synchronized int press(String deckId, int key) {
        Deck d = decks.get(deckId);
        Key k = keyAt(deckId, key);
        if (d == null || k == null) return -1;
        int next = turn(k.action, d.page, d.layout.pageCount(), k.target);
        if (next < 0) return -1;
        d.page = next;
        return next;
    }

    /** The page deckId shows, -1 for a deck without a layout. */
    synchronized int pageOf(String deckId) {
        Deck d = decks.get(deckId);
        return d == null ? -1 : d.page;
    }

    /** The number of pages of deckId, 0 without a layout. */
    synchronized int pageCount(String deckId) {
        Deck d = decks.get(deckId);
        return d == null ? 0 : d.layout.pageCount();
    }

    /** Shows page, clamped, on deckId; returns the page shown, -1 for a deck without a layout. */
    synchronized int setPage(String deckId, int page) {
        Deck d = decks.get(deckId);
        if (d == null) return -1;
        d.page = clamp(page, d.layout.pageCount());
        return d.page;
    }

    /** The page each deck with a layout shows, by deckId. */
    synchronized Map<String, Integer> pages() {
        Map<String, Integer> out = new TreeMap<>();
        for (Map.Entry<String, Deck> e : decks.entrySet()) out.put(e.getKey(), e.getValue().page);
        return out;
    }

    /**
     * The keys 0..keyCount-1 of the page deckId shows whose image for the
     * player's state s (Key.faceFor; s null with no player connected), or
     * the blank for an empty key, differs from the one last written
     * there, in key order; each is recorded as written. A key with no
     * image is left as it is. Empty for a deck without a layout.
     */
    synchronized List<Write> writes(String deckId, int keyCount, NativeMediaKeys.State s) {
        Deck d = decks.get(deckId);
        if (d == null) return Collections.emptyList();
        Map<Integer, Key> page = d.layout.pages.get(d.page);
        List<Write> out = new ArrayList<>();
        for (int k = 0; k < keyCount; k++) {
            Key key = page.get(k);
            byte[] image = key == null ? d.layout.blank : key.faceFor(s);
            if (image == null || Arrays.equals(image, d.painted.get(k))) continue;
            d.painted.put(k, image);
            out.add(new Write(k, image));
        }
        return out;
    }

    /** Forgets what was written on deckId: its next writes cover its page. */
    synchronized void forgetPainted(String deckId) {
        Deck d = decks.get(deckId);
        if (d != null) d.painted.clear();
    }

    /** Forgets what was written on every deck. */
    synchronized void forgetPainted() {
        for (Deck d : decks.values()) d.painted.clear();
    }

    /** The decks that have a layout. */
    synchronized Set<String> deckIds() {
        return new TreeSet<>(decks.keySet());
    }

    /** Whether the page hands the touch points of deckId (previous and
     *  next track) to the plugin. */
    synchronized void putTouch(String deckId, boolean handed) {
        if (handed) touch.add(deckId);
        else touch.remove(deckId);
    }

    /** Whether the page handed the touch points of deckId. */
    synchronized boolean touchHanded(String deckId) {
        return touch.contains(deckId);
    }

    /** Whether the page handed the touch points of any deck. */
    synchronized boolean anyTouchHanded() {
        return !touch.isEmpty();
    }
}
