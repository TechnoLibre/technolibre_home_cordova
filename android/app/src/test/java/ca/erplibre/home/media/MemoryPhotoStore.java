package ca.erplibre.home.media;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/**
 * A photo album in memory for PhotoWriter: published entries by name,
 * pending ones apart, so a test sees what the gallery would show at each
 * step. failPublish and renameTo play a store that fails or renames.
 */
final class MemoryPhotoStore implements PhotoWriter.Store {

    /** One entry: its bytes, its MIME type, and whether it is still pending. */
    static final class Entry {
        final String name;
        final String mime;
        final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        volatile boolean pending = true;
        volatile boolean discarded;

        Entry(String name, String mime) {
            this.name = name;
            this.mime = mime;
        }
    }

    final Map<String, Entry> published = Collections.synchronizedMap(new LinkedHashMap<>());
    final List<Entry> created = Collections.synchronizedList(new ArrayList<>());
    final Set<String> existing = Collections.synchronizedSet(new TreeSet<>());
    volatile Long free;
    volatile Long pendingFree;
    volatile boolean failPublish;
    volatile String renameTo;
    volatile int namesRead;

    @Override
    public Set<String> names() {
        namesRead++;
        Set<String> all = new TreeSet<>(existing);
        all.addAll(published.keySet());
        return all;
    }

    @Override
    public PhotoWriter.Pending create(String name, String mime) {
        Entry e = new Entry(name, mime);
        created.add(e);
        return new PhotoWriter.Pending() {
            @Override
            public OutputStream open() {
                return e.bytes;
            }

            @Override
            public Long free() {
                return pendingFree;
            }

            @Override
            public String publish() throws IOException {
                if (failPublish) throw new IOException("not published");
                e.pending = false;
                String shown = renameTo != null ? renameTo : e.name;
                published.put(shown, e);
                return shown;
            }

            @Override
            public void discard() {
                e.discarded = true;
            }
        };
    }

    @Override
    public Long freeBytes() {
        return free;
    }

    /** The entries neither published nor discarded: a half-written photo left behind. */
    int leftovers() {
        int n = 0;
        synchronized (created) {
            for (Entry e : created) {
                if (e.pending && !e.discarded) n++;
            }
        }
        return n;
    }
}
