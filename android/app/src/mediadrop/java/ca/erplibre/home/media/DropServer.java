package ca.erplibre.home.media;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.Closeable;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.LongSupplier;

import javax.net.ssl.SSLSocket;

/**
 * The drop page's server: one opening, one album, one session.
 *
 * Connections. An accept thread counts each connection, in all and per
 * client address, and closes it at once past MAX_CONNECTIONS or
 * MAX_PER_CLIENT, or when a session exists and the connection comes from
 * another address: one device never holds every handler, and once the
 * computer has logged in no other device is served. An admitted connection
 * gets SO_TIMEOUT_MS per read and a watchdog that closes it headDeadlineMs
 * after accept unless its TLS handshake and request head are complete by
 * then, so a client sending one byte at a time frees its handler. The
 * login body, the only body read before the code is checked, is read under
 * the same deadline (readBefore). Then one of HANDLER_THREADS answers one
 * request and closes the connection.
 *
 * Every read bounded by a total time ends by closing the socket at that
 * time (closeAt), not by a read timeout: on an SSLSocket one read waits
 * for a whole TLS record, and the read timeout restarts with each raw
 * byte of it, so a peer trickling one record would outlive any timeout.
 *
 * Requests. The Host header must name the phone's address and port (421
 * otherwise, so a page rebound to that address by DNS gets nothing). Under
 * /api/, an Origin or Sec-Fetch-Site header that names another site is
 * refused (403) before the body: the browser that accepted the certificate
 * may have another site open. The login requires a JSON content type (415
 * otherwise, before any attempt is counted), which a cross-site form or a
 * no-cors request cannot send. Every other /api/ route requires the session
 * token (DropAuth).
 *
 * Uploads. A PUT is checked before any body byte is read: token, a name
 * that decodes and passes ImportNames.clean, an extension that is media or
 * absent, ImportLimits.refuse on its Content-Length, one upload at a time,
 * MAX_FILES. Its body is then exactly Content-Length bytes streamed to the
 * sink, which applies the import's checks (type by the head, unique name,
 * bounds during the copy) and deletes its part on any failure. A body cut
 * short answers nothing and is reported as « cut ».
 *
 * An answer sent before the body is read is followed by a drain of that
 * body, up to DRAIN_MAX_BYTES or for DRAIN_MAX_MS: a socket closed with unread
 * data sends a TCP reset, and the browser would see a failed request
 * instead of the answer.
 *
 * Lifetime. The page closes IDLE_MS after its opening, its login or its
 * last upload byte, checked by a tick every TICK_MS; on five wrong codes;
 * on the page's « Finish »; and on stop() from the phone. stop() closes the
 * listening socket and every connection, cancels the upload in progress
 * (its part is deleted) and calls events.stopped once, after any other
 * event.
 */
final class DropServer implements DropHost {

    static final long IDLE_MS = 600_000L;
    static final long TICK_MS = 5_000L;
    static final int HANDLER_THREADS = 8;
    static final int MAX_CONNECTIONS = 16;
    static final int MAX_PER_CLIENT = 4;
    static final int SO_TIMEOUT_MS = 30_000;
    static final long HEAD_DEADLINE_MS = 10_000L;
    static final long DRAIN_MAX_BYTES = 8_388_608L;
    static final long DRAIN_MAX_MS = 5_000L;

    static final String STOP_CLOSED_BY_PAGE = "closed_by_page";
    static final String STOP_IDLE = "idle";
    static final String STOP_TOO_MANY_CODES = "too_many_codes";
    static final String STOP_FAILED = "failed";

    static final String REFUSED_NAME_INVALID = "name_invalid";
    static final String REFUSED_CUT = "cut";

    private static final String FILES = "/api/files/";

    private final ServerSocket listening;
    private final String host;
    private final String origin;
    private final String url;
    private final String fingerprint;
    private final DropAuth auth;
    private final DropSink sink;
    private final DropEvents events;
    private final LongSupplier clock;
    private final long headDeadlineMs;
    private final byte[] html;
    private final byte[] js;
    private final byte[] css;

    private final Object lock = new Object();
    private final Set<Socket> open = new HashSet<>();
    private final Map<String, Integer> perClient = new HashMap<>();
    private String sessionClient;

