package ca.erplibre.home.media;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.net.UnknownServiceException;
import java.security.MessageDigest;
import java.util.concurrent.atomic.AtomicBoolean;

import okhttp3.Call;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Sends one local file to an Odoo album: mobile_begin, then chunks PUT to
 * the upload route at the offset the server confirmed, then mobile_finish.
 * The server's received is the only truth: every answer that carries it
 * (begin, a chunk, offset_mismatch, incomplete, status) moves the job's
 * confirmed offset there, forward or back, and the next chunk is read from
 * that offset, so a resume after a cut, a kill or another phone on the same
 * upload never sends a byte twice nor skips one. A chunk sits in memory
 * once, in one reused buffer, because its SHA-256 header precedes its body.
 *
 * The file is hashed first when the job has no hash, no size, or a size or
 * mtime that differ from the file's; a hash that changed aborts the upload
 * begun under the old one. A 401 or AccessDenied stops at key_needed with
 * the offset kept; a 507 stops at quota_exceeded or server_full; a database
 * mismatch, a route that does not answer JSON and a cleartext refusal fail
 * the job and block its server (Outcome.blocksServer). Refusals of a file
 * (name, kind, size) skip it. Unreachable servers and 5xx answers are
 * retried after TransferBackoff's delays, busy ones every BUSY_MS. upload
 * never throws; cancel ends the request in flight from another thread.
 */
final class ChunkUploader {

    interface Listener {
        /** The server confirmed j.confirmed bytes. */
        void confirmed(TransferJob j);

        /** j was hashed: j.sha256, j.size and j.mtime are the file's. */
        void hashed(TransferJob j);

        /** mobile_abort of upload did not reach the server: the caller keeps it pending. */
        default void abortLeft(TransferJob j, String upload) {}
    }

    static final String MODEL = "erplibre.media.upload";
    static final MediaType OCTET = MediaType.parse("application/octet-stream");
    static final int MAX_CHUNK_MISMATCH = 3;
    static final int MAX_RESTARTS = 3;
    static final long VERIFY_FIRST_MS = 5_000L;
    static final long VERIFY_MAX_MS = 60_000L;
    static final long VERIFY_BUDGET_MS = 600_000L;

    private static final int BEGIN = 0;
    private static final int PUT = 1;
    private static final int FINISH = 2;
    private static final int STATUS = 3;

    /** Unwinds a run with its outcome. */
    private static final class Stop extends Exception {
        final Outcome outcome;

        Stop(Outcome o) {
            super(o.state, null, false, false);
            this.outcome = o;
        }
    }

    private final OkHttpClient http;
    private final MediaRpc rpc;
    private final Sleeper sleeper;
    private volatile Call current;

    ChunkUploader(OkHttpClient http, MediaRpc rpc, Sleeper s) {
        this.http = http;
        this.rpc = rpc;
        this.sleeper = s;
    }

    /** Ends the request in flight, if any; the run then reads the stop flag of its gate. */
    void cancel() {
        Call c = current;
        if (c != null) c.cancel();
        rpc.cancel();
    }

    /** mobile_abort(upload): true when the server dropped it or never had it, false to retry later. */
    boolean abort(TransferKeys.Key k, String upload) {
        try {
            rpc.call(k, MODEL, "mobile_abort", new JSONArray().put(upload));
            return true;
        } catch (MediaRpcException e) {
            return e.kind == MediaRpcException.Kind.CODE && "not_found".equals(e.code);
        }
    }

    Outcome upload(TransferKeys.Key k, TransferJob j, FileSource src, Gate g, Listener l) {
        Run r = new Run(k, j, src, g, l);
        try {
            return r.run();
        } catch (Stop s) {
            return s.outcome;
        } catch (SecurityException e) {
            return Outcome.of(TransferJob.DENIED, "denied");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return Outcome.of(TransferJob.INTERRUPTED, null);
        } catch (RuntimeException e) {
            return Outcome.of(TransferJob.FAILED, "protocol");
        } finally {
            r.close();
        }
    }

    /** The state of one upload run. */
    private final class Run {
        final TransferKeys.Key k;
        final TransferJob j;
        final FileSource src;
        final Gate g;
        final Listener l;
        long chunkSize;
        ChunkSizer sizer;
        byte[] buf;
        InputStream in;
        long inPos = -1;
        int busy;
        int chunkMismatch;
        int hashResends;
        int restarts;
        long verifyWait;
        long verifySpent;

