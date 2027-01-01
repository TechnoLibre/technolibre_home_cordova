package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Assume;
import org.junit.Before;
import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * The drop page's server over plain loopback sockets (the TLS layer is
 * DropTlsTest's), and over TLS where the TLS record framing changes how
 * long a read can last: the code opens one session, every request names the
 * phone's address, uploads stream to the sink through the import checks
 * and are refused before their body when they can be, and the page closes
 * on idle, on the page's request, on five wrong codes and on stop.
 */
public class DropServerTest {

    private static final long T0 = 1_767_268_800_000L;
    private static final long DEADLINE_MS = 300;

    private final AtomicLong now = new AtomicLong(T0);
    private final MemorySink sink = new MemorySink();
    private final RecordingEvents events = new RecordingEvents();
    private InetAddress loopback;
    private ServerSocket listening;
    private DropAuth auth;
    private DropServer server;
    private String host;
    private int port;

    @Before
    public void setUp() throws IOException {
        loopback = InetAddress.getByName("127.0.0.1");
        listening = new ServerSocket(0, 50, loopback);
        port = listening.getLocalPort();
        host = "127.0.0.1:" + port;
        auth = new DropAuth(new SecureRandom(), ms -> { });
        server = new DropServer(listening, host, "https://" + host + "/", "AB:CD", auth, sink, events,
                now::get, "fr", DEADLINE_MS);
        server.start();
    }

    @After
    public void tearDown() {
        server.stop("closed_by_phone");
    }

    // ---- fakes -----------------------------------------------------------

    /**
     * An album in memory that applies the import checks AlbumWriter applies:
     * the type by the head, the name typed then made unique, the bounds of
     * ImportCopy. It counts open parts and remembers the largest write.
     */
    private static final class MemorySink implements DropSink {
        final Set<String> taken = Collections.synchronizedSet(new HashSet<>());
        final List<String> saved = Collections.synchronizedList(new ArrayList<>());
        final AtomicInteger parts = new AtomicInteger();
        final AtomicInteger calls = new AtomicInteger();
        final AtomicLong bytes = new AtomicLong();
        final AtomicInteger maxChunk = new AtomicInteger();
        volatile Long free;

        @Override
        public String album() {
            return "Album A";
        }

        @Override
        public Long freeBytes() {
            return free;
        }

        @Override
        public AlbumWriter.Saved save(String name, InputStream in, long size, ImportCopy.Bound b,
                                      AtomicBoolean cancelled, ImportCopy.Progress p)
                throws AlbumWriter.ImportException {
            calls.incrementAndGet();
            byte[] head = new byte[MediaSniff.HEAD_BYTES];
            int len;
            try {
                len = ImportCopy.readHead(in, head);
            } catch (IOException e) {
                throw new AlbumWriter.ImportException(MediaImportPlugin.SKIP_UNREADABLE, e);
            }
            MediaSniff.Type type = MediaSniff.of(head, len);
            if (type == null) throw new AlbumWriter.ImportException(AlbumWriter.SKIP_NOT_MEDIA, null);
            String typed = ImportNames.typed(name, type);
            if (typed == null) throw new AlbumWriter.ImportException(AlbumWriter.SKIP_TYPE_MISMATCH, null);
            String finalName;
            synchronized (taken) {
                finalName = ImportNames.unique(typed, taken);
            }
            if (finalName == null) throw new AlbumWriter.ImportException(AlbumWriter.SKIP_NAME_TAKEN, null);
            parts.incrementAndGet();
            try {
                OutputStream out = new OutputStream() {
                    @Override
                    public void write(int x) {
                        write(new byte[] {(byte) x}, 0, 1);
                    }

                    @Override
                    public void write(byte[] buf, int off, int n) {
                        maxChunk.accumulateAndGet(n, Math::max);
                        bytes.addAndGet(n);
                    }
                };
                out.write(head, 0, len);
                long total = ImportCopy.copy(in, out, len, b, cancelled, p);
                taken.add(ImportNames.fold(finalName));
                saved.add(finalName);
                return new AlbumWriter.Saved(finalName, total);
            } catch (ImportCopy.Stopped s) {
                throw new AlbumWriter.ImportException(s.code, s);
            } catch (IOException e) {
                throw new AlbumWriter.ImportException(MediaImportPlugin.SKIP_UNREADABLE, e);
            } finally {
                parts.decrementAndGet();
            }
        }
    }

    /** Each event as one line: « kind:name:detail ». */
    private static final class RecordingEvents implements DropEvents {
        final List<String> log = Collections.synchronizedList(new ArrayList<>());
        final AtomicLong lastClosesAt = new AtomicLong();

        @Override
        public void waiting(long closesAt) {
            lastClosesAt.set(closesAt);
            log.add("waiting");
        }

        @Override
        public void connected(long closesAt) {
            lastClosesAt.set(closesAt);
            log.add("connected");
        }

        @Override
        public void receiving(String name, long bytes, long size, long closesAt) {
            lastClosesAt.set(closesAt);
            log.add("receiving:" + name);
        }

        @Override
        public void saved(String name, String savedAs, long size, long closesAt) {
            lastClosesAt.set(closesAt);
            log.add("saved:" + name + ":" + savedAs + ":" + size);
        }

        @Override
        public void refused(String name, String reason, long closesAt) {
            log.add("refused:" + name + ":" + reason);
        }