    private final Object eventLock = new Object();
    private final AtomicBoolean stopped = new AtomicBoolean();
    private final AtomicBoolean uploading = new AtomicBoolean();
    private volatile AtomicBoolean uploadCancel;
    private final AtomicLong lastActivity = new AtomicLong();
    private final AtomicLong received = new AtomicLong();
    private final AtomicInteger saved = new AtomicInteger();

    private final ThreadPoolExecutor handlers;
    private final ScheduledThreadPoolExecutor timers;

    /**
     * listening: bound and listening, TLS on the phone, plain in the
     * tests. host: « ip:port » as the Host header must name it. clock: the
     * wall-clock time in ms. lang: the app's language, for the page.
     */
    DropServer(ServerSocket listening, String host, String url, String fingerprint, DropAuth auth, DropSink sink,
               DropEvents events, LongSupplier clock, String lang, long headDeadlineMs) {
        this.listening = listening;
        this.host = host;
        this.origin = "https://" + host;
        this.url = url;
        this.fingerprint = fingerprint;
        this.auth = auth;
        this.sink = sink;
        this.events = events;
        this.clock = clock;
        this.headDeadlineMs = headDeadlineMs;
        this.html = DropPage.html(lang).getBytes(StandardCharsets.UTF_8);
        this.js = DropPage.JS.getBytes(StandardCharsets.UTF_8);
        this.css = DropPage.CSS.getBytes(StandardCharsets.UTF_8);
        this.lastActivity.set(clock.getAsLong());
        this.handlers = new ThreadPoolExecutor(HANDLER_THREADS, HANDLER_THREADS, 0L, TimeUnit.MILLISECONDS,
                new LinkedBlockingQueue<>(), daemons("drop-handler"));
        this.timers = new ScheduledThreadPoolExecutor(1, daemons("drop-timer"));
        this.timers.setRemoveOnCancelPolicy(true);
    }

    private static ThreadFactory daemons(String name) {
        AtomicInteger n = new AtomicInteger();
        return r -> {
            Thread t = new Thread(r, name + "-" + n.incrementAndGet());
            t.setDaemon(true);
            return t;
        };
    }

    // ---- DropHost --------------------------------------------------------

    @Override
    public String url() {
        return url;
    }

    @Override
    public String code() {
        return auth.code;
    }

    @Override
    public String fingerprint() {
        return fingerprint;
    }

    @Override
    public void stop(String reason) {
        if (!stopped.compareAndSet(false, true)) return;
        AtomicBoolean cancel = uploadCancel;
        if (cancel != null) cancel.set(true);
        closeQuietly(listening);
        List<Socket> all;
        synchronized (lock) {
            all = new ArrayList<>(open);
        }
        for (Socket s : all) closeQuietly(s);
        handlers.shutdownNow();
        timers.shutdownNow();
        synchronized (eventLock) {
            try {
                events.stopped(reason);
            } catch (RuntimeException ignored) {
                // The page is closed whatever the screen does with the event.
            }
        }
    }

    // ---- lifetime --------------------------------------------------------

    /** Starts the accept thread and the idle tick, after the waiting event. */
    void start() {
        long closesAt = closesAt();
        emit(() -> events.waiting(closesAt));
        Thread acceptor = new Thread(this::acceptLoop, "drop-accept");
        acceptor.setDaemon(true);
        acceptor.start();
        timers.scheduleWithFixedDelay(() -> {
            try {
                tick();
            } catch (RuntimeException ignored) {
                // A throwing task would cancel the tick for good.
            }
        }, TICK_MS, TICK_MS, TimeUnit.MILLISECONDS);
    }

    /** Closes the page when IDLE_MS have passed since the last activity. */
    void tick() {
        if (stopped.get()) return;
        if (clock.getAsLong() - lastActivity.get() >= IDLE_MS) stop(STOP_IDLE);
    }

    private void touch() {
        lastActivity.accumulateAndGet(clock.getAsLong(), Math::max);
    }

    private long closesAt() {
        return lastActivity.get() + IDLE_MS;
    }