        Run(TransferKeys.Key k, TransferJob j, FileSource src, Gate g, Listener l) {
            this.k = k;
            this.j = j;
            this.src = src;
            this.g = g;
            this.l = l;
        }

        Outcome run() throws Stop, InterruptedException {
            int phase = BEGIN;
            while (true) {
                if (phase == BEGIN) {
                    phase = begin();
                } else if (phase == PUT) {
                    phase = putAll();
                } else if (phase == FINISH) {
                    if (changed()) {
                        phase = BEGIN;
                        continue;
                    }
                    phase = answered(finishCall());
                } else {
                    phase = answered(statusCall());
                }
                if (phase < 0) return Outcome.of(TransferJob.FAILED, "protocol");
            }
        }

        void close() {
            closeIn();
        }

        // ---- hashing -------------------------------------------------------

        void ensureHash() throws Stop {
            boolean stale = j.sha256 == null || j.size < 0 || (src.size() >= 0 && src.size() != j.size)
                || src.lastModified() != j.mtime;
            if (stale) rehash();
        }

        /** Hashes the file anew; a hash other than the job's aborts the upload begun under it. */
        void rehash() throws Stop {
            closeIn();
            final long[] count = {0};
            final AtomicBoolean cancelled = new AtomicBoolean(false);
            String sha;
            try (InputStream s = src.openAt(0)) {
                sha = StreamHash.sha256(s, cancelled, bytes -> {
                    count[0] = bytes;
                    if (g.stopped(j.id)) cancelled.set(true);
                });
            } catch (StreamHash.Cancelled e) {
                throw new Stop(Outcome.of(TransferJob.PAUSED, null));
            } catch (FileNotFoundException e) {
                throw gone();
            } catch (IOException e) {
                throw gone();
            }
            String old = j.sha256;
            j.sha256 = sha;
            j.size = count[0];
            j.mtime = src.lastModified();
            l.hashed(j);
            if (old != null && !old.equals(sha) && j.upload != null) {
                dropUpload();
                setConfirmed(0);
            }
        }

        /** Whether the file changed since its hash; then it is hashed again and a changed hash begins again. */
        boolean changed() throws Stop {
            boolean differs = (src.size() >= 0 && src.size() != j.size) || src.lastModified() != j.mtime;
            if (!differs) return false;
            String old = j.sha256;
            rehash();
            return !j.sha256.equals(old);
        }

        void dropUpload() {
            String upload = j.upload;
            j.upload = null;
            if (upload != null && !abort(k, upload)) l.abortLeft(j, upload);
        }

        Stop gone() {
            dropUpload();
            return new Stop(Outcome.of(TransferJob.FAILED, "gone"));
        }

        // ---- begin, finish, status -----------------------------------------

        int begin() throws Stop, InterruptedException {
            if (++restarts > MAX_RESTARTS + 1) throw new Stop(Outcome.of(TransferJob.FAILED, "protocol"));
            ensureHash();
            JSONObject meta = null;
            if (j.meta != null) {
                try {
                    meta = new JSONObject(j.meta);
                } catch (JSONException e) {
                    meta = null;
                }
            }
            JSONArray args = new JSONArray().put(j.albumId).put(j.name).put(j.size).put(j.sha256)
                .put(k.deviceUuid).put(meta != null ? meta : new JSONObject());
            JSONObject b;
            try {
                b = object(call("mobile_begin", args));
            } catch (MediaRpcException e) {
                throw new Stop(beginRefusal(e));
            }
            String state = b.optString("state");
            if ("exists".equals(state)) {
                return done(b.optLong("track_id"));
            }
            String upload = b.optString("upload", null);
            if (upload == null || upload.isEmpty()) return -1;
            j.upload = upload;
            if ("verifying".equals(state)) return verifyingWait();
            if (!"open".equals(state)) return -1;
            long size = b.optLong("chunk_size", 0L);
            if (size <= 0) return -1;
            if (sizer == null || size != chunkSize) {
                chunkSize = size;
                sizer = new ChunkSizer(size);
            }
            setConfirmed(b.optLong("received", 0L));
            return j.confirmed >= j.size ? FINISH : PUT;
        }

        Object finishCall() throws Stop, InterruptedException {
            try {
                return call("mobile_finish", new JSONArray().put(j.upload).put(j.sha256));
            } catch (MediaRpcException e) {
                return e;
            }
        }