        @Override
        public void stopped(String reason) {
            log.add("stopped:" + reason);
        }

        List<String> snapshot() {
            synchronized (log) {
                return new ArrayList<>(log);
            }
        }

        boolean await(String line, long ms) throws InterruptedException {
            long end = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(ms);
            while (System.nanoTime() < end) {
                if (snapshot().contains(line)) return true;
                Thread.sleep(10);
            }
            return snapshot().contains(line);
        }
    }

    // ---- client ----------------------------------------------------------

    private static final class Answer {
        int status;
        final Map<String, String> headers = new LinkedHashMap<>();
        byte[] body;

        JSONObject json() throws Exception {
            return new JSONObject(new String(body, StandardCharsets.UTF_8));
        }

        String text() {
            return new String(body, StandardCharsets.UTF_8);
        }
    }

    private Socket open(String local) throws IOException {
        Socket s = new Socket();
        if (local != null) s.bind(new InetSocketAddress(InetAddress.getByName(local), 0));
        s.connect(new InetSocketAddress(loopback, port), 2_000);
        s.setSoTimeout(5_000);
        return s;
    }

    /** One request: its head is written at once, its body by the caller or by send(). */
    private final class Req {
        final String method;
        final String path;
        final Map<String, String> headers = new LinkedHashMap<>();
        byte[] body;
        String local;

        Req(String method, String path) {
            this.method = method;
            this.path = path;
            headers.put("Host", host);
        }

        Req header(String name, String value) {
            if (value == null) {
                headers.remove(name);
            } else {
                headers.put(name, value);
            }
            return this;
        }

        Req bearer(String token) {
            return header("Authorization", "Bearer " + token);
        }

        Req body(byte[] b) {
            body = b;
            return header("Content-Length", Integer.toString(b.length));
        }

        Req json(String text) {
            header("Content-Type", "application/json");
            return body(text.getBytes(StandardCharsets.UTF_8));
        }

        Req from(String address) {
            local = address;
            return this;
        }

        /** Connects and writes the request head only. */
        Socket start() throws IOException {
            Socket s = open(local);
            StringBuilder b = new StringBuilder(method).append(' ').append(path).append(" HTTP/1.1\r\n");
            for (Map.Entry<String, String> h : headers.entrySet()) {
                b.append(h.getKey()).append(": ").append(h.getValue()).append("\r\n");
            }
            b.append("\r\n");
            s.getOutputStream().write(b.toString().getBytes(StandardCharsets.UTF_8));
            s.getOutputStream().flush();
            return s;
        }

        Answer send() throws IOException {
            try (Socket s = start()) {
                if (body != null) s.getOutputStream().write(body);
                s.getOutputStream().flush();
                return read(s.getInputStream());
            }
        }
    }

    private Req req(String method, String path) {
        return new Req(method, path);
    }

