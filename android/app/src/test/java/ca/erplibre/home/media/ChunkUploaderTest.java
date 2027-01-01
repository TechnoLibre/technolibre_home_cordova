package ca.erplibre.home.media;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.io.IOException;
import java.net.UnknownServiceException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

import okhttp3.OkHttpClient;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import okhttp3.mockwebserver.SocketPolicy;

/** The chunked upload against a fake erplibre_mobile_media: resume, stops and refusals. */
public class ChunkUploaderTest {

    static final long MIB = 1_048_576L;

    MockWebServer web;
    FakeMediaServer fake;
    final List<Long> sleeps = new ArrayList<>();
    final AtomicBoolean network = new AtomicBoolean(true);
    final AtomicBoolean stopped = new AtomicBoolean(false);
    final List<Long> confirmedSeen = new ArrayList<>();
    final List<String> hashedSeen = new ArrayList<>();
    final List<String> abortsLeft = new ArrayList<>();
    Runnable onConfirmed;

    @Before
    public void start() throws Exception {
        web = new MockWebServer();
        fake = new FakeMediaServer();
        web.setDispatcher(fake);
        web.start();
    }

    @After
    public void stop() throws Exception {
        web.shutdown();
    }

    TransferKeys.Key key() {
        return new TransferKeys.Key("s1", web.url("/").toString(), "db1", "k-invented", "dev-1", 7L, true, false);
    }

    TransferJob job(FakeSource src) throws Exception {
        TransferJob j = new TransferJob("0123456789abcdef", "b1", TransferJob.UP, "s1", 3L);
        j.name = "01 Intro.mp3";
        j.size = src.size();
        j.mtime = src.lastModified();
        j.sha256 = FakeMediaServer.sha(src.bytes, 0, src.bytes.length);
        j.meta = "{\"title\":\"Intro\"}";
        return j;
    }

    Gate gate() {
        return new Gate() {
            @Override
            public boolean networkOk(boolean allowMetered) {
                return network.get();
            }

            @Override
            public boolean stopped(String jobId) {
                return stopped.get();
            }
        };
    }

    ChunkUploader.Listener listener() {
        return new ChunkUploader.Listener() {
            @Override
            public void confirmed(TransferJob j) {
                confirmedSeen.add(j.confirmed);
                if (onConfirmed != null) onConfirmed.run();
            }

            @Override
            public void hashed(TransferJob j) {
                hashedSeen.add(j.sha256 + "/" + j.size);
            }

            @Override
            public void abortLeft(TransferJob j, String upload) {
                abortsLeft.add(upload);
            }
        };
    }

    ChunkUploader uploader(OkHttpClient http) {
        return new ChunkUploader(http, new MediaRpc(http), ms -> sleeps.add(ms));
    }

    Outcome run(TransferJob j, FakeSource src) {
        return uploader(MediaRpc.client()).upload(key(), j, src, gate(), listener());
    }

    @Test
    public void sends_a_file_in_chunks_then_finishes() throws Exception {
        FakeSource src = FakeSource.mp3(10_485_760);
        TransferJob j = job(src);
        Outcome o = run(j, src);
        assertEquals(TransferJob.DONE, o.state);
        assertEquals(41L, o.trackId);
        JSONArray begin = fake.calls("mobile_begin").get(0);
        assertEquals(3, begin.getInt(0));
        assertEquals("01 Intro.mp3", begin.getString(1));
        assertEquals(10_485_760L, begin.getLong(2));
        assertEquals(j.sha256, begin.getString(3));
        assertEquals("dev-1", begin.getString(4));
        assertEquals("Intro", begin.getJSONObject(5).getString("title"));
        long expected = 0;
        for (int i = 0; i < fake.putRequests.size(); i++) {
            RecordedRequest r = fake.putRequests.get(i);
            byte[] body = fake.putBodies.get(i);
            assertEquals(expected, (long) fake.putOffsets.get(i));
            assertEquals("Bearer k-invented", r.getHeader("Authorization"));
            assertEquals("application/octet-stream", r.getHeader("Content-Type"));
            assertEquals(FakeMediaServer.sha(body, 0, body.length), r.getHeader("X-Chunk-SHA256"));
            assertEquals(Integer.toString(body.length), r.getHeader("Content-Length"));
            assertEquals("db1", r.getRequestUrl().queryParameter("db"));
            expected += body.length;
        }
        assertTrue(fake.putBodies.get(0).length >= 512);
        assertEquals(10_485_760L, expected);
        assertArrayEquals(src.bytes, fake.stored);
        JSONArray finish = fake.calls("mobile_finish").get(0);
        assertEquals("u1", finish.getString(0));
        assertEquals(j.sha256, finish.getString(1));
    }