        Object statusCall() throws Stop, InterruptedException {
            try {
                return call("mobile_status", new JSONArray().put(j.upload));
            } catch (MediaRpcException e) {
                return e;
            }
        }

        /** The next phase after an answer of mobile_finish or mobile_status (or its refusal). */
        int answered(Object a) throws Stop, InterruptedException {
            if (a instanceof MediaRpcException) {
                MediaRpcException e = (MediaRpcException) a;
                if ("incomplete".equals(e.code)) {
                    setConfirmed(e.context.optLong("received", j.confirmed));
                    return PUT;
                }
                if ("not_found".equals(e.code)) {
                    j.upload = null;
                    setConfirmed(0);
                    return BEGIN;
                }
                throw new Stop(common(e));
            }
            JSONObject o = object(a);
            String state = o.optString("state");
            if ("done".equals(state)) return done(o.optLong("track_id"));
            if ("verifying".equals(state)) return verifyingWait();
            if ("open".equals(state)) {
                setConfirmed(o.optLong("received", 0L));
                return j.confirmed >= j.size ? FINISH : PUT;
            }
            if ("failed".equals(state)) {
                String reason = o.optString("reason", "");
                if ("hash_mismatch".equals(reason)) return hashMismatch();
                j.upload = null;
                if ("name_taken".equals(reason) || "not_media".equals(reason)) {
                    throw new Stop(Outcome.of(TransferJob.SKIPPED, reason));
                }
                if ("not_allowed".equals(reason) || "verify_timeout".equals(reason)) {
                    throw new Stop(Outcome.of(TransferJob.FAILED, reason));
                }
                throw new Stop(Outcome.of(TransferJob.FAILED, "protocol"));
            }
            return -1;
        }

        /** The server's hash differs: the upload reopened at 0. A changed file begins again, else one resend. */
        int hashMismatch() throws Stop {
            setConfirmed(0);
            String old = j.sha256;
            rehash();
            if (!j.sha256.equals(old)) return BEGIN;
            if (++hashResends > 1) {
                j.upload = null;
                throw new Stop(Outcome.of(TransferJob.FAILED, "hash_mismatch"));
            }
            return PUT;
        }

        /** Waits for the server's verification: 5 s, doubled up to 60 s, at most VERIFY_BUDGET_MS in this run. */
        int verifyingWait() throws Stop, InterruptedException {
            if (verifySpent >= VERIFY_BUDGET_MS || g.stopped(j.id)) {
                Outcome o = Outcome.of(TransferJob.VERIFYING, null);
                j.nextCheckAt = System.currentTimeMillis() + VERIFY_MAX_MS;
                throw new Stop(o);
            }
            verifyWait = verifyWait == 0 ? VERIFY_FIRST_MS : Math.min(VERIFY_MAX_MS, verifyWait * 2);
            sleeper.sleep(verifyWait);
            verifySpent += verifyWait;
            return STATUS;
        }

        int done(long trackId) throws Stop {
            j.trackId = trackId;
            j.upload = null;
            throw new Stop(new Outcome(TransferJob.DONE, null, trackId, null));
        }

        Outcome beginRefusal(MediaRpcException e) {
            String c = e.code;
            if ("name_taken".equals(c) || "bad_name".equals(c) || "too_large".equals(c) || "not_media".equals(c)) {
                return Outcome.of(TransferJob.SKIPPED, c);
            }
            return common(e);
        }

        Outcome common(MediaRpcException e) {
            String c = e.code;
            if ("quota_exceeded".equals(c)) {
                return new Outcome(TransferJob.QUOTA_EXCEEDED, c, 0L, Outcome.whitelist(e.context));
            }
            if ("server_full".equals(c)) return new Outcome(TransferJob.SERVER_FULL, c, 0L, null);
            if ("not_allowed".equals(c)) return Outcome.of(TransferJob.FAILED, c);
            return new Outcome(TransferJob.FAILED, "protocol", 0L, Outcome.whitelist(e.context));
        }