    /** Runs an event unless the page is stopped, so stopped stays the last one. */
    private void emit(Runnable event) {
        synchronized (eventLock) {
            if (stopped.get()) return;
            try {
                event.run();
            } catch (RuntimeException ignored) {
                // The server's state does not depend on the screen.
            }
        }
    }

    // ---- connections -----------------------------------------------------

    private void acceptLoop() {
        while (!stopped.get()) {
            Socket s;
            try {
                s = listening.accept();
            } catch (IOException e) {
                if (!stopped.get()) stop(STOP_FAILED);
                return;
            }
            String client = s.getInetAddress().getHostAddress();
            if (!admit(s, client)) {
                closeQuietly(s);
                continue;
            }
            try {
                s.setSoTimeout(SO_TIMEOUT_MS);
                long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(headDeadlineMs);
                ScheduledFuture<?> watchdog = closeAt(s, deadline);
                handlers.execute(() -> handle(s, client, watchdog, deadline));
            } catch (IOException | RuntimeException e) {
                release(s, client);
                closeQuietly(s);
            }
        }
    }

    private boolean admit(Socket s, String client) {
        synchronized (lock) {
            if (stopped.get()) return false;
            if (sessionClient != null && !sessionClient.equals(client)) return false;
            if (open.size() >= MAX_CONNECTIONS) return false;
            Integer n = perClient.get(client);
            int count = n == null ? 0 : n;
            if (count >= MAX_PER_CLIENT) return false;
            open.add(s);
            perClient.put(client, count + 1);
            return true;
        }
    }

    private void release(Socket s, String client) {
        synchronized (lock) {
            if (!open.remove(s)) return;
            Integer n = perClient.get(client);
            if (n == null || n <= 1) {
                perClient.remove(client);
            } else {
                perClient.put(client, n - 1);
            }
        }
    }

    /** The session's address is the only one served from now on: the others' connections close. */
    private void keepOnly(String client) {
        List<Socket> others = new ArrayList<>();
        synchronized (lock) {
            sessionClient = client;
            for (Socket s : open) {
                if (!client.equals(s.getInetAddress().getHostAddress())) others.add(s);
            }
        }
        for (Socket s : others) closeQuietly(s);
    }

    /** deadline: System.nanoTime() at which the head deadline ends. */
    private void handle(Socket s, String client, ScheduledFuture<?> watchdog, long deadline) {
        try {
            if (s instanceof SSLSocket) ((SSLSocket) s).startHandshake();
            InputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = new BufferedOutputStream(s.getOutputStream());
            DropHttp.Request r;
            try {
                r = DropHttp.read(in);
            } catch (DropHttp.Error e) {
                if (!watchdog.cancel(false)) return;
                error(out, e.status, e.code);
                drain(s, in, -1);
                return;
            }
            if (!watchdog.cancel(false)) return;
            route(s, client, r, in, out, deadline);
        } catch (IOException | RuntimeException e) {
            // A failed handshake, a closed or timed out connection: nothing to answer.
        } finally {
            watchdog.cancel(false);
            release(s, client);
            closeQuietly(s);
        }
    }

    // ---- routes ----------------------------------------------------------

    /** The method a known path takes, or null for an unknown path. */
    private static String methodOf(String path) {
        switch (path) {
            case "/":
            case "/drop.js":
            case "/drop.css":
            case "/api/state":
                return "GET";
            case "/api/login":
            case "/api/close":
                return "POST";
            default:
                return path.startsWith(FILES) ? "PUT" : null;
        }
    }