    @Test
    public void resumes_from_the_received_begin_returns() throws Exception {
        FakeSource src = FakeSource.mp3(10_485_760);
        fake.received = 6_291_456L;
        fake.stored = Arrays.copyOf(src.bytes, 6_291_456);
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertEquals(6_291_456L, (long) fake.putOffsets.get(0));
        assertEquals(Collections.singletonList(6_291_456L), src.opened);
        assertTrue(hashedSeen.isEmpty());
    }

    @Test
    public void an_offset_mismatch_moves_to_the_server_received() throws Exception {
        FakeSource src = FakeSource.mp3(6 * (int) MIB);
        fake.onPut((s, offset, body) -> {
            s.received = 2 * MIB;
            s.stored = Arrays.copyOf(src.bytes, (int) (2 * MIB));
            return FakeMediaServer.routeError(409, "offset_mismatch", "received", 2 * MIB);
        });
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertEquals(2 * MIB, (long) fake.putOffsets.get(1));
        assertArrayEquals(src.bytes, fake.stored);
    }

    @Test
    public void another_phone_on_the_same_upload_moves_the_offset_forward() throws Exception {
        FakeSource src = FakeSource.mp3(16 * (int) MIB);
        fake.chunkSize = 4 * (int) MIB;
        fake.onPut((s, offset, body) -> {
            long jump = offset + body.length + 4 * MIB;
            s.received = jump;
            s.stored = Arrays.copyOf(src.bytes, (int) jump);
            return FakeMediaServer.json(200, new JSONObject().put("received", jump));
        });
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertEquals(8 * MIB, (long) fake.putOffsets.get(1));
        assertTrue(src.opened.contains(8 * MIB));
        assertEquals(1, fake.calls("mobile_finish").size());
        assertArrayEquals(src.bytes, fake.stored);
    }

    @Test
    public void exists_skips_the_upload() throws Exception {
        fake.onRpc("mobile_begin", (s, a) -> new JSONObject().put("state", "exists").put("track_id", 9));
        FakeSource src = FakeSource.mp3(4096);
        Outcome o = run(job(src), src);
        assertEquals(TransferJob.DONE, o.state);
        assertEquals(9L, o.trackId);
        assertTrue(fake.putRequests.isEmpty());
    }

    @Test
    public void busy_is_retried_after_a_pause() throws Exception {
        fake.onPut((s, o, b) -> FakeMediaServer.routeError(409, "busy"));
        fake.onPut((s, o, b) -> FakeMediaServer.routeError(409, "busy"));
        FakeSource src = FakeSource.mp3(4096);
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertEquals(Arrays.asList(2000L, 2000L), sleeps);
    }

    @Test
    public void a_401_stops_with_key_needed_and_keeps_the_offset() throws Exception {
        FakeSource src = FakeSource.mp3(10_485_760);
        fake.onPut((s, o, b) -> null);
        fake.onPut((s, o, b) -> new MockResponse().setResponseCode(401).setBody("<html>Unauthorized</html>"));
        TransferJob j = job(src);
        Outcome o = run(j, src);
        assertEquals(TransferJob.KEY_NEEDED, o.state);
        assertEquals("refused", o.reason);
        assertEquals(fake.putBodies.get(0).length, j.confirmed);
        assertTrue(fake.calls("mobile_finish").isEmpty());
        assertTrue(o.blocksServer());
    }

    @Test
    public void access_denied_on_begin_is_key_needed() throws Exception {
        fake.onRpc("mobile_begin", (s, a) -> FakeMediaServer.json(200, new JSONObject().put("jsonrpc", "2.0")
            .put("error", new JSONObject().put("data", new JSONObject().put("name", "odoo.exceptions.AccessDenied")))));
        FakeSource src = FakeSource.mp3(4096);
        Outcome o = run(job(src), src);
        assertEquals(TransferJob.KEY_NEEDED, o.state);
        assertTrue(fake.putRequests.isEmpty());
    }