        /**
         * rpc.call with the transport retried: a cut or a 5xx backs off, busy
         * waits BUSY_MS; a refused key, a cleartext refusal, another status
         * and a malformed answer stop the run. A contract code other than
         * busy is thrown back to the caller.
         */
        Object call(String method, JSONArray args) throws Stop, InterruptedException, MediaRpcException {
            while (true) {
                try {
                    Object o = rpc.call(k, MODEL, method, args);
                    j.attempts = 0;
                    return o;
                } catch (MediaRpcException e) {
                    switch (e.kind) {
                        case KEY_REFUSED:
                            throw new Stop(Outcome.of(TransferJob.KEY_NEEDED, "refused"));
                        case HTTP_REFUSED:
                            throw new Stop(Outcome.of(TransferJob.FAILED, "http_refused"));
                        case PROTOCOL:
                            throw new Stop(Outcome.of(TransferJob.FAILED, "protocol"));
                        case HTTP:
                            if (e.status == 401) throw new Stop(Outcome.of(TransferJob.KEY_NEEDED, "refused"));
                            if (!retryable(e.status)) throw new Stop(Outcome.of(TransferJob.FAILED, "no_route"));
                            backoff();
                            break;
                        case UNREACHABLE:
                            backoff();
                            break;
                        default:
                            if ("busy".equals(e.code)) {
                                waitBusy();
                                break;
                            }
                            throw e;
                    }
                }
            }
        }

        // ---- chunks --------------------------------------------------------

        int putAll() throws Stop, InterruptedException {
            if (!MediaRoutes.allowed(k.url, k.allowHttp)) throw new Stop(Outcome.of(TransferJob.FAILED, "http_refused"));
            while (j.confirmed < j.size) {
                if (g.stopped(j.id)) throw new Stop(Outcome.of(TransferJob.PAUSED, null));
                if (!g.networkOk(k.allowMetered)) throw new Stop(Outcome.of(TransferJob.WAITING_NETWORK, null));
                int len = (int) Math.min(Math.min(sizer.next(), chunkSize), j.size - j.confirmed);
                if (buf == null || buf.length < len) buf = new byte[(int) Math.min(chunkSize, j.size)];
                long offset = j.confirmed;
                if (!read(offset, len)) {
                    closeIn();
                    rehash();
                    return BEGIN;
                }
                MessageDigest d = StreamHash.digest();
                d.update(buf, 0, len);
                String chunkSha = StreamHash.hex(d.digest());
                Request req = new Request.Builder().url(MediaRoutes.upload(k, j.upload, offset))
                    .header("Authorization", "Bearer " + k.key)
                    .header("X-Chunk-SHA256", chunkSha)
                    .put(RequestBody.create(buf, OCTET, 0, len))
                    .build();
                long started = System.nanoTime();
                int status;
                String type;
                String text;
                Call c = http.newCall(req);
                current = c;
                try (Response r = c.execute()) {
                    status = r.code();
                    type = r.header("Content-Type", "");
                    ResponseBody rb = r.body();
                    text = rb == null ? "" : rb.string();
                } catch (UnknownServiceException e) {
                    throw new Stop(Outcome.of(TransferJob.FAILED, "http_refused"));
                } catch (IOException e) {
                    closeIn();
                    if (g.stopped(j.id)) throw new Stop(Outcome.of(TransferJob.PAUSED, null));
                    if (!g.networkOk(k.allowMetered)) throw new Stop(Outcome.of(TransferJob.WAITING_NETWORK, null));
                    backoff();
                    continue;
                } finally {
                    current = null;
                }
                long elapsedMs = (System.nanoTime() - started) / 1_000_000L;
                if (status == 401) throw new Stop(Outcome.of(TransferJob.KEY_NEEDED, "refused"));
                JSONObject json = jsonOf(type, text);
                String code = json == null ? null : json.optString("error", null);
                if (status == 200 && json != null && code == null && json.has("received")) {
                    j.attempts = 0;
                    busy = 0;
                    sizer.record(len, elapsedMs);
                    setConfirmed(json.optLong("received"));
                    continue;
                }
                if (code != null) {
                    int next = chunkCode(code, json, len);
                    if (next >= 0) return next;
                    continue;
                }
                if (status == 413) {
                    if (len <= ChunkSizer.MIN) throw new Stop(Outcome.of(TransferJob.FAILED, "proxy_refuses"));
                    sizer.capBelow(len);
                    closeIn();
                    continue;
                }
                if (retryable(status)) {
                    closeIn();
                    backoff();
                    continue;
                }
                throw new Stop(Outcome.of(TransferJob.FAILED, status == 200 ? "protocol" : "no_route"));
            }
            closeIn();
            return FINISH;
        }