    private static String line(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) >= 0 && c != '\n') if (c != '\r') b.write(c);
        if (c < 0 && b.size() == 0) throw new IOException("closed");
        return new String(b.toByteArray(), StandardCharsets.ISO_8859_1);
    }

    /** Reads one answer by its Content-Length, never waiting for the close. */
    private static Answer read(InputStream in) throws IOException {
        Answer a = new Answer();
        String status = line(in);
        assertTrue(status, status.startsWith("HTTP/1.1 "));
        a.status = Integer.parseInt(status.substring(9, 12));
        String h;
        while (!(h = line(in)).isEmpty()) {
            int colon = h.indexOf(':');
            a.headers.put(h.substring(0, colon).toLowerCase(Locale.ROOT), h.substring(colon + 1).trim());
        }
        int length = Integer.parseInt(a.headers.get("content-length"));
        a.body = new byte[length];
        int got = 0;
        while (got < length) {
            int n = in.read(a.body, got, length - got);
            if (n < 0) throw new IOException("short body");
            got += n;
        }
        return a;
    }

    /** True when the server closed s without answering a byte. */
    private static boolean closedWithoutAnswer(Socket s) {
        try {
            return s.getInputStream().read() < 0;
        } catch (IOException reset) {
            return true;
        }
    }

    private String login() throws Exception {
        Answer a = req("POST", "/api/login").json("{\"code\":\"" + auth.code + "\"}").send();
        assertEquals(a.text(), 200, a.status);
        return a.json().getString("token");
    }

    private static String enc(String name) throws IOException {
        return URLEncoder.encode(name, "UTF-8").replace("+", "%20");
    }

    private Req put(String token, String name) throws IOException {
        return req("PUT", "/api/files/" + enc(name)).bearer(token);
    }

    private static byte[] mp3(int size) {
        byte[] b = new byte[size];
        b[0] = 'I';
        b[1] = 'D';
        b[2] = '3';
        b[3] = 3;
        return b;
    }

    private static byte[] wav(int size) {
        byte[] b = new byte[size];
        System.arraycopy("RIFF".getBytes(StandardCharsets.US_ASCII), 0, b, 0, 4);
        System.arraycopy("WAVE".getBytes(StandardCharsets.US_ASCII), 0, b, 8, 4);
        return b;
    }

    private static void assertError(Answer a, int status, String code) throws Exception {
        assertEquals(a.text(), status, a.status);
        assertEquals(code, a.json().getString("error"));
    }

    private static void awaitZero(AtomicInteger n) throws InterruptedException {
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(3);
        while (n.get() != 0 && System.nanoTime() < end) Thread.sleep(10);
        assertEquals(0, n.get());
    }

    private static void awaitAtLeast(AtomicLong n, long min) throws InterruptedException {
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(3);
        while (n.get() < min && System.nanoTime() < end) Thread.sleep(5);
        assertTrue(n.get() + " < " + min, n.get() >= min);
    }

    private static void assumeLoopbackAliases() {
        boolean linux = System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("linux");
        Assume.assumeTrue("all of 127.0.0.0/8 reaches loopback on Linux only", linux);
    }

    // ---- tests -----------------------------------------------------------

    @Test
    public void the_page_and_its_assets_are_served() throws Exception {
        assertEquals("https://" + host + "/", server.url());
        assertEquals("AB:CD", server.fingerprint());
        assertEquals(auth.code, server.code());
        assertEquals("waiting", events.snapshot().get(0));

        Answer page = req("GET", "/").send();
        assertEquals(200, page.status);
        assertEquals("text/html; charset=utf-8", page.headers.get("content-type"));
        assertEquals(DropPage.html("fr"), page.text());
        assertTrue(page.text().contains("<html lang=\"fr\">"));
        assertTrue(page.text().contains("<script src=\"/drop.js\"></script>"));
        assertFalse(page.text().replace("<script src=\"/drop.js\"></script>", "").contains("<script"));
        assertFalse(page.text().contains("style="));
        assertFalse(page.text().contains("<style"));

        Answer js = req("GET", "/drop.js").send();
        assertEquals(200, js.status);
        assertEquals("text/javascript; charset=utf-8", js.headers.get("content-type"));
        assertEquals(DropPage.JS, js.text());

        Answer css = req("GET", "/drop.css").send();
        assertEquals(200, css.status);
        assertEquals("text/css; charset=utf-8", css.headers.get("content-type"));
        assertEquals(DropPage.CSS, css.text());

        assertError(req("GET", "/nothing").send(), 404, "not_found");
        assertError(req("POST", "/").body(new byte[0]).send(), 405, "method_not_allowed");
        assertError(req("GET", "/api/login").send(), 405, "method_not_allowed");
    }

    @Test
    public void no_token_no_upload() throws Exception {
        assertError(req("PUT", "/api/files/a.mp3").body(mp3(1_000)).send(), 401, "unauthorized");
        assertError(put("wrong", "a.mp3").body(mp3(1_000)).send(), 401, "unauthorized");
        assertError(req("GET", "/api/state").send(), 401, "unauthorized");
        assertError(req("POST", "/api/close").body(new byte[0]).send(), 401, "unauthorized");
        login();
        assertError(put("wrong", "a.mp3").body(mp3(1_000)).send(), 401, "unauthorized");
        assertEquals(0, sink.calls.get());
        assertFalse(events.snapshot().contains("stopped:closed_by_page"));
    }

    @Test
    public void login_then_upload_streams_to_the_sink() throws Exception {
        String token = login();
        assertTrue(events.snapshot().contains("connected"));
        JSONObject state = req("GET", "/api/state").bearer(token).send().json();
        assertEquals("Album A", state.getString("album"));
        assertTrue(state.isNull("freeBytes"));
        assertEquals(0, state.getLong("receivedBytes"));
        assertEquals(0, state.getInt("files"));
        assertEquals(DropServer.IDLE_MS, state.getLong("closesInMs"));

        int size = 1_048_576 + 12;
        Answer a = put(token, "01 Intro.wav").body(wav(size)).send();
        assertEquals(a.text(), 201, a.status);
        assertEquals("01 Intro.wav", a.json().getString("name"));
        assertEquals(size, a.json().getLong("size"));
        assertEquals(size, sink.bytes.get());
        assertTrue("chunks of at most BUFFER_BYTES", sink.maxChunk.get() <= ImportLimits.BUFFER_BYTES);

        List<String> log = events.snapshot();
        int connected = log.indexOf("connected");
        int receiving = log.indexOf("receiving:01 Intro.wav");
        int saved = log.indexOf("saved:01 Intro.wav:01 Intro.wav:" + size);
        assertTrue(log.toString(), connected >= 0 && receiving > connected && saved > receiving);

        state = req("GET", "/api/state").bearer(token).send().json();
        assertEquals(size, state.getLong("receivedBytes"));
        assertEquals(1, state.getInt("files"));
    }

    @Test
    public void the_login_answers_the_album_and_the_limits() throws Exception {
        sink.free = 9_000_000_000L;
        Answer a = req("POST", "/api/login").json("{\"code\":\"" + auth.code + "\"}").send();
        assertEquals(200, a.status);
        JSONObject j = a.json();
        assertEquals(43, j.getString("token").length());
        assertEquals("Album A", j.getString("album"));
        assertEquals(ImportLimits.MAX_FILE_BYTES, j.getLong("maxFileBytes"));
        assertEquals(ImportLimits.MAX_BATCH_BYTES, j.getLong("maxBatchBytes"));
        assertEquals(9_000_000_000L, j.getLong("freeBytes"));
    }

    /** Stops the setUp server and starts one on a new socket that writes into s. */
    private void restartWith(DropSink s) throws IOException {
        server.stop("closed_by_phone");
        listening = new ServerSocket(0, 50, loopback);
        port = listening.getLocalPort();
        host = "127.0.0.1:" + port;
        server = new DropServer(listening, host, "https://" + host + "/", "AB:CD", auth, s, events,
                now::get, "fr", DEADLINE_MS);
        server.start();
    }

    @Test
    public void the_login_answers_the_kind_and_the_extensions() throws Exception {
        JSONObject j = req("POST", "/api/login").json("{\"code\":\"" + auth.code + "\"}").send().json();
        assertEquals(DropSink.KIND_MEDIA, j.getString("kind"));
        assertEquals(MediaKinds.mediaExtensions().length, j.getJSONArray("extensions").length());
        assertEquals("3gp", j.getJSONArray("extensions").getString(0));
    }

    @Test
    public void the_photo_album_takes_photos_and_refuses_audio() throws Exception {
        MemoryPhotoStore photos = new MemoryPhotoStore();
        restartWith(new PhotoSink(new PhotoWriter(photos), "Pictures/ERPLibre"));
        Answer a = req("POST", "/api/login").json("{\"code\":\"" + auth.code + "\"}").send();
        JSONObject j = a.json();
        assertEquals("Pictures/ERPLibre", j.getString("album"));
        assertEquals(DropSink.KIND_PHOTOS, j.getString("kind"));
        assertEquals("gif", j.getJSONArray("extensions").getString(0));
        String token = j.getString("token");

        byte[] jpeg = new byte[70_000];
        jpeg[0] = (byte) 0xFF;
        jpeg[1] = (byte) 0xD8;
        jpeg[2] = (byte) 0xFF;
        Answer saved = put(token, "IMG_0001.jpg").body(jpeg).send();
        assertEquals(saved.text(), 201, saved.status);
        assertEquals("IMG_0001.jpg", saved.json().getString("name"));
        assertFalse(photos.published.get("IMG_0001.jpg").pending);

        assertError(put(token, "01 Intro.mp3").body(mp3(4_000)).send(), 415, PhotoWriter.SKIP_NOT_IMAGE);
        assertError(put(token, "song").body(mp3(4_000)).send(), 415, PhotoWriter.SKIP_NOT_IMAGE);
        assertError(put(token, "photo.png").body(jpeg).send(), 415, AlbumWriter.SKIP_TYPE_MISMATCH);
        assertEquals(1, photos.published.size());
        assertEquals(0, photos.leftovers());
        List<String> log = events.snapshot();
        assertTrue(log.toString(), log.contains("refused:01 Intro.mp3:not_image"));
        assertTrue(log.toString(), log.contains("refused:song:not_image"));
    }

    @Test
    public void a_music_album_refuses_a_photo() throws Exception {
        String token = login();
        assertError(put(token, "IMG_0001.jpg").body(mp3(4_000)).send(), 415, AlbumWriter.SKIP_NOT_MEDIA);
        assertEquals(0, sink.calls.get());
    }

    @Test
    public void same_name_twice_keeps_both() throws Exception {
        String token = login();
        Answer first = put(token, "01 Intro.mp3").body(mp3(4_000)).send();
        Answer second = put(token, "01 Intro.mp3").body(mp3(4_000)).send();
        assertEquals(201, first.status);
        assertEquals(201, second.status);
        assertEquals("01 Intro.mp3", first.json().getString("name"));
        assertEquals("01 Intro (2).mp3", second.json().getString("name"));
        assertEquals(2, sink.saved.size());
    }

    @Test
    public void a_non_media_body_is_refused_and_leaves_nothing() throws Exception {
        String token = login();
        byte[] svg = "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>"
                .getBytes(StandardCharsets.UTF_8);
        assertError(put(token, "x.mp3").body(svg).send(), 415, "not_media");
        byte[] html = "<!DOCTYPE html><html><body>x</body></html>".getBytes(StandardCharsets.UTF_8);
        assertError(put(token, "page").body(html).send(), 415, "not_media");
        assertError(put(token, "song.mp4").body(wav(2_000)).send(), 415, "type_mismatch");
        assertTrue(sink.saved.isEmpty());
        assertEquals(0, sink.parts.get());
        List<String> log = events.snapshot();
        assertTrue(log.toString(), log.contains("refused:x.mp3:not_media"));
        assertTrue(log.toString(), log.contains("refused:song.mp4:type_mismatch"));
    }

    @Test
    public void a_non_media_extension_is_refused_before_the_body() throws Exception {
        String token = login();
        for (String name : new String[] {"x.html", "x.svg", "list.m3u", "notes.txt"}) {
            try (Socket s = put(token, name).header("Content-Length", "2048").start()) {
                // The answer comes before any body byte is sent.
                assertError(read(s.getInputStream()), 415, "not_media");
            }
        }
        assertError(req("PUT", "/api/files/%E9.mp3").bearer(token).body(mp3(100)).send(), 400, "name_invalid");
        assertError(req("PUT", "/api/files/%2E%2E").bearer(token).body(mp3(100)).send(), 400, "name_invalid");
        assertEquals(0, sink.calls.get());
        assertTrue(events.snapshot().contains("refused:x.html:not_media"));
    }

    @Test
    public void limits_are_checked_before_the_body() throws Exception {
        String token = login();
        try (Socket s = put(token, "big.mkv")
                .header("Content-Length", Long.toString(ImportLimits.MAX_FILE_BYTES + 1)).start()) {
            assertError(read(s.getInputStream()), 413, "too_large");
        }
        sink.free = ImportLimits.RESERVE_BYTES + 1_000;
        try (Socket s = put(token, "a.mp3").header("Content-Length", "2000").start()) {
            assertError(read(s.getInputStream()), 413, "no_space");
        }
        sink.free = null;
        try (Socket s = put(token, "a.mp3").start()) {
            assertError(read(s.getInputStream()), 411, "length_required");
        }
        assertEquals(0, sink.calls.get());
        assertTrue(events.snapshot().contains("refused:big.mkv:too_large"));
        assertTrue(events.snapshot().contains("refused:a.mp3:no_space"));
    }

    @Test
    public void a_cut_upload_deletes_its_part() throws Exception {
        String token = login();
        Socket s = put(token, "x.wav").header("Content-Length", "1048576").start();
        s.getOutputStream().write(wav(512 * 1024));
        s.getOutputStream().flush();
        awaitAtLeast(sink.bytes, 512 * 1024);
        assertEquals(1, sink.parts.get());
        s.close();
        assertTrue(events.snapshot().toString(), events.await("refused:x.wav:cut", 3_000));
        awaitZero(sink.parts);
        assertTrue(sink.saved.isEmpty());
        JSONObject state = req("GET", "/api/state").bearer(token).send().json();
        assertEquals(0, state.getInt("files"));
    }

    @Test
    public void one_upload_at_a_time() throws Exception {
        String token = login();
        int size = 256 * 1024;
        byte[] body = wav(size);
        try (Socket first = put(token, "a.wav").header("Content-Length", Integer.toString(size)).start()) {
            first.getOutputStream().write(body, 0, size / 2);
            first.getOutputStream().flush();
            awaitAtLeast(sink.bytes, size / 2);
            assertError(put(token, "b.wav").body(wav(1_000)).send(), 409, "busy");
            first.getOutputStream().write(body, size / 2, size - size / 2);
            first.getOutputStream().flush();
            Answer done = read(first.getInputStream());
            assertEquals(201, done.status);
        }
        assertEquals(Collections.singletonList("a.wav"), sink.saved);
    }

    @Test
    public void a_second_login_is_busy() throws Exception {
        login();
        assertError(req("POST", "/api/login").json("{\"code\":\"" + auth.code + "\"}").send(), 409, "busy");
        assertError(req("POST", "/api/login").json("{\"code\":\"000000x\"}").send(), 409, "busy");
    }

    @Test
    public void five_wrong_codes_close_the_page() throws Exception {
        String wrong = auth.code.equals("000000") ? "000001" : "000000";
        for (int left = 4; left >= 1; left--) {
            Answer a = req("POST", "/api/login").json("{\"code\":\"" + wrong + "\"}").send();
            assertError(a, 401, "wrong_code");
            assertEquals(left, a.json().getInt("left"));
        }
        assertError(req("POST", "/api/login").json("{\"code\":\"" + wrong + "\"}").send(), 429, "locked");
        assertTrue(events.await("stopped:too_many_codes", 3_000));
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress(loopback, port), 2_000);
            fail("the page no longer listens");
        } catch (ConnectException expected) {
            // Nothing listens on the port any more.
        }
    }

    @Test
    public void a_foreign_host_is_misdirected() throws Exception {
        assertError(req("GET", "/").header("Host", "attacker.example").send(), 421, "misdirected");
        assertError(req("GET", "/").header("Host", null).send(), 421, "misdirected");
        assertError(req("GET", "/").header("Host", "127.0.0.1").send(), 421, "misdirected");
        Answer login = req("POST", "/api/login").header("Host", "attacker.example:" + port)
                .json("{\"code\":\"" + auth.code + "\"}").send();
        assertError(login, 421, "misdirected");
        login();
    }

    @Test
    public void a_cross_site_login_is_refused() throws Exception {
        String body = "{\"code\":\"" + auth.code + "\"}";
        assertError(req("POST", "/api/login").header("Origin", "https://attacker.example").json(body).send(),
                403, "forbidden_origin");
        assertError(req("POST", "/api/login").header("Origin", "null").json(body).send(),
                403, "forbidden_origin");
        assertError(req("POST", "/api/login").header("Origin", "http://" + host).json(body).send(),
                403, "forbidden_origin");
        assertError(req("POST", "/api/login").header("Sec-Fetch-Site", "cross-site").json(body).send(),
                403, "forbidden_origin");
        assertError(req("POST", "/api/login").header("Content-Type", "text/plain")
                .body(body.getBytes(StandardCharsets.UTF_8)).send(), 415, "unsupported_media_type");
        assertError(req("POST", "/api/login").body(body.getBytes(StandardCharsets.UTF_8)).send(),
                415, "unsupported_media_type");
        // None of them counted an attempt: the right code still logs in, from the page's own origin.
        Answer ok = req("POST", "/api/login").header("Origin", "https://" + host)
                .header("Sec-Fetch-Site", "same-origin")
                .header("Content-Type", "application/json; charset=utf-8")
                .body(body.getBytes(StandardCharsets.UTF_8)).send();
        assertEquals(ok.text(), 200, ok.status);
    }

    @Test
    public void a_foreign_origin_put_is_refused() throws Exception {
        String token = login();
        assertError(put(token, "a.mp3").header("Origin", "https://attacker.example").body(mp3(4_000)).send(),
                403, "forbidden_origin");
        assertError(put(token, "a.mp3").header("Sec-Fetch-Site", "same-site").body(mp3(4_000)).send(),
                403, "forbidden_origin");
        assertEquals(0, sink.calls.get());
        assertEquals(0, sink.bytes.get());
        Answer ok = put(token, "a.mp3").header("Origin", "https://" + host).body(mp3(4_000)).send();
        assertEquals(201, ok.status);
    }

    @Test
    public void an_early_refusal_is_read_by_a_client_still_sending() throws Exception {
        String token = login();
        String[][] cases = {
            {"big.mp3", Long.toString(ImportLimits.MAX_FILE_BYTES + 1), "413", "too_large"},
            {"x.html", Integer.toString(4 * 1024 * 1024), "415", "not_media"},
        };
        for (String[] c : cases) {
            Socket s = put(token, c[0]).header("Content-Length", c[1]).start();
            AtomicReference<IOException> writeFailed = new AtomicReference<>();
            Thread writer = new Thread(() -> {
                try {
                    OutputStream out = s.getOutputStream();
                    byte[] chunk = new byte[64 * 1024];
                    for (int i = 0; i < 32; i++) out.write(chunk);
                    out.flush();
                    s.shutdownOutput();
                } catch (IOException e) {
                    writeFailed.set(e);
                }
            });
            writer.start();
            Answer a = read(s.getInputStream());
            assertError(a, Integer.parseInt(c[2]), c[3]);
            writer.join(5_000);
            assertNull("the body was read, never reset: " + writeFailed.get(), writeFailed.get());
            assertTrue(s.getInputStream().read() < 0);
            s.close();
        }
        assertEquals(0, sink.calls.get());
    }

    @Test
    public void mute_connections_do_not_block_the_page() throws Exception {
        assumeLoopbackAliases();
        List<Socket> mute = new ArrayList<>();
        long opened = System.nanoTime();
        for (int i = 0; i < DropServer.MAX_PER_CLIENT; i++) mute.add(open("127.0.0.2"));

        long t = System.nanoTime();
        Answer page = req("GET", "/").from("127.0.0.1").send();
        assertEquals(200, page.status);
        assertTrue("answered before the mute ones' deadline",
                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t) < DEADLINE_MS);

        long fifthAt = System.nanoTime();
        try (Socket fifth = open("127.0.0.2")) {
            assertTrue(closedWithoutAnswer(fifth));
            assertTrue("a connection past MAX_PER_CLIENT is closed at once",
                    TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - fifthAt) < DEADLINE_MS);
        }
        for (Socket s : mute) {
            assertTrue(closedWithoutAnswer(s));
            long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - opened);
            assertTrue("closed at the head deadline, not before: " + ms, ms >= DEADLINE_MS - 50);
            assertTrue("closed at the head deadline: " + ms, ms < 3_000);
            s.close();
        }
        assertEquals(16, DropServer.MAX_CONNECTIONS);
        assertEquals(4, DropServer.MAX_PER_CLIENT);
        assertEquals(8, DropServer.HANDLER_THREADS);
        assertEquals(10_000L, DropServer.HEAD_DEADLINE_MS);
        assertEquals(30_000, DropServer.SO_TIMEOUT_MS);
    }

    @Test
    public void a_trickled_login_body_is_cut_at_the_deadline() throws Exception {
        assumeLoopbackAliases();
        List<Socket> slow = new ArrayList<>();
        long opened = System.nanoTime();
        for (String from : new String[] {"127.0.0.2", "127.0.0.3"}) {
            for (int i = 0; i < DropServer.MAX_PER_CLIENT; i++) {
                slow.add(req("POST", "/api/login").from(from)
                        .header("Content-Type", "application/json")
                        .header("Content-Length", "100").start());
            }
        }
        assertEquals(DropServer.HANDLER_THREADS, slow.size());
        AtomicBoolean trickling = new AtomicBoolean(true);
        Thread trickle = new Thread(() -> {
            for (int i = 0; i < 100 && trickling.get(); i++) {
                for (Socket s : slow) {
                    try {
                        s.getOutputStream().write('{');
                        s.getOutputStream().flush();
                    } catch (IOException closed) {
                        // The server has cut this one.
                    }
                }
                try {
                    Thread.sleep(100);
                } catch (InterruptedException e) {
                    return;
                }
            }
        });
        trickle.setDaemon(true);
        trickle.start();
        try {
            for (Socket s : slow) {
                s.setSoTimeout(3_000);
                try {
                    assertTrue(s.getInputStream().read() < 0);
                } catch (SocketTimeoutException stillOpen) {
                    fail("a login body sent one byte at a time outlives the head deadline");
                } catch (IOException reset) {
                    // Closed with trickled bytes still unread.
                }
                long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - opened);
                assertTrue("cut at the head deadline: " + ms, ms < 3_000);
                s.close();
            }
        } finally {
            trickling.set(false);
        }
        Answer page = req("GET", "/").from("127.0.0.1").send();
        assertEquals("every handler is free again", 200, page.status);
    }

    /**
     * A TCP relay between one TLS client and a server bound from a given
     * local address. Client records pass whole until the record numbered
     * trickleFrom among the application data records (type 23, counted from
     * 1); that record and the next ones are sent one raw byte every
     * TRICKLE_MS. closedAt: System.nanoTime() when the server ends the
     * connection.
     */
    private static final class Relay {
        static final long TRICKLE_MS = 100;

        volatile int trickleFrom = Integer.MAX_VALUE;
        final AtomicLong closedAt = new AtomicLong();
        final SSLSocket client;
        final long opened;

        Relay(SSLSocketFactory tls, InetAddress server, int port, String from) throws IOException {
            opened = System.nanoTime();
            Socket upstream = new Socket();
            upstream.bind(new InetSocketAddress(InetAddress.getByName(from), 0));
            upstream.connect(new InetSocketAddress(server, port), 2_000);
            try (ServerSocket front = new ServerSocket(0, 1, server)) {
                client = (SSLSocket) tls.createSocket(server, front.getLocalPort());
                Socket accepted = front.accept();
                pump(() -> up(accepted, upstream));
                pump(() -> down(upstream, accepted));
            }
            client.setSoTimeout(5_000);
        }

        private static void pump(Runnable r) {
            Thread t = new Thread(r);
            t.setDaemon(true);
            t.start();
        }

        private void up(Socket from, Socket to) {
            try {
                DataInputStream in = new DataInputStream(from.getInputStream());
                OutputStream out = to.getOutputStream();
                byte[] head = new byte[5];
                int application = 0;
                while (true) {
                    in.readFully(head);
                    byte[] record = new byte[5 + (((head[3] & 0xFF) << 8) | (head[4] & 0xFF))];
                    System.arraycopy(head, 0, record, 0, 5);
                    in.readFully(record, 5, record.length - 5);
                    if (head[0] == 23) application++;
                    if (head[0] != 23 || application < trickleFrom) {
                        out.write(record);
                        out.flush();
                        continue;
                    }
                    for (byte b : record) {
                        out.write(b);
                        out.flush();
                        Thread.sleep(TRICKLE_MS);
                    }
                }
            } catch (IOException | InterruptedException ended) {
                // Either side closed.
            }
        }

        private void down(Socket from, Socket to) {
            byte[] buffer = new byte[8_192];
            try {
                InputStream in = from.getInputStream();
                int n;
                while ((n = in.read(buffer)) >= 0) {
                    to.getOutputStream().write(buffer, 0, n);
                }
            } catch (IOException ended) {
                // The server closed or reset.
            } finally {
                closedAt.compareAndSet(0L, System.nanoTime());
                try {
                    to.close();
                } catch (IOException ignored) {
                    // Closed either way.
                }
            }
        }

        /** Sends head then body as two records, the body one trickled. */
        void send(String head, byte[] body) throws IOException {
            client.startHandshake();
            // TLS 1.3 wraps the client's Finished in an application data record.
            trickleFrom = "TLSv1.3".equals(client.getSession().getProtocol()) ? 3 : 2;
            client.getOutputStream().write(head.getBytes(StandardCharsets.US_ASCII));
            client.getOutputStream().write(body);
            client.getOutputStream().flush();
        }

        long closedAfterMs(long waitMs) throws InterruptedException {
            long end = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(waitMs);
            while (closedAt.get() == 0L && System.nanoTime() < end) Thread.sleep(10);
            long at = closedAt.get();
            return at == 0L ? Long.MAX_VALUE : TimeUnit.NANOSECONDS.toMillis(at - opened);
        }
    }

    @Test
    public void a_trickled_tls_record_is_cut_at_the_deadline() throws Exception {
        assumeLoopbackAliases();
        long deadlineMs = 2_000;
        Inet4Address ip = (Inet4Address) loopback;
        SelfSignedCert made = SelfSignedCert.make(ip, T0, new SecureRandom());
        SSLServerSocket tls = DropTls.listen(made, ip, 0, 50);
        String tlsHost = "127.0.0.1:" + tls.getLocalPort();
        DropServer over = new DropServer(tls, tlsHost, "https://" + tlsHost + "/", "AB:CD",
                new DropAuth(new SecureRandom(), ms -> { }), sink, events, now::get, "fr", deadlineMs);
        over.start();
        SSLSocketFactory factory = DropTlsTest.trusting(made.cert).getSocketFactory();
        try {
            byte[] body = new byte[100];
            Arrays.fill(body, (byte) ' ');
            List<Relay> logins = new ArrayList<>();
            List<Relay> drains = new ArrayList<>();
            for (int i = 0; i < DropServer.MAX_PER_CLIENT; i++) {
                Relay login = new Relay(factory, loopback, tls.getLocalPort(), "127.0.0.2");
                login.send("POST /api/login HTTP/1.1\r\nHost: " + tlsHost
                        + "\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n", body);
                logins.add(login);
                Relay drain = new Relay(factory, loopback, tls.getLocalPort(), "127.0.0.3");
                drain.send("POST /api/close HTTP/1.1\r\nHost: " + tlsHost
                        + "\r\nContent-Length: 1000000\r\n\r\n", body);
                drains.add(drain);
            }
            assertEquals(DropServer.HANDLER_THREADS, logins.size() + drains.size());
            for (Relay r : logins) {
                long ms = r.closedAfterMs(deadlineMs + 3_000);
                assertTrue("a login body closed at the head deadline, not before: " + ms, ms >= deadlineMs - 50);
                assertTrue("a trickled TLS record outlives the head deadline: " + ms, ms < deadlineMs + 1_500);
            }
            for (Relay r : drains) {
                long ms = r.closedAfterMs(DropServer.DRAIN_MAX_MS + 3_000);
                assertTrue("a drain closed at DRAIN_MAX_MS, not before: " + ms, ms >= DropServer.DRAIN_MAX_MS - 50);
                assertTrue("a trickled TLS record outlives the drain: " + ms,
                        ms < DropServer.DRAIN_MAX_MS + 1_500);
            }
            try (SSLSocket page = (SSLSocket) factory.createSocket(loopback, tls.getLocalPort())) {
                page.setSoTimeout(5_000);
                page.getOutputStream().write(("GET / HTTP/1.1\r\nHost: " + tlsHost + "\r\n\r\n")
                        .getBytes(StandardCharsets.US_ASCII));
                page.getOutputStream().flush();
                assertEquals("every handler is free again", 200, read(page.getInputStream()).status);
            }
            for (Relay r : logins) r.client.close();
            for (Relay r : drains) r.client.close();
        } finally {
            over.stop("closed_by_phone");
        }
    }

    @Test
    public void after_login_other_addresses_are_closed() throws Exception {
        assumeLoopbackAliases();
        String token = login();
        try (Socket other = open("127.0.0.3")) {
            try {
                other.getOutputStream().write(("GET / HTTP/1.1\r\nHost: " + host + "\r\n\r\n")
                        .getBytes(StandardCharsets.US_ASCII));
            } catch (IOException closedAlready) {
                // The server may close before the request is written.
            }
            assertTrue(closedWithoutAnswer(other));
        }
        Answer state = req("GET", "/api/state").from("127.0.0.1").bearer(token).send();
        assertEquals(200, state.status);
    }

    @Test
    public void no_cors_header_ever() throws Exception {
        String token = login();
        List<Answer> answers = new ArrayList<>();
        answers.add(req("GET", "/").header("Origin", "https://attacker.example").send());
        answers.add(req("OPTIONS", "/api/login").header("Origin", "https://attacker.example")
                .header("Access-Control-Request-Method", "POST").send());
        answers.add(req("OPTIONS", "/api/files/a.mp3").header("Origin", "https://" + host)
                .header("Access-Control-Request-Method", "PUT").send());
        answers.add(req("GET", "/api/state").bearer(token).header("Origin", "https://" + host).send());
        for (Answer a : answers) {
            for (String name : a.headers.keySet()) assertFalse(name, name.startsWith("access-control-"));
        }
        assertEquals(200, answers.get(0).status);
        assertError(answers.get(1), 405, "method_not_allowed");
        assertError(answers.get(2), 405, "method_not_allowed");
        assertEquals(200, answers.get(3).status);
    }

    @Test
    public void idle_closes_after_ten_minutes_and_uploads_reset_it() throws Exception {
        assertEquals(600_000L, DropServer.IDLE_MS);
        now.addAndGet(599_000);
        server.tick();
        assertFalse(events.snapshot().toString(), events.snapshot().contains("stopped:idle"));

        String token = login();
        assertEquals(now.get() + DropServer.IDLE_MS, events.lastClosesAt.get());
        assertEquals(201, put(token, "a.mp3").body(mp3(10_000)).send().status);
        now.addAndGet(599_000);
        server.tick();
        assertFalse(events.snapshot().contains("stopped:idle"));
        JSONObject state = req("GET", "/api/state").bearer(token).send().json();
        assertEquals(1_000, state.getLong("closesInMs"));

        now.addAndGet(2_000);
        server.tick();
        assertTrue(events.await("stopped:idle", 1_000));
    }

    @Test
    public void close_from_the_page() throws Exception {
        String token = login();
        Answer a = req("POST", "/api/close").bearer(token).body(new byte[0]).send();
        assertEquals(200, a.status);
        assertEquals("{}", a.text());
        assertTrue(events.await("stopped:closed_by_page", 3_000));
        List<String> log = events.snapshot();
        assertEquals("stopped:closed_by_page", log.get(log.size() - 1));
        server.stop("closed_by_phone");
        assertEquals("stopped once", 1, Collections.frequency(events.snapshot(), "stopped:closed_by_page"));
        assertFalse(events.snapshot().contains("stopped:closed_by_phone"));
    }

    @Test
    public void stop_closes_every_connection() throws Exception {
        String token = login();
        Socket s = put(token, "x.wav").header("Content-Length", "1048576").start();
        s.getOutputStream().write(wav(256 * 1024));
        s.getOutputStream().flush();
        awaitAtLeast(sink.bytes, 256 * 1024);
        assertEquals(1, sink.parts.get());
        server.stop("closed_by_phone");
        awaitZero(sink.parts);
        assertTrue(closedWithoutAnswer(s));
        s.close();
        assertTrue(sink.saved.isEmpty());
        Thread.sleep(100);
        List<String> log = events.snapshot();
        assertEquals("stopped:closed_by_phone", log.get(log.size() - 1));
        assertFalse(log.toString(), log.contains("refused:x.wav:cut"));
    }
}
