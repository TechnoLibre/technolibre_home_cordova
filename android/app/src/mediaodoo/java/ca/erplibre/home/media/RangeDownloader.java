package ca.erplibre.home.media;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.UnknownServiceException;
import java.security.MessageDigest;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import okhttp3.Call;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Downloads one track of an Odoo album into a PartSink, by bounded Range
 * GETs on the bearer content route. The part is kept between runs: a
 * resume re-hashes what it holds, then asks for the next byte. Each 206 is
 * checked before a byte is written: its Content-Range must start where the
 * part ends and name the track's size, and an ETag, when it is a strong
 * quoted 64-hex value, must be the track's SHA-256 (a proxy serving the
 * file under x_sendfile sends its own ETag, which is ignored). A 206 may
 * end before the asked end: the next range starts after its real end. A
 * 200 is the whole file and restarts the part from 0. Every body is
 * streamed in 64 KiB buffers into the part and the digest, then synced.
 * One part stream serves every range of a run, positioned once: a provider
 * that cannot seek (a pipe) then downloads a whole file in one run, and
 * only a resume of a part that already holds bytes starts it over at 0.
 *
 * Once complete, the SHA-256 must be the track's, else the part restarts
 * once from 0 and then fails hash_mismatch and is deleted. That digest is
 * over the bytes sent; a part whose stream is not a regular file (not
 * durable: its sync reaches nothing) is also read back whole, its length
 * and SHA-256 those of the track, under the same retry. Its head must be
 * media of its name's kind (MediaSniff and ImportNames.typed, the import's
 * rule), so a server never plants a file whose bytes contradict its
 * extension. Only then is it renamed to exactly its name: a taken name is
 * a conflict, never a suffixed twin. A disk full (ENOSPC) keeps the part
 * and stops no_space; free space below the remaining bytes plus
 * ImportLimits.RESERVE_BYTES stops before any request. A 401 stops at
 * key_needed; a 404 that is JSON not_found means the track was removed
 * (skipped, part deleted), any other 404 or 409 is a route that does not
 * run and blocks the server with the part kept. Every outcome that deletes
 * the part, or renames it into the album, clears the job's partId and
 * partName (forgetPart): a provider whose document ids are paths gives a
 * later file at that place the same id, which a cancel or a clear must
 * never delete. download never throws.
 */
final class RangeDownloader {

    interface Listener {
        void confirmed(TransferJob j);
    }

    static final long RANGE_CAP = 16_777_216L;