    private void route(Socket s, String client, DropHttp.Request r, InputStream in, OutputStream out,
                       long deadline) throws IOException {
        if (!host.equals(r.headers.get("host"))) {
            early(s, r, in, out, 421, "misdirected");
            return;
        }
        String method = methodOf(r.path);
        if (method == null) {
            early(s, r, in, out, 404, "not_found");
            return;
        }
        if (!method.equals(r.method)) {
            early(s, r, in, out, 405, "method_not_allowed");
            return;
        }
        if (r.path.startsWith("/api/") && !sameOrigin(r)) {
            early(s, r, in, out, 403, "forbidden_origin");
            return;
        }
        switch (r.path) {
            case "/":
                asset(s, r, in, out, "text/html; charset=utf-8", html);
                return;
            case "/drop.js":
                asset(s, r, in, out, "text/javascript; charset=utf-8", js);
                return;
            case "/drop.css":
                asset(s, r, in, out, "text/css; charset=utf-8", css);
                return;
            case "/api/login":
                login(s, client, r, in, out, deadline);
                return;
            default:
                break;
        }
        if (!auth.authorized(r.headers.get("authorization"))) {
            early(s, r, in, out, 401, "unauthorized");
            return;
        }
        switch (r.path) {
            case "/api/state":
                DropHttp.json(out, 200, state());
                drain(s, in, Math.max(0L, r.contentLength));
                return;
            case "/api/close":
                try {
                    drain(s, in, Math.max(0L, r.contentLength));
                    DropHttp.json(out, 200, new JSONObject());
                } finally {
                    stop(STOP_CLOSED_BY_PAGE);
                }
                return;
            default:
                upload(s, r, in, out);
        }
    }

    /** No Origin or the page's own, and no Sec-Fetch-Site or same-origin. */
    private boolean sameOrigin(DropHttp.Request r) {
        String o = r.headers.get("origin");
        if (o != null && !o.equals(origin)) return false;
        String site = r.headers.get("sec-fetch-site");
        return site == null || site.equals("same-origin");
    }

    private void asset(Socket s, DropHttp.Request r, InputStream in, OutputStream out, String type, byte[] body)
            throws IOException {
        DropHttp.answer(out, 200, type, body);
        drain(s, in, Math.max(0L, r.contentLength));
    }

    private JSONObject state() {
        return obj("album", sink.album(),
                "freeBytes", sink.freeBytes(),
                "receivedBytes", received.get(),
                "files", saved.get(),
                "closesInMs", Math.max(0L, closesAt() - clock.getAsLong()));
    }

    private static boolean jsonType(String type) {
        if (type == null) return false;
        int semi = type.indexOf(';');
        String media = (semi >= 0 ? type.substring(0, semi) : type).trim().toLowerCase(Locale.ROOT);
        return media.equals("application/json");
    }

    private void login(Socket s, String client, DropHttp.Request r, InputStream in, OutputStream out,
                       long deadline) throws IOException {
        if (!jsonType(r.headers.get("content-type"))) {
            early(s, r, in, out, 415, "unsupported_media_type");
            return;
        }
        if (r.contentLength < 0) {
            early(s, r, in, out, 411, "length_required");
            return;
        }
        if (r.contentLength > DropHttp.MAX_JSON_BYTES) {
            early(s, r, in, out, 413, ImportLimits.TOO_LARGE);
            return;
        }
        byte[] body = new byte[(int) r.contentLength];
        readBefore(s, in, body, deadline);
        String code;
        try {
            Object c = new JSONObject(new String(body, StandardCharsets.UTF_8)).opt("code");
            code = c instanceof String ? (String) c : null;
        } catch (JSONException e) {
            code = null;
        }
        if (code == null) {
            error(out, 400, "bad_request");
            return;
        }
        DropAuth.Login l = auth.login(code);
        switch (l.kind) {
            case TOKEN:
                keepOnly(client);
                touch();
                long closesAt = closesAt();
                emit(() -> events.connected(closesAt));
                DropHttp.json(out, 200, obj("token", l.token,
                        "album", sink.album(),
                        "maxFileBytes", ImportLimits.MAX_FILE_BYTES,
                        "maxBatchBytes", ImportLimits.MAX_BATCH_BYTES,
                        "freeBytes", sink.freeBytes()));
                return;
            case WRONG:
                DropHttp.json(out, 401, obj("error", "wrong_code", "left", l.left));
                return;
            case BUSY:
                error(out, 409, "busy");
                return;
            default:
                error(out, 429, "locked");
                stop(STOP_TOO_MANY_CODES);
        }
    }