    @Test
    public void quota_exceeded_507_stops_the_server() throws Exception {
        fake.onPut((s, o, b) -> FakeMediaServer.routeError(507, "quota_exceeded", "used", 10_737_418_240L,
            "quota", 10_737_418_240L));
        FakeSource src = FakeSource.mp3(4096);
        Outcome o = run(job(src), src);
        assertEquals(TransferJob.QUOTA_EXCEEDED, o.state);
        assertEquals(10_737_418_240L, o.extra.getLong("used"));
        assertEquals(10_737_418_240L, o.extra.getLong("quota"));
        assertTrue(o.blocksServer());
    }

    @Test
    public void server_full_507_and_begin_code_stop_the_server() throws Exception {
        fake.onPut((s, o, b) -> FakeMediaServer.routeError(507, "server_full"));
        FakeSource src = FakeSource.mp3(4096);
        Outcome a = run(job(src), src);
        assertEquals(TransferJob.SERVER_FULL, a.state);
        assertTrue(a.blocksServer());
        fake.onRpc("mobile_begin", (s, x) -> new FakeMediaServer.Err("server_full"));
        Outcome b = run(job(src), src);
        assertEquals(TransferJob.SERVER_FULL, b.state);
        fake.onRpc("mobile_begin", (s, x) -> new FakeMediaServer.Err("quota_exceeded", "used", 3, "quota", 2));
        Outcome c = run(job(src), src);
        assertEquals(TransferJob.QUOTA_EXCEEDED, c.state);
        assertEquals(3, c.extra.getInt("used"));
    }

    @Test
    public void a_json_413_shrinks_the_chunk_then_continues() throws Exception {
        FakeSource src = FakeSource.mp3(8 * (int) MIB);
        fake.onPut((s, o, b) -> FakeMediaServer.routeError(413, "chunk_too_large"));
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertEquals(fake.putBodies.get(0).length / 2, fake.putBodies.get(1).length);
    }

    @Test
    public void an_html_413_at_one_mib_fails_proxy_refuses() throws Exception {
        fake.chunkSize = (int) MIB;
        fake.onPut((s, o, b) -> FakeMediaServer.html(413));
        FakeSource src = FakeSource.mp3(2 * (int) MIB);
        Outcome o = run(job(src), src);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("proxy_refuses", o.reason);
    }

    @Test
    public void a_413_caps_the_size_for_the_rest_of_the_job() throws Exception {
        FakeSource src = FakeSource.mp3(16 * (int) MIB);
        fake.onPut((s, o, b) -> FakeMediaServer.html(413));
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertEquals(4 * MIB, fake.putBodies.get(0).length);
        for (int i = 1; i < fake.putBodies.size(); i++) assertTrue(fake.putBodies.get(i).length <= 2 * MIB);
    }

