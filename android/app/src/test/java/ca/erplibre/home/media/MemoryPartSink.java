package ca.erplibre.home.media;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * A PartSink in memory with the knobs of a provider: no seeking, a stream
 * that is not a regular file (notDurable) and keeps only its first
 * storedUpTo bytes without an error, a disk full after some bytes, a lost
 * grant, free space, names already taken in the folder, a rename that
 * suffixes the name, and onDelete, run when the part is deleted (a folder
 * that drops the document).
 */
final class MemoryPartSink implements PartSink {

    byte[] data = new byte[0];
    Long free;
    boolean notSeekable;
    boolean notDurable;
    long storedUpTo = -1;
    boolean denied;
    long fullAfter = -1;
    boolean suffixOnRename;
    final Set<String> takenFolded = new HashSet<>();
    int truncates;
    int reads;
    int opens;
    boolean deleted;
    String committed;
    int commits;
    Runnable onDelete;

    MemoryPartSink holding(byte[] b) {
        data = b.clone();
        return this;
    }

    @Override
    public synchronized long length() {
        return data.length;
    }

    @Override
    public synchronized InputStream read() {
        reads++;
        return new ByteArrayInputStream(data.clone());
    }

    @Override
    public synchronized OutputStream openAt(long offset) throws IOException {
        if (denied) throw new SecurityException("grant gone");
        opens++;
        if (notSeekable && offset > 0) throw new NotSeekable();
        if (offset == 0) data = new byte[0];
        if (offset != data.length) throw new IOException("offset " + offset + " is not the end " + data.length);
        return new OutputStream() {
            @Override
            public void write(int b) throws IOException {
                write(new byte[] {(byte) b}, 0, 1);
            }

            @Override
            public void write(byte[] b, int off, int len) throws IOException {
                synchronized (MemoryPartSink.this) {
                    if (fullAfter >= 0 && data.length + len > fullAfter) {
                        throw new IOException("write failed: ENOSPC (No space left on device)");
                    }
                    byte[] next = Arrays.copyOf(data, data.length + len);
                    System.arraycopy(b, off, next, data.length, len);
                    data = storedUpTo >= 0 && next.length > storedUpTo ? Arrays.copyOf(next, (int) storedUpTo) : next;
                }
            }
        };
    }

    @Override
    public boolean durable() {
        return !notDurable;
    }

    @Override
    public synchronized void truncate() {
        truncates++;
        data = new byte[0];
    }

    @Override
    public Long freeBytes() {
        return free;
    }

    @Override
    public synchronized String commit(String name) throws IOException {
        commits++;
        if (takenFolded.contains(ImportNames.fold(name)) || suffixOnRename) {
            delete();
            throw new Conflict();
        }
        committed = name;
        return name;
    }

    @Override
    public synchronized void delete() {
        deleted = true;
        data = new byte[0];
        if (onDelete != null) onDelete.run();
    }
}