    /**
     * Whether name has no extension, or one MediaKinds reads as media. An
     * extension is 1 to 16 ASCII letters or digits, one of them a letter,
     * after the last dot: « Track 1.5 remix » has none.
     */
    static boolean mediaOrBare(String name) {
        int dot = name.lastIndexOf('.');
        if (dot <= 0) return true;
        String ext = name.substring(dot + 1);
        if (!ext.matches("[A-Za-z0-9]{1,16}") || !ext.matches(".*[A-Za-z].*")) return true;
        return MediaKinds.kindOf(name, null) != null;
    }

    private void upload(Socket s, DropHttp.Request r, InputStream in, OutputStream out) throws IOException {
        if (r.contentLength < 0) {
            early(s, r, in, out, 411, "length_required");
            return;
        }
        String encoded = r.path.substring(FILES.length());
        String decoded = DropHttp.decodePathName(encoded);
        String name = ImportNames.clean(decoded);
        if (name == null) {
            refusedEarly(s, r, in, out, decoded != null ? decoded : encoded, 400, REFUSED_NAME_INVALID);
            return;
        }
        if (!mediaOrBare(name)) {
            refusedEarly(s, r, in, out, name, 415, AlbumWriter.SKIP_NOT_MEDIA);
            return;
        }
        Long free = sink.freeBytes();
        String bound = ImportLimits.refuse(r.contentLength, received.get(), free);
        if (bound != null) {
            refusedEarly(s, r, in, out, name, 413, bound);
            return;
        }
        if (!uploading.compareAndSet(false, true)) {
            early(s, r, in, out, 409, "busy");
            return;
        }
        try {
            if (saved.get() >= ImportLimits.MAX_FILES) {
                refusedEarly(s, r, in, out, name, 413, ImportLimits.BATCH_FULL);
                return;
            }
            AtomicBoolean cancel = new AtomicBoolean();
            uploadCancel = cancel;
            if (stopped.get()) return;
            receive(s, name, r.contentLength, free, in, out, cancel);
        } finally {
            uploadCancel = null;
            uploading.set(false);
        }
    }

    private void receive(Socket s, String name, long size, Long free, InputStream in, OutputStream out,
                         AtomicBoolean cancel) throws IOException {
        Body body = new Body(in, size);
        long[] lastEvent = {clock.getAsLong()};
        long startAt = closesAt();
        emit(() -> events.receiving(name, 0L, size, startAt));
        ImportCopy.Progress progress = bytes -> {
            long now = clock.getAsLong();
            if (now - lastEvent[0] < ImportLimits.PROGRESS_EVERY_MS) return;
            lastEvent[0] = now;
            long closesAt = closesAt();
            emit(() -> events.receiving(name, bytes, size, closesAt));
        };
        AlbumWriter.Saved kept;
        try {
            kept = sink.save(name, body, size, new ImportCopy.Bound(received.get(), free), cancel, progress);
        } catch (AlbumWriter.ImportException e) {
            if (stopped.get() || cancel.get()) return;
            long closesAt = closesAt();
            if (body.cut) {
                emit(() -> events.refused(name, REFUSED_CUT, closesAt));
                return;
            }
            emit(() -> events.refused(name, e.code, closesAt));
            error(out, statusOf(e.code), e.code);
            drain(s, body, body.left);
            return;
        }
        received.addAndGet(kept.size);
        saved.incrementAndGet();
        touch();
        long closesAt = closesAt();
        emit(() -> events.saved(name, kept.name, kept.size, closesAt));
        DropHttp.json(out, 201, obj("name", kept.name, "size", kept.size));
    }

    private static int statusOf(String code) {
        switch (code) {
            case AlbumWriter.SKIP_NOT_MEDIA:
            case AlbumWriter.SKIP_TYPE_MISMATCH:
                return 415;
            case ImportLimits.TOO_LARGE:
            case ImportLimits.BATCH_FULL:
            case ImportLimits.NO_SPACE:
                return 413;
            case AlbumWriter.SKIP_NAME_TAKEN:
                return 409;
            default:
                return 500;
        }
    }

    /**
     * Exactly length bytes of the request body. Each read resets the idle
     * time. The stream ending first, or a read failing, marks the body cut
     * and throws.
     */
    private final class Body extends InputStream {
        private final InputStream in;
        long left;
        volatile boolean cut;