    @Test
    public void a_chunk_hash_mismatch_is_resent_then_fails_after_three() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        fake.onPut((s, o, b) -> FakeMediaServer.routeError(422, "chunk_hash_mismatch"));
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertEquals(2, fake.putRequests.size());
        for (int i = 0; i < 3; i++) fake.onPut((s, o, b) -> FakeMediaServer.routeError(422, "chunk_hash_mismatch"));
        fake.received = 0;
        fake.stored = new byte[0];
        Outcome o = run(job(src), src);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("chunk_hash_mismatch", o.reason);
    }

    @Test
    public void not_media_415_skips_the_file() throws Exception {
        fake.onPut((s, o, b) -> FakeMediaServer.routeError(415, "not_media"));
        FakeSource src = FakeSource.mp3(4096);
        Outcome o = run(job(src), src);
        assertEquals(TransferJob.SKIPPED, o.state);
        assertEquals("not_media", o.reason);
    }

    @Test
    public void hash_mismatch_at_finish_rehashes_and_resends_once() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        fake.onRpc("mobile_finish", (s, a) -> {
            s.received = 0;
            s.stored = new byte[0];
            return new JSONObject().put("state", "failed").put("reason", "hash_mismatch");
        });
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertEquals(Arrays.asList(0L, 0L), fake.putOffsets);
        assertEquals(1, hashedSeen.size());
        for (int i = 0; i < 2; i++) {
            fake.onRpc("mobile_finish", (s, a) -> {
                s.received = 0;
                s.stored = new byte[0];
                return new JSONObject().put("state", "failed").put("reason", "hash_mismatch");
            });
        }
        fake.received = 0;
        Outcome o = run(job(src), src);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("hash_mismatch", o.reason);
    }

    @Test
    public void a_file_changed_since_its_hash_aborts_and_begins_again() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        TransferJob j = job(src);
        byte[] other = src.bytes.clone();
        other[100] ^= 1;
        onConfirmed = () -> {
            if (j.confirmed == 4096 && src.bytes != other) src.change(other, src.mtime + 1000);
        };
        Outcome o = run(j, src);
        assertEquals(TransferJob.DONE, o.state);
        assertEquals("u1", fake.calls("mobile_abort").get(0).getString(0));
        String newSha = FakeMediaServer.sha(other, 0, other.length);
        assertEquals(newSha, fake.calls("mobile_begin").get(1).getString(3));
        assertArrayEquals(other, fake.stored);
    }

    @Test(timeout = 20_000L)
    public void a_file_shorter_than_its_hash_is_hashed_and_begun_again() throws Exception {
        FakeSource src = FakeSource.mp3(4096).freezeStat();
        TransferJob j = job(src);
        byte[] shorter = Arrays.copyOf(src.bytes, 2048);
        onConfirmed = () -> {
            if (src.bytes.length == 4096) src.change(shorter, src.mtime);
        };
        Outcome o = run(j, src);
        assertEquals(TransferJob.DONE, o.state);
        assertEquals("u1", fake.calls("mobile_abort").get(0).getString(0));
        JSONArray again = fake.calls("mobile_begin").get(1);
        assertEquals(2048L, again.getLong(2));
        assertEquals(FakeMediaServer.sha(shorter, 0, shorter.length), again.getString(3));
        assertArrayEquals(shorter, fake.stored);
    }

    @Test
    public void finish_verifying_polls_status_until_done() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        fake.onRpc("mobile_finish", (s, a) -> new JSONObject().put("state", "verifying"));
        fake.onRpc("mobile_status", (s, a) -> new JSONObject().put("state", "verifying"));
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertEquals(Arrays.asList(5000L, 10000L), sleeps);
        sleeps.clear();
        fake.received = 0;
        fake.stored = new byte[0];
        fake.onRpc("mobile_finish", (s, a) -> new JSONObject().put("state", "verifying"));
        for (int i = 0; i < 40; i++) fake.onRpc("mobile_status", (s, a) -> new JSONObject().put("state", "verifying"));
        TransferJob j = job(src);
        long before = System.currentTimeMillis();
        Outcome o = run(j, src);
        assertEquals(TransferJob.VERIFYING, o.state);
        long total = 0;
        for (long s : sleeps) total += s;
        assertTrue(total >= 600_000L);
        assertTrue(j.nextCheckAt >= before + 60_000L && j.nextCheckAt <= System.currentTimeMillis() + 60_000L);
    }

    @Test
    public void incomplete_at_finish_resumes_from_received() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        fake.onRpc("mobile_finish", (s, a) -> {
            s.received = 1024;
            s.stored = Arrays.copyOf(s.stored, 1024);
            return new FakeMediaServer.Err("incomplete", "received", 1024);
        });
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertEquals(Arrays.asList(0L, 1024L), fake.putOffsets);
        assertArrayEquals(src.bytes, fake.stored);
    }

    @Test
    public void a_purged_upload_begins_again() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        fake.onPut((s, o, b) -> FakeMediaServer.routeError(404, "not_found"));
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertEquals(2, fake.calls("mobile_begin").size());
    }

    @Test
    public void database_mismatch_fails_and_blocks_the_server() throws Exception {
        fake.onPut((s, o, b) -> FakeMediaServer.routeError(409, "database_mismatch"));
        FakeSource src = FakeSource.mp3(4096);
        Outcome o = run(job(src), src);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("database_mismatch", o.reason);
        assertTrue(o.blocksServer());
    }

    @Test
    public void begin_refusals_skip_or_fail_the_file() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        for (String code : new String[] {"name_taken", "bad_name", "too_large", "not_media"}) {
            fake.onRpc("mobile_begin", (s, a) -> new FakeMediaServer.Err(code));
            Outcome o = run(job(src), src);
            assertEquals(code, TransferJob.SKIPPED, o.state);
            assertEquals(code, o.reason);
        }
        fake.onRpc("mobile_begin", (s, a) -> new FakeMediaServer.Err("not_allowed"));
        Outcome na = run(job(src), src);
        assertEquals(TransferJob.FAILED, na.state);
        assertEquals("not_allowed", na.reason);
        fake.onRpc("mobile_begin", (s, a) -> new FakeMediaServer.Err("bad_request", "field", "size"));
        Outcome br = run(job(src), src);
        assertEquals(TransferJob.FAILED, br.state);
        assertEquals("protocol", br.reason);
        assertEquals("size", br.extra.getString("field"));
        assertTrue(fake.putRequests.isEmpty());
    }

    @Test
    public void a_gone_source_fails_gone_and_aborts() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        src.gone = true;
        TransferJob j = job(src);
        Outcome o = run(j, src);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("gone", o.reason);
        assertEquals("u1", fake.calls("mobile_abort").get(0).getString(0));
        assertNull(j.upload);
    }

    @Test
    public void a_security_exception_is_denied() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        src.denied = true;
        Outcome o = run(job(src), src);
        assertEquals(TransferJob.DENIED, o.state);
        assertTrue(fake.calls("mobile_abort").isEmpty());
    }

    @Test
    public void the_stop_flag_pauses_between_chunks() throws Exception {
        FakeSource src = FakeSource.mp3(10_485_760);
        TransferJob j = job(src);
        onConfirmed = () -> {
            if (j.confirmed > 0) stopped.set(true);
        };
        Outcome o = run(j, src);
        assertEquals(TransferJob.PAUSED, o.state);
        assertEquals(1, fake.putRequests.size());
        assertEquals(fake.putBodies.get(0).length, j.confirmed);
    }

    @Test
    public void network_loss_waits() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        network.set(false);
        assertEquals(TransferJob.WAITING_NETWORK, run(job(src), src).state);
        assertTrue(fake.putRequests.isEmpty());
        network.set(true);
        fake.onPut((s, o, b) -> {
            network.set(false);
            return new MockResponse().setHeader("Content-Type", "application/json").setBody("{\"received\": 4096, \"pad\": \"xxxxxxxxxxxxxxxxxxxx\"}").setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY);
        });
        assertEquals(TransferJob.WAITING_NETWORK, run(job(src), src).state);
    }

    @Test
    public void server_errors_back_off_then_fail_unreachable() throws Exception {
        for (int i = 0; i < 9; i++) fake.onPut((s, o, b) -> FakeMediaServer.html(500));
        FakeSource src = FakeSource.mp3(4096);
        Outcome o = run(job(src), src);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("unreachable", o.reason);
        assertEquals(Arrays.asList(2000L, 4000L, 8000L, 16000L, 32000L, 60000L, 60000L, 60000L), sleeps);
    }

    @Test
    public void a_missing_hash_is_computed_first_and_reported() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        TransferJob j = job(src);
        String sha = j.sha256;
        j.sha256 = null;
        assertEquals(TransferJob.DONE, run(j, src).state);
        assertEquals(Collections.singletonList(sha + "/4096"), hashedSeen);
        assertEquals(sha, fake.calls("mobile_begin").get(0).getString(3));
    }

    @Test
    public void a_sizeless_job_is_measured_by_the_hash() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        TransferJob j = job(src);
        j.size = -1;
        assertEquals(TransferJob.DONE, run(j, src).state);
        assertTrue(hashedSeen.get(0).endsWith("/4096"));
        assertEquals(4096L, fake.calls("mobile_begin").get(0).getLong(2));
    }

    @Test
    public void not_open_follows_mobile_status() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        fake.onPut((s, o, b) -> FakeMediaServer.routeError(409, "not_open", "state", "verifying"));
        fake.onRpc("mobile_status", (s, a) -> new JSONObject().put("state", "verifying"));
        fake.onRpc("mobile_status", (s, a) -> new JSONObject().put("state", "done").put("track_id", 77));
        Outcome o = run(job(src), src);
        assertEquals(TransferJob.DONE, o.state);
        assertEquals(77L, o.trackId);
        assertEquals(Collections.singletonList(5000L), sleeps);
        fake.onPut((s, o2, b) -> FakeMediaServer.routeError(409, "not_open", "state", "failed"));
        fake.onRpc("mobile_status", (s, a) -> new JSONObject().put("state", "failed").put("reason", "name_taken"));
        Outcome f = run(job(src), src);
        assertEquals(TransferJob.SKIPPED, f.state);
        assertEquals("name_taken", f.reason);
    }

    @Test
    public void received_equal_size_goes_straight_to_finish() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        fake.received = 4096;
        fake.stored = src.bytes.clone();
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertTrue(fake.putRequests.isEmpty());
        assertEquals(1, fake.calls("mobile_finish").size());
    }

    @Test
    public void an_html_404_is_no_route_not_a_purge() throws Exception {
        fake.onPut((s, o, b) -> FakeMediaServer.html(404));
        FakeSource src = FakeSource.mp3(4096);
        Outcome o = run(job(src), src);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("no_route", o.reason);
        assertTrue(o.blocksServer());
        assertEquals(1, fake.calls("mobile_begin").size());
    }

    @Test
    public void cleartext_refused_by_policy_is_http_refused() throws Exception {
        AtomicInteger calls = new AtomicInteger();
        OkHttpClient refusing = MediaRpc.client().newBuilder().addInterceptor(chain -> {
            if (chain.request().method().equals("PUT")) {
                calls.incrementAndGet();
                throw new UnknownServiceException("CLEARTEXT communication not permitted");
            }
            return chain.proceed(chain.request());
        }).build();
        FakeSource src = FakeSource.mp3(4096);
        Outcome o = uploader(refusing).upload(key(), job(src), src, gate(), listener());
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("http_refused", o.reason);
        assertEquals(1, calls.get());
        assertTrue(sleeps.isEmpty());
        assertTrue(o.blocksServer());
    }

    @Test
    public void finish_name_taken_skips_and_not_allowed_fails() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        String[][] cases = {{"name_taken", TransferJob.SKIPPED}, {"not_allowed", TransferJob.FAILED},
            {"verify_timeout", TransferJob.FAILED}};
        for (String[] c : cases) {
            fake.received = 0;
            fake.stored = new byte[0];
            fake.onRpc("mobile_finish", (s, a) -> new JSONObject().put("state", "failed").put("reason", c[0]));
            Outcome o = run(job(src), src);
            assertEquals(c[0], c[1], o.state);
            assertEquals(c[0], o.reason);
        }
    }

    @Test
    public void abort_busy_on_a_verifying_upload_is_not_dropped() throws Exception {
        ChunkUploader up = uploader(MediaRpc.client());
        fake.onRpc("mobile_abort", (s, a) -> new FakeMediaServer.Err("busy"));
        assertFalse(up.abort(key(), "u1"));
        fake.onRpc("mobile_abort", (s, a) -> new FakeMediaServer.Err("not_found"));
        assertTrue(up.abort(key(), "u1"));
        assertTrue(up.abort(key(), "u1"));
    }

    @Test
    public void an_abort_that_fails_is_left_to_the_caller() throws Exception {
        FakeSource src = FakeSource.mp3(4096);
        src.gone = true;
        fake.onRpc("mobile_abort", (s, a) -> FakeMediaServer.html(500));
        assertEquals("gone", run(job(src), src).reason);
        assertEquals(Collections.singletonList("u1"), abortsLeft);
    }

    @Test
    public void ioexception_with_network_retries() throws Exception {
        fake.onPut((s, o, b) -> new MockResponse().setHeader("Content-Type", "application/json").setBody("{\"received\": 4096, \"pad\": \"xxxxxxxxxxxxxxxxxxxx\"}").setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY));
        FakeSource src = FakeSource.mp3(4096);
        assertEquals(TransferJob.DONE, run(job(src), src).state);
        assertEquals(Collections.singletonList(2000L), sleeps);
    }
}
