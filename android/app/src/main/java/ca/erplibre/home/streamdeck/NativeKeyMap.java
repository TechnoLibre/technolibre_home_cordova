package ca.erplibre.home.streamdeck;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/**
 * The media keys of the page each deck shows, by deckId, as the page
 * pushes them (StreamDeckPlugin.setNativeMediaKeys) whenever its layout,
 * page or faces change: each key's action and the image of its face for
 * each state it can show, rendered by the page while it runs. The plugin
 * reads the action of a pressed key here (NativeMediaRoute) and repaints
 * a key from these faces when the player changes, while the page is
 * suspended. A push replaces the deck's whole map. Every method holds the
 * monitor: the USB reader reads while the plugin thread writes.
 */
final class NativeKeyMap {

    /** One media key: its index, action, and face image per state. */
    static final class Key {
        final int index;
        final String action;
        private final Map<String, byte[]> faces;

        Key(int index, String action, Map<String, byte[]> faces) {
            this.index = index;
            this.action = action;
            this.faces = faces;
        }

        /** The image of the face shown in state, null without one. */
        byte[] faceOf(String state) { return faces.get(state); }
    }

    private final Map<String, Map<Integer, Key>> decks = new HashMap<>();

    /**
     * The media keys of the push's keys array, [{key, action, faces:
     * {state: base64}}], for a deck of spec. An entry outside the deck's
     * keys, of an action other than a media key (NativeMediaRoute), or
     * that does not parse is left out; a face that does not decode, or
     * whose image is larger than a key (KeyImages.checkSize), is left
     * out of its key. Null is no key.
     */
    static List<Key> parse(JSONArray keys, DeckSpec spec, Base64Arg.Decoder decoder) {
        List<Key> out = new ArrayList<>();
        if (keys == null) return out;
        for (int i = 0; i < keys.length(); i++) {
            JSONObject o = keys.optJSONObject(i);
            if (o == null || !o.has("key")) continue;
            int index = o.optInt("key", -1);
            String action = o.optString("action", "");
            if (KeyImages.checkKey(index, spec) != null) continue;
            if (!NativeMediaRoute.MEDIA_ACTIONS.contains(action)) continue;
            Map<String, byte[]> faces = new HashMap<>();
            JSONObject f = o.optJSONObject("faces");
            if (f != null) {
                for (Iterator<String> it = f.keys(); it.hasNext(); ) {
                    String state = it.next();
                    Base64Arg.Decoded d = Base64Arg.decode(f.optString(state, ""), decoder);
                    if (d.error != null || KeyImages.checkSize(d.bytes, spec) != null) continue;
                    faces.put(state, d.bytes);
                }
            }
            out.add(new Key(index, action, faces));
        }
        return out;
    }

    /** Replaces the keys of deckId; an empty list forgets the deck. */
    synchronized void put(String deckId, List<Key> keys) {
        if (keys.isEmpty()) {
            decks.remove(deckId);
            return;
        }
        Map<Integer, Key> m = new HashMap<>();
        for (Key k : keys) m.put(k.index, k);
        decks.put(deckId, m);
    }

    /** The media action of key on deckId, null when none is bound there. */
    synchronized String actionOf(String deckId, int key) {
        Map<Integer, Key> m = decks.get(deckId);
        Key k = m == null ? null : m.get(key);
        return k == null ? null : k.action;
    }

    /** The media keys of deckId, by index; empty for a deck never pushed. */
    synchronized List<Key> keysOf(String deckId) {
        Map<Integer, Key> m = decks.get(deckId);
        if (m == null) return Collections.emptyList();
        List<Key> out = new ArrayList<>(m.values());
        out.sort((a, b) -> Integer.compare(a.index, b.index));
        return out;
    }

    /** The decks that have media keys. */
    synchronized Set<String> deckIds() {
        return new TreeSet<>(decks.keySet());
    }
}