        Body(InputStream in, long length) {
            this.in = in;
            this.left = length;
        }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n < 0 ? -1 : one[0] & 0xFF;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (left <= 0) return -1;
            if (len == 0) return 0;
            int n;
            try {
                n = in.read(b, off, (int) Math.min(len, left));
            } catch (IOException e) {
                cut = true;
                throw e;
            }
            if (n < 0) {
                cut = true;
                throw new EOFException(REFUSED_CUT);
            }
            left -= n;
            touch();
            return n;
        }
    }

    // ---- answers ---------------------------------------------------------

    private static void error(OutputStream out, int status, String code) throws IOException {
        DropHttp.json(out, status, obj("error", code));
    }

    /** An answer before the body, then the body drained. */
    private void early(Socket s, DropHttp.Request r, InputStream in, OutputStream out, int status, String code)
            throws IOException {
        error(out, status, code);
        drain(s, in, Math.max(0L, r.contentLength));
    }

    private void refusedEarly(Socket s, DropHttp.Request r, InputStream in, OutputStream out, String name,
                              int status, String code) throws IOException {
        long closesAt = closesAt();
        emit(() -> events.refused(name, code, closesAt));
        early(s, r, in, out, status, code);
    }

    /**
     * Reads and drops up to announced bytes, or up to the end of the stream
     * when announced is negative (a head refused before its framing is
     * known), within DRAIN_MAX_BYTES, so the close that follows sends no
     * reset over the answer. The socket is closed DRAIN_MAX_MS after the
     * drain starts if it still runs then. Never throws.
     */
    private void drain(Socket s, InputStream in, long announced) {
        if (announced == 0) return;
        long max = announced < 0 ? DRAIN_MAX_BYTES : Math.min(announced, DRAIN_MAX_BYTES);
        ScheduledFuture<?> close;
        try {
            close = closeAt(s, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(DRAIN_MAX_MS));
        } catch (RejectedExecutionException stopping) {
            return;
        }
        byte[] buffer = new byte[8_192];
        long got = 0;
        try {
            while (got < max) {
                int n = in.read(buffer, 0, (int) Math.min(buffer.length, max - got));
                if (n < 0) break;
                got += n;
            }
        } catch (IOException ignored) {
            // A timeout or a closed connection ends the drain.
        } finally {
            close.cancel(false);
        }
    }

    /**
     * Fills body from in before deadline (System.nanoTime()): the socket is
     * closed at the deadline if the body is not complete, so a client
     * sending it one byte, or one TLS record byte, at a time frees its
     * handler then. Throws on the close or an early end, and when the close
     * ran just as the last byte came, so a code is never checked for a
     * connection that cannot get the answer.
     */
    private void readBefore(Socket s, InputStream in, byte[] body, long deadline) throws IOException {
        ScheduledFuture<?> close = closeAt(s, deadline);
        boolean complete = false;
        try {
            int got = 0;
            while (got < body.length) {
                int n = in.read(body, got, body.length - got);
                if (n < 0) throw new EOFException("body cut short");
                got += n;
            }
            complete = true;
        } finally {
            if (!close.cancel(false) && complete) throw new SocketTimeoutException("body past the head deadline");
        }
    }

    /**
     * Closes s at deadline (System.nanoTime()) unless the future is
     * cancelled first; cancel(false) returns false once the close has run.
     * Throws RejectedExecutionException once the page is stopped.
     */
    private ScheduledFuture<?> closeAt(Socket s, long deadline) {
        return timers.schedule(() -> closeQuietly(s), Math.max(0L, deadline - System.nanoTime()),
                TimeUnit.NANOSECONDS);
    }

    /** A JSON object of name/value pairs; a null value is JSON null. */
    private static JSONObject obj(Object... pairs) {
        JSONObject o = new JSONObject();
        try {
            for (int i = 0; i + 1 < pairs.length; i += 2) {
                o.put((String) pairs[i], pairs[i + 1] == null ? JSONObject.NULL : pairs[i + 1]);
            }
        } catch (JSONException e) {
            throw new IllegalArgumentException(e);
        }
        return o;
    }

    private static void closeQuietly(Closeable c) {
        try {
            c.close();
        } catch (IOException ignored) {
            // Closed either way.
        }
    }
}
