package ca.erplibre.home.media;

import java.io.ByteArrayInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * A FileSource over bytes in memory, recording each openAt offset; it can be
 * gone, denied or changed. freezeStat makes size and lastModified answer the
 * values of that moment, as a source measured once does.
 */
final class FakeSource implements FileSource {

    volatile byte[] bytes;
    volatile long mtime;
    volatile boolean gone;
    volatile boolean denied;
    final List<Long> opened = new ArrayList<>();
    volatile long[] frozenStat;

    FakeSource(byte[] bytes, long mtime) {
        this.bytes = bytes;
        this.mtime = mtime;
    }

    /** A source whose first bytes are an ID3 head, then a counting pattern. */
    static FakeSource mp3(int size) {
        byte[] b = new byte[size];
        b[0] = 'I';
        b[1] = 'D';
        b[2] = '3';
        b[3] = 4;
        for (int i = 10; i < size; i++) b[i] = (byte) (i * 31 + 7);
        return new FakeSource(b, 1_700_000_000_000L);
    }

    FakeSource freezeStat() {
        frozenStat = new long[] {bytes.length, mtime};
        return this;
    }

    void change(byte[] next, long nextMtime) {
        bytes = next;
        mtime = nextMtime;
    }

    @Override
    public long size() {
        long[] f = frozenStat;
        return f != null ? f[0] : bytes.length;
    }

    @Override
    public long lastModified() {
        long[] f = frozenStat;
        return f != null ? f[1] : mtime;
    }

    @Override
    public synchronized InputStream openAt(long offset) throws IOException {
        if (denied) throw new SecurityException("grant gone");
        if (gone) throw new FileNotFoundException("gone");
        opened.add(offset);
        byte[] b = bytes;
        return new ByteArrayInputStream(b, (int) offset, b.length - (int) offset);
    }
}