        /** The next phase after a contract code of the upload route, or -1 to go on sending. */
        int chunkCode(String code, JSONObject json, int len) throws Stop, InterruptedException {
            switch (code) {
                case "offset_mismatch":
                    setConfirmed(json.optLong("received", j.confirmed));
                    return -1;
                case "busy":
                    closeIn();
                    waitBusy();
                    return -1;
                case "not_found":
                    closeIn();
                    j.upload = null;
                    setConfirmed(0);
                    return BEGIN;
                case "not_open":
                    closeIn();
                    return STATUS;
                case "chunk_hash_mismatch":
                    closeIn();
                    if (++chunkMismatch >= MAX_CHUNK_MISMATCH) {
                        throw new Stop(Outcome.of(TransferJob.FAILED, "chunk_hash_mismatch"));
                    }
                    return -1;
                case "chunk_too_large":
                    if (len <= ChunkSizer.MIN) throw new Stop(Outcome.of(TransferJob.FAILED, "proxy_refuses"));
                    sizer.capBelow(len);
                    closeIn();
                    return -1;
                case "not_media":
                    j.upload = null;
                    throw new Stop(Outcome.of(TransferJob.SKIPPED, "not_media"));
                case "quota_exceeded":
                    throw new Stop(new Outcome(TransferJob.QUOTA_EXCEEDED, code, 0L, Outcome.whitelist(json)));
                case "server_full":
                    throw new Stop(new Outcome(TransferJob.SERVER_FULL, code, 0L, null));
                case "database_mismatch":
                    throw new Stop(Outcome.of(TransferJob.FAILED, "database_mismatch"));
                default:
                    throw new Stop(new Outcome(TransferJob.FAILED, "protocol", 0L, Outcome.whitelist(json)));
            }
        }

        /**
         * Reads len bytes at offset into buf; false when the file ends first:
         * it changed, so putAll hashes it again and begins again, which
         * aborts an upload begun under another hash and counts in restarts.
         */
        boolean read(long offset, int len) throws Stop {
            try {
                if (in == null || inPos != offset) {
                    closeIn();
                    in = src.openAt(offset);
                    inPos = offset;
                }
                int got = 0;
                while (got < len) {
                    int n = in.read(buf, got, len - got);
                    if (n < 0) return false;
                    got += n;
                }
                inPos += len;
                return true;
            } catch (FileNotFoundException e) {
                closeIn();
                throw gone();
            } catch (IOException e) {
                closeIn();
                throw gone();
            }
        }

        void closeIn() {
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) {
                    // a stream that fails to close holds nothing to keep
                }
            }
            in = null;
            inPos = -1;
        }

        void setConfirmed(long received) {
            j.confirmed = Math.max(0L, received);
            l.confirmed(j);
        }

        void backoff() throws Stop, InterruptedException {
            j.attempts++;
            if (TransferBackoff.exhausted(j.attempts)) throw new Stop(Outcome.of(TransferJob.FAILED, "unreachable"));
            if (g.stopped(j.id)) throw new Stop(Outcome.of(TransferJob.PAUSED, null));
            if (!g.networkOk(k.allowMetered)) throw new Stop(Outcome.of(TransferJob.WAITING_NETWORK, null));
            sleeper.sleep(TransferBackoff.delayMs(j.attempts));
        }

        void waitBusy() throws Stop, InterruptedException {
            if (++busy > TransferBackoff.MAX_BUSY) throw new Stop(Outcome.of(TransferJob.FAILED, "unreachable"));
            if (g.stopped(j.id)) throw new Stop(Outcome.of(TransferJob.PAUSED, null));
            sleeper.sleep(TransferBackoff.BUSY_MS);
        }
    }

    static boolean retryable(int status) {
        return status == 408 || status == 429 || status >= 500;
    }

    /** The JSON object of an answer whose type is JSON, or null. */
    static JSONObject jsonOf(String type, String text) {
        if (type == null || !type.toLowerCase(java.util.Locale.ROOT).contains("json")) return null;
        try {
            return new JSONObject(text);
        } catch (JSONException e) {
            return null;
        }
    }

    static JSONObject object(Object o) throws Stop {
        if (o instanceof JSONObject) return (JSONObject) o;
        throw new Stop(Outcome.of(TransferJob.FAILED, "protocol"));
    }
}