    private static final Pattern CONTENT_RANGE = Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+)");
    private static final Pattern STRONG_SHA_ETAG = Pattern.compile("\"([0-9a-f]{64})\"");

    /** Unwinds a run with its outcome. */
    private static final class Stop extends Exception {
        final Outcome outcome;

        Stop(Outcome o) {
            super(o.state, null, false, false);
            this.outcome = o;
        }
    }

    /** A write into the part that failed, told apart from a failed read of the answer; written came before. */
    private static final class WriteFailed extends IOException {
        final long written;

        WriteFailed(IOException cause, long written) {
            super(cause.getMessage(), cause);
            this.written = written;
        }
    }

    private final OkHttpClient http;
    private final Sleeper sleeper;
    private volatile Call current;

    RangeDownloader(OkHttpClient http, Sleeper s) {
        this.http = http;
        this.sleeper = s;
    }

    void cancel() {
        Call c = current;
        if (c != null) c.cancel();
    }

    Outcome download(TransferKeys.Key k, TransferJob j, PartSink sink, Gate g, Listener l) {
        try {
            return run(k, j, sink, g, l);
        } catch (Stop s) {
            return s.outcome;
        } catch (SecurityException e) {
            return Outcome.of(TransferJob.DENIED, "denied");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return Outcome.of(TransferJob.INTERRUPTED, null);
        } catch (RuntimeException e) {
            return Outcome.of(TransferJob.FAILED, "protocol");
        }
    }

    private Outcome run(TransferKeys.Key k, TransferJob j, PartSink sink, Gate g, Listener l)
        throws Stop, InterruptedException {
        if (j.size > ImportLimits.MAX_FILE_BYTES || j.size < 0) return Outcome.of(TransferJob.SKIPPED, "too_large");
        if (!MediaRoutes.allowed(k.url, k.allowHttp)) return Outcome.of(TransferJob.FAILED, "http_refused");
        long have = io(sink::length);
        if (have > j.size) {
            io(() -> {
                sink.truncate();
                return 0L;
            });
            have = 0;
        }
        Long free = sink.freeBytes();
        if (free != null && j.size - have > free - ImportLimits.RESERVE_BYTES) {
            return Outcome.of(TransferJob.NO_SPACE, ImportLimits.NO_SPACE);
        }
        MessageDigest digest = rehash(sink, have);
        ChunkSizer sizer = new ChunkSizer(RANGE_CAP);
        int hashRetries = 0;
        int wrongRanges = 0;
        int unsatisfiable = 0;
        byte[] buf = new byte[StreamHash.BUFFER];
        OutputStream out = null;
        try {
            while (true) {
                if (have >= j.size) {
                    if (out != null) {
                        OutputStream o = out;
                        out = null;
                        closeOut(o);
                    }
                    String sha = StreamHash.hex(digest.digest());
                    if (!sha.equals(j.sha256) || (!sink.durable() && !stored(sink, j))) {
                        if (++hashRetries > 1) {
                            drop(j, sink);
                            return Outcome.of(TransferJob.FAILED, "hash_mismatch");
                        }
                        truncate(sink);
                        have = 0;
                        confirm(j, l, 0);
                        digest = StreamHash.digest();
                        continue;
                    }
                    return commit(j, sink);
                }
                if (g.stopped(j.id)) return Outcome.of(TransferJob.PAUSED, null);
                if (!g.networkOk(k.allowMetered)) return Outcome.of(TransferJob.WAITING_NETWORK, null);
                if (out == null) {
                    try {
                        out = sink.openAt(have);
                    } catch (PartSink.NotSeekable e) {
                        truncate(sink);
                        have = 0;
                        confirm(j, l, 0);
                        digest = StreamHash.digest();
                        out = io(() -> sink.openAt(0));
                    } catch (IOException e) {
                        throw writeStop(e);
                    }
                }
                long len = Math.min(sizer.next(), j.size - have);
                long end = have + len - 1;
                Request req = new Request.Builder().url(MediaRoutes.content(k, j.trackId))
                    .header("Authorization", "Bearer " + k.key)
                    .header("Range", "bytes=" + have + "-" + end)
                    .header("Accept-Encoding", "identity")
                    .get().build();
                long started = System.nanoTime();
                Call c = http.newCall(req);
                current = c;
                long written = 0;
                try (Response r = c.execute()) {
                    int status = r.code();
                    if (status == 401) return Outcome.of(TransferJob.KEY_NEEDED, "refused");
                    String encoding = r.header("Content-Encoding");
                    if (status == 206 || status == 200) {
                        if (encoding != null && !"identity".equalsIgnoreCase(encoding.trim())) {
                            return Outcome.of(TransferJob.FAILED, "protocol");
                        }
                        String etag = r.header("ETag");
                        if (etag != null) {
                            Matcher m = STRONG_SHA_ETAG.matcher(etag.trim());
                            if (m.matches() && !m.group(1).equals(j.sha256)) {
                                closeQuietly(out);
                                out = null;
                                drop(j, sink);
                                return Outcome.of(TransferJob.FAILED, "changed");
                            }
                        }
                    }
                    if (status == 206) {
                        Matcher m = CONTENT_RANGE.matcher(r.header("Content-Range", ""));
                        long a = -1;
                        long b = -1;
                        long total = -1;
                        if (m.matches()) {
                            a = Long.parseLong(m.group(1));
                            b = Long.parseLong(m.group(2));
                            total = Long.parseLong(m.group(3));
                        }
                        if (a != have || total != j.size || b < a || b >= j.size || b > end) {
                            if (++wrongRanges > 1) return Outcome.of(TransferJob.FAILED, "protocol");
                            continue;
                        }
                        written = stream(r.body(), out, digest, buf, b - a + 1);
                        have += written;
                        syncOut(out);
                        j.attempts = 0;
                        confirm(j, l, have);
                        sizer.record(written, (System.nanoTime() - started) / 1_000_000L);
                        continue;
                    }
                    if (status == 200) {
                        if (have > 0) {
                            closeQuietly(out);
                            out = null;
                            truncate(sink);
                            have = 0;
                            confirm(j, l, 0);
                            digest = StreamHash.digest();
                            out = io(() -> sink.openAt(0));
                        }
                        written = stream(r.body(), out, digest, buf, j.size);
                        have += written;
                        syncOut(out);
                        j.attempts = 0;
                        confirm(j, l, have);
                        continue;
                    }
                    String text = r.body() == null ? "" : r.body().string();
                    JSONObject json = ChunkUploader.jsonOf(r.header("Content-Type", ""), text);
                    String code = json == null ? null : json.optString("error", null);
                    if (status == 416 || "range_not_satisfiable".equals(code)) {
                        if (++unsatisfiable > 1) return Outcome.of(TransferJob.FAILED, "protocol");
                        closeQuietly(out);
                        out = null;
                        truncate(sink);
                        have = 0;
                        confirm(j, l, 0);
                        digest = StreamHash.digest();
                        continue;
                    }
                    if ("not_found".equals(code)) {
                        closeQuietly(out);
                        out = null;
                        drop(j, sink);
                        return Outcome.of(TransferJob.SKIPPED, "gone");
                    }
                    if ("database_mismatch".equals(code)) return Outcome.of(TransferJob.FAILED, "database_mismatch");
                    if (code != null) return Outcome.of(TransferJob.FAILED, "protocol");
                    if (ChunkUploader.retryable(status)) {
                        backoff(k, j, g);
                        continue;
                    }
                    return Outcome.of(TransferJob.FAILED, "no_route");
                } catch (WriteFailed e) {
                    closeQuietly(out);
                    out = null;
                    confirm(j, l, have + e.written);
                    throw writeStop(e);
                } catch (UnknownServiceException e) {
                    return Outcome.of(TransferJob.FAILED, "http_refused");
                } catch (IOException e) {
                    long kept = have + partial;
                    partial = 0;
                    syncOut(out);
                    have = kept;
                    confirm(j, l, have);
                    if (g.stopped(j.id)) return Outcome.of(TransferJob.PAUSED, null);
                    if (!g.networkOk(k.allowMetered)) return Outcome.of(TransferJob.WAITING_NETWORK, null);
                    backoff(k, j, g);
                } finally {
                    current = null;
                }
            }
        } finally {
            if (out != null) closeQuietly(out);
        }
    }

    /** Bytes of the current body written into the part before a read failed. */
    private long partial;


    /**
     * Copies at most max bytes of body into out and digest, in 64 KiB
     * buffers; answers the bytes copied. A failed write throws
     * WriteFailed with the bytes written before; a failed read leaves
     * them in partial and throws.
     */
    private long stream(ResponseBody body, OutputStream out, MessageDigest digest, byte[] buf, long max)
        throws IOException {
        partial = 0;
        if (body == null) return 0;
        long n = 0;
        InputStream in = body.byteStream();
        while (n < max) {
            int want = (int) Math.min(buf.length, max - n);
            int got = in.read(buf, 0, want);
            if (got < 0) break;
            try {
                out.write(buf, 0, got);
            } catch (IOException e) {
                throw new WriteFailed(e, n);
            }
            digest.update(buf, 0, got);
            n += got;
            partial = n;
        }
        partial = 0;
        return n;
    }

    private Outcome commit(TransferJob j, PartSink sink) throws Stop {
        byte[] head = new byte[MediaSniff.HEAD_BYTES];
        int len = 0;
        try (InputStream in = sink.read()) {
            while (len < head.length) {
                int n = in.read(head, len, head.length - len);
                if (n < 0) break;
                len += n;
            }
        } catch (IOException e) {
            throw writeStop(e);
        }
        MediaSniff.Type type = MediaSniff.of(head, len);
        if (type == null || !j.name.equals(ImportNames.typed(j.name, type))) {
            drop(j, sink);
            return Outcome.of(TransferJob.FAILED, "not_media");
        }
        try {
            String saved = sink.commit(j.name);
            JSONObject extra = new JSONObject();
            try {
                extra.put("savedName", saved);
            } catch (org.json.JSONException ignored) {
                // a string always goes in
            }
            j.savedName = saved;
            j.forgetPart();
            return new Outcome(TransferJob.DONE, null, j.trackId, extra);
        } catch (PartSink.Conflict e) {
            j.forgetPart();
            return Outcome.of(TransferJob.SKIPPED, "conflict");
        } catch (IOException e) {
            throw writeStop(e);
        }
    }

    /** Deletes the part and forgets it, so that nothing deletes its id again. */
    private static void drop(TransferJob j, PartSink sink) {
        sink.delete();
        j.forgetPart();
    }

    /** Whether the part, read back whole, holds exactly j's size and SHA-256. */
    private static boolean stored(PartSink sink, TransferJob j) throws Stop {
        MessageDigest d = StreamHash.digest();
        byte[] buf = new byte[StreamHash.BUFFER];
        long n = 0;
        try (InputStream in = sink.read()) {
            int got;
            while ((got = in.read(buf)) >= 0) {
                d.update(buf, 0, got);
                n += got;
            }
        } catch (IOException e) {
            throw writeStop(e);
        }
        return n == j.size && StreamHash.hex(d.digest()).equals(j.sha256);
    }

    /** The SHA-256 state of the part's first have bytes. */
    private static MessageDigest rehash(PartSink sink, long have) throws Stop {
        MessageDigest d = StreamHash.digest();
        if (have <= 0) return d;
        byte[] buf = new byte[StreamHash.BUFFER];
        try (InputStream in = sink.read()) {
            long left = have;
            while (left > 0) {
                int n = in.read(buf, 0, (int) Math.min(buf.length, left));
                if (n < 0) throw new IOException("part shorter than its length");
                d.update(buf, 0, n);
                left -= n;
            }
        } catch (IOException e) {
            throw writeStop(e);
        }
        return d;
    }

    private void backoff(TransferKeys.Key k, TransferJob j, Gate g) throws Stop, InterruptedException {
        j.attempts++;
        if (TransferBackoff.exhausted(j.attempts)) throw new Stop(Outcome.of(TransferJob.FAILED, "unreachable"));
        if (g.stopped(j.id)) throw new Stop(Outcome.of(TransferJob.PAUSED, null));
        if (!g.networkOk(k.allowMetered)) throw new Stop(Outcome.of(TransferJob.WAITING_NETWORK, null));
        sleeper.sleep(TransferBackoff.delayMs(j.attempts));
    }

    private static void confirm(TransferJob j, Listener l, long have) {
        j.confirmed = have;
        l.confirmed(j);
    }

    private static void truncate(PartSink sink) throws Stop {
        io(() -> {
            sink.truncate();
            return 0L;
        });
    }

    /** Flushes and syncs the part stream, which stays open for the next range. */
    private static void syncOut(OutputStream out) throws Stop {
        try {
            out.flush();
        } catch (IOException e) {
            throw writeStop(e);
        }
    }

    private static void closeOut(OutputStream out) throws Stop {
        try {
            out.close();
        } catch (IOException e) {
            throw writeStop(e);
        }
    }

    private static void closeQuietly(OutputStream out) {
        try {
            out.close();
        } catch (IOException ignored) {
            // the part keeps what was synced before
        }
    }

    /** A failed write or read of the part: no_space on ENOSPC, else write_failed. */
    private static Stop writeStop(IOException e) {
        String m = e.getMessage();
        Throwable cause = e.getCause();
        if ((m != null && m.contains("ENOSPC"))
            || (cause != null && cause.getMessage() != null && cause.getMessage().contains("ENOSPC"))) {
            return new Stop(Outcome.of(TransferJob.NO_SPACE, ImportLimits.NO_SPACE));
        }
        return new Stop(Outcome.of(TransferJob.FAILED, "write_failed"));
    }

    private interface PartCall<T> {
        T call() throws IOException;
    }

    private static <T> T io(PartCall<T> c) throws Stop {
        try {
            return c.call();
        } catch (IOException e) {
            throw writeStop(e);
        }
    }
}
