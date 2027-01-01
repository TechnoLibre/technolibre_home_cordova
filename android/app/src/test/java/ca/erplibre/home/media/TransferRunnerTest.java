package ca.erplibre.home.media;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import okhttp3.mockwebserver.Dispatcher;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;

/** The runner: one job at a time, per-server stops, controls from other threads, and resume. */
public class TransferRunnerTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    /** Routes /jsonrpc and uploads to a FakeMediaServer, track content to a FakeContentServer. */
    static final class Both extends Dispatcher {
        final FakeMediaServer media = new FakeMediaServer();
        FakeContentServer content;

        @Override
        public MockResponse dispatch(RecordedRequest r) throws InterruptedException {
            if (r.getPath().startsWith("/erplibre_mobile_media/api/track/")) return content.dispatch(r);
            return media.dispatch(r);
        }
    }

    /**
     * A folder of a provider that cannot rename, whose document ids are
     * paths as ExternalStorageProvider's are: a part is created under its
     * final name, and a later file at that place gets the same id.
     */
    static final class FakeFolder {
        final Map<String, String> docs = new LinkedHashMap<>();
        final Map<String, MemoryPartSink> sinks = new HashMap<>();

        static String id(String name) {
            return "primary:Live/" + name;
        }

        /** A file the person puts in the folder. */
        void put(String name) {
            docs.put(id(name), name);
            sinks.put(id(name), new MemoryPartSink().holding(new byte[] {1, 2, 3}));
        }

        boolean has(String name) {
            return docs.containsKey(id(name));
        }

        List<TreeWalk.Child> listed() {
            List<TreeWalk.Child> out = new ArrayList<>();
            for (Map.Entry<String, String> e : docs.entrySet()) {
                out.add(new TreeWalk.Child(e.getKey(), e.getValue(), null, null, null, false));
            }
            return out;
        }

        /** As DownloadWriter.part on such a provider: the part the job owns, else a new one, never over a taken name. */
        PartSink part(TransferJob j) throws IOException {
            TreeWalk.Child owned = DownloadWriter.partOf(listed(), j);
            String doc;
            if (owned != null) {
                doc = owned.docId;
            } else {
                for (String n : docs.values()) {
                    if (ImportNames.fold(n).equals(ImportNames.fold(j.name))) throw new PartSink.Conflict();
                }
                doc = id(j.name);
                docs.put(doc, j.name);
                sinks.put(doc, new MemoryPartSink());
                j.partId = doc;
                j.partName = j.name;
            }
            MemoryPartSink s = sinks.get(doc);
            s.onDelete = () -> {
                docs.remove(doc);
                sinks.remove(doc);
            };
            return s;
        }

        /** As DownloadWriter.drop: the document the job owns, by its id. */
        void drop(TransferJob j) {
            TreeWalk.Child c = DownloadWriter.partOf(listed(), j);
            if (c == null) return;
            docs.remove(c.docId);
            sinks.remove(c.docId);
        }
    }

    final class FakeEnv implements TransferEnv {
        FakeFolder folder;
        final Map<String, FakeSource> sources = new HashMap<>();
        final Map<String, MemoryPartSink> sinks = new HashMap<>();
        final Set<String> deniedSources = new HashSet<>();
        final AtomicBoolean network = new AtomicBoolean(true);
        final AtomicBoolean metered = new AtomicBoolean(false);
        final AtomicLong now = new AtomicLong(1_000_000L);
        final List<String> events = new ArrayList<>();
        final List<JSONObject> data = new ArrayList<>();
        final AtomicInteger folders = new AtomicInteger();
        final List<Set<String>> sweeps = new ArrayList<>();
        final List<String> dropped = new ArrayList<>();

        @Override
        public FileSource source(TransferJob j) throws IOException {
            if (deniedSources.contains(j.id)) throw new SecurityException("grant gone");
            FakeSource s = sources.get(j.id);
            if (s == null) throw new java.io.FileNotFoundException(j.id);
            return s;
        }

        @Override
        public Target target(TransferJob j) throws IOException {
            String rel = j.relPath;
            if (j.newAlbum != null) {
                folders.incrementAndGet();
                rel = j.newAlbum + " (2)";
            }
            if (folder != null) return new Target(rel, folder.part(j));
            return new Target(rel, sinks.computeIfAbsent(j.id, x -> new MemoryPartSink()));
        }

        @Override
        public void dropPart(TransferJob j) {
            dropped.add(j.id);
            if (folder != null) {
                folder.drop(j);
                return;
            }
            MemoryPartSink s = sinks.get(j.id);
            if (s != null) s.delete();
        }

        @Override
        public boolean networkOk(boolean allowMetered) {
            return network.get() && (!metered.get() || allowMetered);
        }

        @Override
        public synchronized void event(String name, JSONObject d) {
            events.add(name);
            data.add(d);
        }

        @Override
        public void sweep(TransferJob any, Set<String> liveJobIds) {
            sweeps.add(liveJobIds);
        }

        @Override
        public long nowMs() {
            return now.get();
        }

        synchronized List<JSONObject> of(String name) {
            List<JSONObject> out = new ArrayList<>();
            for (int i = 0; i < events.size(); i++) if (events.get(i).equals(name)) out.add(data.get(i));
            return out;
        }
    }

    MockWebServer web1;
    MockWebServer web2;
    Both s1;
    Both s2;
    FakeEnv env;
    File dir;
    final List<Long> sleeps = new ArrayList<>();

    @Before
    public void start() throws Exception {
        TransferKeys.clear();
        web1 = new MockWebServer();
        web2 = new MockWebServer();
        s1 = new Both();
        s2 = new Both();
        s1.content = new FakeContentServer(FakeContentServer.flac(3 * 1_048_576));
        s2.content = new FakeContentServer(FakeContentServer.flac(4096));
        web1.setDispatcher(s1);
        web2.setDispatcher(s2);
        web1.start();
        web2.start();
        env = new FakeEnv();
        dir = tmp.newFolder();
        TransferKeys.put(key("s1", web1));
        TransferKeys.put(key("s2", web2));
    }

    @After
    public void stop() throws Exception {
        web1.shutdown();
        web2.shutdown();
        TransferKeys.clear();
    }

    static TransferKeys.Key key(String server, MockWebServer w) {
        return new TransferKeys.Key(server, w.url("/").toString(), "db1", "k-invented", "dev-1", 7L, true, false);
    }

    TransferRunner runner(TransferQueue q) {
        return new TransferRunner(q, new ChunkUploader(MediaRpc.client(), new MediaRpc(MediaRpc.client()),
            ms -> sleeps.add(ms)), new RangeDownloader(MediaRpc.client(), ms -> sleeps.add(ms)), env);
    }

    int seq;

    TransferJob up(String server, String batch, int size) throws Exception {
        FakeSource src = FakeSource.mp3(size);
        String id = String.format("%016x", ++seq);
        TransferJob j = new TransferJob(id, batch, TransferJob.UP, server, 3L);
        j.name = "f" + seq + ".mp3";
        j.localAlbumId = "la1";
        j.uri = "content://doc/" + seq;
        j.size = size;
        j.mtime = src.lastModified();
        j.sha256 = FakeMediaServer.sha(src.bytes, 0, src.bytes.length);
        env.sources.put(id, src);
        return j;
    }

    TransferJob down(String server, String batch, Both b) {
        String id = String.format("%016x", ++seq);
        TransferJob j = new TransferJob(id, batch, TransferJob.DOWN, server, 3L);
        j.name = "t" + seq + ".flac";
        j.trackId = 41;
        j.size = b.content.content.length;
        j.sha256 = b.content.sha;
        j.rootUri = "content://tree/root";
        j.relPath = "Live";
        return j;
    }

    TransferQueue queue(TransferJob... jobs) throws Exception {
        TransferQueue q = TransferQueue.load(dir);
        q.add(Arrays.asList(jobs));
        return q;
    }

    static TransferJob find(TransferQueue q, String id) {
        for (TransferJob j : q.all()) if (j.id.equals(id)) return j;
        return null;
    }

    @Test
    public void runs_jobs_one_at_a_time_in_insertion_order() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        TransferJob b = up("s1", "b1", 8192);
        TransferJob c = up("s1", "b1", 2048);
        TransferQueue q = queue(a, b, c);
        runner(q).runUntilIdle();
        assertEquals(1, s1.media.maxOpenUploads);
        List<String> names = new ArrayList<>();
        for (org.json.JSONArray x : s1.media.calls("mobile_begin")) names.add(x.getString(1));
        assertEquals(Arrays.asList(a.name, b.name, c.name), names);
        for (TransferJob j : q.all()) assertEquals(TransferJob.DONE, j.state);
    }

    @Test
    public void resumes_after_a_process_kill() throws Exception {
        TransferJob j = up("s1", "b1", 6 * 1_048_576);
        j.state = TransferJob.RUNNING;
        j.upload = "u1";
        j.confirmed = 4_194_304L;
        queue(j);
        FakeSource src = env.sources.get(j.id);
        s1.media.received = 4_194_304L;
        s1.media.stored = Arrays.copyOf(src.bytes, 4_194_304);
        TransferQueue reloaded = TransferQueue.load(dir);
        assertEquals(TransferJob.INTERRUPTED, reloaded.all().get(0).state);
        runner(reloaded).runUntilIdle();
        assertEquals(4_194_304L, (long) s1.media.putOffsets.get(0));
        assertEquals(TransferJob.DONE, reloaded.all().get(0).state);
        assertArrayEquals(src.bytes, s1.media.stored);
    }

    @Test
    public void a_401_parks_the_server_and_runs_the_others() throws Exception {
        TransferJob a = up("s1", "b1", 10_485_760);
        TransferJob b = up("s2", "b2", 4096);
        TransferQueue q = queue(a, b);
        s1.media.onPut((s, o, x) -> null);
        s1.media.onPut((s, o, x) -> new MockResponse().setResponseCode(401));
        TransferRunner r = runner(q);
        r.runUntilIdle();
        assertEquals(TransferJob.KEY_NEEDED, find(q, a.id).state);
        assertEquals(TransferJob.DONE, find(q, b.id).state);
        assertEquals(Collections.singleton("s1"), r.blocked());
        List<JSONObject> kn = env.of("keyNeeded");
        assertEquals(1, kn.size());
        assertEquals("s1", kn.get(0).getString("server"));
        assertEquals("refused", kn.get(0).getString("reason"));
        long kept = find(q, a.id).confirmed;
        assertTrue(kept > 0);
        TransferKeys.put(key("s1", web1));
        r.unblock("s1");
        r.runUntilIdle();
        assertEquals(TransferJob.DONE, find(q, a.id).state);
        assertEquals(kept, (long) s1.media.putOffsets.get(2));
    }

    @Test
    public void no_key_in_memory_is_key_needed_without_a_request() throws Exception {
        TransferKeys.drop("s1");
        TransferJob a = up("s1", "b1", 4096);
        TransferQueue q = queue(a);
        TransferRunner r = runner(q);
        r.runUntilIdle();
        assertEquals(TransferJob.KEY_NEEDED, find(q, a.id).state);
        assertEquals(0, web1.getRequestCount());
    }

    @Test
    public void a_missing_key_is_key_needed_missing_and_a_401_refused() throws Exception {
        TransferKeys.drop("s1");
        TransferQueue q = queue(up("s1", "b1", 4096), up("s2", "b2", 4096));
        s2.media.onPut((s, o, x) -> new MockResponse().setResponseCode(401));
        runner(q).runUntilIdle();
        Map<String, String> reasons = new HashMap<>();
        for (JSONObject d : env.of("keyNeeded")) reasons.put(d.getString("server"), d.getString("reason"));
        assertEquals("missing", reasons.get("s1"));
        assertEquals("refused", reasons.get("s2"));
    }

    @Test
    public void quota_blocks_only_its_server() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        TransferJob a2 = up("s1", "b1", 4096);
        TransferJob b = up("s2", "b2", 4096);
        TransferQueue q = queue(a, a2, b);
        s1.media.onRpc("mobile_begin", (s, x) -> new FakeMediaServer.Err("quota_exceeded", "used", 10, "quota", 10));
        TransferRunner r = runner(q);
        r.runUntilIdle();
        assertEquals(TransferJob.QUOTA_EXCEEDED, find(q, a.id).state);
        assertEquals(10, new JSONObject(find(q, a.id).extra).getInt("used"));
        assertEquals(TransferJob.QUEUED, find(q, a2.id).state);
        assertEquals(TransferJob.DONE, find(q, b.id).state);
        r.retry("b1");
        r.runUntilIdle();
        assertEquals(TransferJob.DONE, find(q, a.id).state);
        assertEquals(TransferJob.DONE, find(q, a2.id).state);
    }

    @Test
    public void waiting_network_resumes_when_the_network_returns() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        TransferQueue q = queue(a);
        env.network.set(false);
        TransferRunner r = runner(q);
        TransferRunner.Idle idle = r.runUntilIdle();
        assertTrue(idle.waitingNetwork);
        assertEquals(TransferJob.WAITING_NETWORK, find(q, a.id).state);
        assertEquals(0, web1.getRequestCount());
        env.network.set(true);
        r.networkBack();
        assertFalse(r.runUntilIdle().waitingNetwork);
        assertEquals(TransferJob.DONE, find(q, a.id).state);
    }

    @Test
    public void metered_networks_need_the_server_permission() throws Exception {
        TransferKeys.put(new TransferKeys.Key("s2", web2.url("/").toString(), "db1", "k-invented", "dev-1", 7L, true,
            true));
        TransferJob a = up("s1", "b1", 4096);
        TransferJob b = up("s2", "b2", 4096);
        TransferQueue q = queue(a, b);
        env.metered.set(true);
        runner(q).runUntilIdle();
        assertEquals(TransferJob.WAITING_NETWORK, find(q, a.id).state);
        assertEquals(TransferJob.DONE, find(q, b.id).state);
    }

    @Test
    public void idle_reports_waiting_network_and_next_check() throws Exception {
        TransferJob v = up("s1", "b1", 4096);
        v.state = TransferJob.VERIFYING;
        v.nextCheckAt = env.now.get() + 30_000;
        TransferQueue q = queue(v);
        TransferRunner.Idle idle = runner(q).runUntilIdle();
        assertFalse(idle.waitingNetwork);
        assertEquals(env.now.get() + 30_000, idle.wakeAt);
    }

    @Test
    public void a_lost_root_grant_is_denied_and_the_batch_goes_on() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        TransferJob b = up("s1", "b1", 4096);
        TransferJob c = up("s1", "b1", 4096);
        env.deniedSources.add(b.id);
        TransferQueue q = queue(a, b, c);
        runner(q).runUntilIdle();
        assertEquals(TransferJob.DONE, find(q, a.id).state);
        assertEquals(TransferJob.DENIED, find(q, b.id).state);
        assertEquals(TransferJob.DONE, find(q, c.id).state);
    }

    @Test
    public void pause_stops_at_the_next_chunk_and_resume_continues() throws Exception {
        TransferJob a = up("s1", "b1", 10_485_760);
        TransferJob b = up("s1", "b1", 4096);
        TransferQueue q = queue(a, b);
        TransferRunner r = runner(q);
        s1.media.onPut((s, o, x) -> {
            r.pause("b1");
            return null;
        });
        r.runUntilIdle();
        assertEquals(TransferJob.PAUSED, find(q, a.id).state);
        assertEquals(TransferJob.PAUSED, find(q, b.id).state);
        long kept = find(q, a.id).confirmed;
        assertTrue(kept > 0);
        r.resume(null, "b1", true);
        r.runUntilIdle();
        assertEquals("automatic resume leaves paused jobs", TransferJob.PAUSED, find(q, a.id).state);
        r.resume(null, "b1", false);
        r.runUntilIdle();
        assertEquals(TransferJob.DONE, find(q, a.id).state);
        assertEquals(TransferJob.DONE, find(q, b.id).state);
        assertEquals(kept, (long) s1.media.putOffsets.get(1));
    }

    @Test
    public void automatic_resume_leaves_paused_jobs_paused() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        a.state = TransferJob.PAUSED;
        TransferJob b = up("s1", "b1", 4096);
        b.state = TransferJob.TIME_LIMIT;
        TransferQueue q = queue(a, b);
        TransferRunner r = runner(q);
        r.resume(null, null, true);
        r.runUntilIdle();
        assertEquals(TransferJob.PAUSED, find(q, a.id).state);
        assertEquals(TransferJob.DONE, find(q, b.id).state);
    }

    @Test
    public void automatic_resume_skips_key_needed_without_a_key() throws Exception {
        TransferKeys.drop("s1");
        TransferJob a = up("s1", "b1", 4096);
        TransferQueue q = queue(a);
        TransferRunner r = runner(q);
        r.runUntilIdle();
        r.resume(null, null, true);
        r.runUntilIdle();
        r.resume(null, null, true);
        r.runUntilIdle();
        assertEquals(1, env.of("keyNeeded").size());
        TransferKeys.put(key("s1", web1));
        r.unblock("s1");
        r.runUntilIdle();
        assertEquals(TransferJob.DONE, find(q, a.id).state);
    }

    @Test
    public void cancel_aborts_the_upload_and_deletes_the_part() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        a.upload = "u1";
        a.state = TransferJob.PAUSED;
        TransferJob d = down("s1", "b1", s1);
        d.state = TransferJob.PAUSED;
        TransferQueue q = queue(a, d);
        env.sinks.put(d.id, new MemoryPartSink().holding(new byte[100]));
        TransferRunner r = runner(q);
        r.cancel("b1", null);
        assertTrue(q.all().isEmpty());
        assertTrue(env.sinks.get(d.id).deleted);
        r.runUntilIdle();
        assertEquals("u1", s1.media.calls("mobile_abort").get(0).getString(0));
        assertTrue(q.aborts("s1").isEmpty());
    }

    @Test
    public void cancel_keeps_the_file_of_a_finished_download() throws Exception {
        TransferJob d = down("s1", "b1", s1);
        d.state = TransferJob.DONE;
        d.partName = d.name;
        TransferQueue q = queue(d);
        runner(q).cancel("b1", null);
        assertTrue(q.all().isEmpty());
        assertFalse(env.dropped.contains(d.id));
    }

    @Test
    public void cancel_of_the_running_job_stops_it_and_removes_it() throws Exception {
        TransferJob a = up("s1", "b1", 10_485_760);
        TransferQueue q = queue(a);
        TransferRunner r = runner(q);
        s1.media.onPut((s, o, x) -> {
            r.cancel("b1", null);
            return null;
        });
        r.runUntilIdle();
        assertTrue(q.all().isEmpty());
        assertEquals(1, s1.media.calls("mobile_abort").size());
    }

    @Test
    public void a_new_album_folder_is_created_once_per_batch() throws Exception {
        TransferJob a = down("s2", "b1", s2);
        TransferJob b = down("s2", "b1", s2);
        TransferJob c = down("s2", "b1", s2);
        for (TransferJob j : new TransferJob[] {a, b, c}) {
            j.relPath = null;
            j.newAlbum = "Live";
        }
        TransferQueue q = queue(a, b, c);
        runner(q).runUntilIdle();
        assertEquals(1, env.folders.get());
        for (TransferJob j : q.all()) {
            assertEquals("Live (2)", j.relPath);
            assertNull(j.newAlbum);
            assertEquals(TransferJob.DONE, j.state);
        }
    }

    @Test
    public void stop_all_time_limit_persists_every_unfinished_job() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        TransferJob b = up("s1", "b1", 4096);
        b.confirmed = 1024;
        TransferQueue q = queue(a, b);
        runner(q).stopAll(TransferJob.TIME_LIMIT);
        TransferQueue back = TransferQueue.load(dir);
        for (TransferJob j : back.all()) assertEquals(TransferJob.TIME_LIMIT, j.state);
        assertEquals(1024L, find(back, b.id).confirmed);
    }

    @Test
    public void stop_all_during_a_chunk_wins_over_the_late_outcome() throws Exception {
        TransferJob a = up("s1", "b1", 10_485_760);
        TransferQueue q = queue(a);
        TransferRunner r = runner(q);
        CountDownLatch stalled = new CountDownLatch(1);
        s1.media.onPut((s, o, x) -> null);
        s1.media.onPut((s, o, x) -> {
            stalled.countDown();
            return new MockResponse().setHeadersDelay(5, TimeUnit.SECONDS).setBody("{}");
        });
        Thread worker = new Thread(r::runUntilIdle);
        worker.start();
        assertTrue(stalled.await(10, TimeUnit.SECONDS));
        long kept = find(q, a.id).confirmed;
        r.stopAll(TransferJob.TIME_LIMIT);
        worker.join(4000);
        assertFalse("the call was cancelled", worker.isAlive());
        assertEquals(TransferJob.TIME_LIMIT, find(q, a.id).state);
        assertEquals(kept, find(TransferQueue.load(dir), a.id).confirmed);
        assertEquals(TransferJob.TIME_LIMIT, find(TransferQueue.load(dir), a.id).state);
    }

    @Test
    public void progress_events_are_throttled_to_250_ms() throws Exception {
        s1.media.chunkSize = 1_048_576;
        TransferJob a = up("s1", "b1", 6 * 1_048_576);
        TransferQueue q = queue(a);
        s1.media.onPut((s, o, x) -> null);
        runner(q).runUntilIdle();
        int frozen = env.of("transferProgress").size();
        env.events.clear();
        env.data.clear();
        TransferJob b = up("s1", "b2", 6 * 1_048_576);
        q.add(Collections.singletonList(b));
        s1.media.onPut((s, o, x) -> {
            env.now.addAndGet(300);
            return null;
        });
        for (int i = 0; i < 10; i++) s1.media.onPut((s, o, x) -> {
            env.now.addAndGet(300);
            return null;
        });
        runner(q).runUntilIdle();
        assertTrue("a frozen clock gives one progress for the chunks plus the state changes", frozen <= 3);
        assertTrue(env.of("transferProgress").size() >= 6);
        for (JSONObject p : env.of("transferProgress")) {
            assertEquals("s1", p.getString("server"));
            assertEquals("b2", p.getString("batchId"));
        }
    }

    @Test
    public void batch_done_counts_done_skipped_failed() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        TransferJob b = up("s1", "b1", 4096);
        TransferJob c = up("s1", "b1", 4096);
        TransferQueue q = queue(a, b, c);
        s1.media.onRpc("mobile_begin", (s, x) -> null);
        s1.media.onRpc("mobile_begin", (s, x) -> new FakeMediaServer.Err("name_taken"));
        s1.media.onRpc("mobile_begin", (s, x) -> new FakeMediaServer.Err("not_allowed"));
        runner(q).runUntilIdle();
        List<JSONObject> done = env.of("batchDone");
        assertEquals(1, done.size());
        assertEquals("b1", done.get(0).getString("batchId"));
        assertEquals(1, done.get(0).getInt("done"));
        assertEquals(1, done.get(0).getInt("skipped"));
        assertEquals(1, done.get(0).getInt("failed"));
        assertEquals("up", done.get(0).getString("direction"));
        assertEquals("s1", done.get(0).getString("server"));
    }

    @Test
    public void a_hashed_upload_reports_its_hash() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        String sha = a.sha256;
        a.sha256 = null;
        TransferQueue q = queue(a);
        runner(q).runUntilIdle();
        JSONObject h = env.of("hashed").get(0);
        assertEquals("la1", h.getString("localAlbumId"));
        assertEquals(a.name, h.getString("name"));
        assertEquals(a.uri, h.getString("uri"));
        assertEquals(4096L, h.getLong("size"));
        assertEquals(a.mtime, h.getLong("mtime"));
        assertEquals(sha, h.getString("sha256"));
    }

    @Test
    public void a_stop_is_new_once_and_a_lingering_one_never() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        TransferJob a2 = up("s1", "b1", 4096);
        TransferQueue q = queue(a, a2);
        s1.media.onRpc("mobile_begin", (s, x) -> new FakeMediaServer.Err("quota_exceeded", "used", 10, "quota", 10));
        TransferRunner r = runner(q);
        r.markStops();
        r.runUntilIdle();
        assertEquals(TransferJob.QUOTA_EXCEEDED, r.takeNewStop());
        assertNull(r.takeNewStop());
        // the app comes back: the same key is handed, then an automatic resume
        r.unblock("s1");
        r.resume("s1", null, true);
        assertFalse("a quota block stays until retry", r.hasWork(0));
        assertEquals(TransferJob.QUEUED, find(q, a2.id).state);
        r.retry("b1");
        s1.media.onRpc("mobile_begin", (s, x) -> new FakeMediaServer.Err("quota_exceeded", "used", 10, "quota", 10));
        r.markStops();
        r.runUntilIdle();
        assertEquals("a retry that meets the quota again is new", TransferJob.QUOTA_EXCEEDED, r.takeNewStop());
    }

    @Test
    public void a_stop_held_when_the_session_began_is_not_new() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        a.state = TransferJob.QUOTA_EXCEEDED;
        TransferJob b = up("s1", "b2", 4096);
        TransferQueue q = queue(a, b);
        s1.media.onRpc("mobile_begin", (s, x) -> new FakeMediaServer.Err("quota_exceeded", "used", 10, "quota", 10));
        TransferRunner r = runner(q);
        r.markStops();
        r.runUntilIdle();
        assertEquals(TransferJob.QUOTA_EXCEEDED, find(q, b.id).state);
        assertNull(r.takeNewStop());
    }

    @Test
    public void work_is_a_runnable_job_a_due_check_or_a_queued_abort() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        a.state = TransferJob.PAUSED;
        TransferQueue q = queue(a);
        TransferRunner r = runner(q);
        assertFalse(r.hasWork(0));
        a.state = TransferJob.VERIFYING;
        a.nextCheckAt = env.now.get() + 60_000L;
        q.update(a);
        assertFalse(r.hasWork(0));
        assertTrue(r.hasWork(60_000L));
        a.state = TransferJob.PAUSED;
        q.update(a);
        q.addAbort("s1", "u7");
        assertTrue(r.hasWork(0));
        q.dropAbort("u7");
        r.resume(null, null, false);
        assertTrue(r.hasWork(0));
    }

    @Test
    public void the_running_batch_is_known_before_any_progress() throws Exception {
        TransferJob a = up("s1", "b1", 4096);
        TransferQueue q = queue(a);
        TransferRunner r = runner(q);
        assertNull(r.runningBatch());
        List<String> seen = new ArrayList<>();
        s1.media.onRpc("mobile_begin", (s, x) -> {
            seen.add(String.valueOf(r.runningBatch()));
            return null;
        });
        r.runUntilIdle();
        assertEquals(Collections.singletonList("b1"), seen);
        assertNull(r.runningBatch());
    }

    @Test
    public void orphan_download_parts_are_swept_after_a_batch() throws Exception {
        TransferJob a = down("s2", "b1", s2);
        TransferJob other = up("s1", "b9", 4096);
        other.state = TransferJob.PAUSED;
        TransferQueue q = queue(a, other);
        runner(q).runUntilIdle();
        assertEquals(1, env.sweeps.size());
        assertEquals(new HashSet<>(Arrays.asList(a.id, other.id)), env.sweeps.get(0));
    }

    @Test
    public void a_failed_download_keeps_its_part_until_its_job_is_cleared() throws Exception {
        TransferJob a = down("s2", "b1", s2);
        s2.content.on((s, x, y) -> FakeMediaServer.html(404));
        TransferQueue q = queue(a);
        TransferRunner r = runner(q);
        r.runUntilIdle();
        assertEquals(TransferJob.FAILED, find(q, a.id).state);
        assertEquals("no_route", find(q, a.id).reason);
        assertEquals(1, env.sweeps.size());
        assertTrue(env.sweeps.get(0).contains(a.id));
        assertTrue(env.dropped.isEmpty());
        r.clearFinished("b1");
        assertTrue(q.all().isEmpty());
        assertEquals(Collections.singletonList(a.id), env.dropped);
    }

    @Test
    public void clearing_a_done_download_keeps_its_file() throws Exception {
        TransferJob d = down("s1", "b1", s1);
        d.state = TransferJob.DONE;
        d.partName = d.name;
        TransferQueue q = queue(d);
        runner(q).clearFinished("b1");
        assertTrue(q.all().isEmpty());
        assertTrue(env.dropped.isEmpty());
    }

    @Test
    public void queued_aborts_go_first_and_survive_a_failure() throws Exception {
        TransferQueue q = queue(up("s1", "b1", 4096));
        q.addAbort("s1", "old1");
        q.addAbort("s2", "old2");
        for (int i = 0; i < 2; i++) s1.media.onRpc("mobile_abort", (s, x) -> FakeMediaServer.html(500));
        s2.media.onRpc("mobile_abort", (s, x) -> new FakeMediaServer.Err("not_found"));
        runner(q).runUntilIdle();
        assertEquals("mobile_abort", s1.media.methods.get(0));
        assertEquals(1, q.aborts("s1").size());
        assertTrue(q.aborts("s2").isEmpty());
    }
    /** One download into a FakeFolder that ends with reason, its part deleted on the way. */
    TransferJob failInFolder(String batch, String reason) throws Exception {
        TransferJob d = down("s2", batch, s2);
        if ("changed".equals(reason)) {
            char[] a = new char[64];
            Arrays.fill(a, 'a');
            s2.content.on((s, x, y) -> s.partial(x, y).setHeader("ETag", "\"" + new String(a) + "\""));
        } else if ("gone".equals(reason)) {
            s2.content.on((s, x, y) -> FakeMediaServer.routeError(404, "not_found"));
        } else if ("hash_mismatch".equals(reason)) {
            s2.content.sendEtag = false;
            d.sha256 = s2.content.sha.replace(s2.content.sha.charAt(0), s2.content.sha.charAt(0) == 'a' ? 'b' : 'a');
        } else if ("not_media".equals(reason)) {
            byte[] noise = new byte[4096];
            Arrays.fill(noise, (byte) 0x55);
            s2.content.content = noise;
            s2.content.sha = FakeMediaServer.sha(noise, 0, noise.length);
            d.size = noise.length;
            d.sha256 = s2.content.sha;
        }
        return d;
    }

    @Test
    public void a_file_put_where_a_deleted_part_was_survives_clear_and_cancel() throws Exception {
        for (String reason : new String[] {"changed", "gone", "hash_mismatch", "not_media"}) {
            for (boolean cancel : new boolean[] {false, true}) {
                String what = reason + (cancel ? ", cancel" : ", clear");
                s2.content = new FakeContentServer(FakeContentServer.flac(4096));
                env.folder = new FakeFolder();
                TransferJob d = failInFolder("b-" + what, reason);
                TransferQueue q = queue(d);
                TransferRunner r = runner(q);
                r.runUntilIdle();
                assertEquals(what, reason, find(q, d.id).reason);
                assertFalse(what, env.folder.has(d.name));
                assertNull(what, find(q, d.id).partId);
                assertNull(what, TransferQueue.load(dir).get(d.id).partId);
                env.folder.put(d.name);
                if (cancel) r.cancel(d.batchId, null);
                else r.clearFinished(d.batchId);
                assertTrue(what, q.all().isEmpty());
                assertTrue(what + ": the person's file stays", env.folder.has(d.name));
            }
        }
    }

    @Test
    public void a_conflicting_download_never_deletes_the_file_of_its_name() throws Exception {
        env.folder = new FakeFolder();
        TransferJob d = down("s2", "b1", s2);
        env.folder.put(d.name);
        TransferQueue q = queue(d);
        TransferRunner r = runner(q);
        r.runUntilIdle();
        assertEquals("conflict", find(q, d.id).reason);
        assertNull(find(q, d.id).partId);
        r.clearFinished("b1");
        assertTrue(env.folder.has(d.name));
    }

    @Test
    public void two_jobs_of_one_name_in_one_folder_each_delete_only_their_own() throws Exception {
        env.folder = new FakeFolder();
        TransferJob first = failInFolder("b1", "hash_mismatch");
        TransferQueue q = queue(first);
        TransferRunner r = runner(q);
        r.runUntilIdle();
        assertEquals("hash_mismatch", find(q, first.id).reason);
        s2.content = new FakeContentServer(FakeContentServer.flac(4096));
        web2.setDispatcher(s2);
        TransferJob second = down("s2", "b2", s2);
        second.name = first.name;
        q.add(Collections.singletonList(second));
        r.runUntilIdle();
        assertEquals(TransferJob.DONE, find(q, second.id).state);
        assertTrue(env.folder.has(first.name));
        r.clearFinished("b1");
        r.cancel("b2", null);
        assertTrue("the second job's file stays", env.folder.has(first.name));

        env.folder = new FakeFolder();
        TransferJob kept = down("s2", "b3", s2);
        s2.content.on((s, x, y) -> FakeMediaServer.html(404));
        TransferJob twin = down("s1", "b4", s1);
        twin.name = kept.name;
        q.add(Arrays.asList(kept, twin));
        r.runUntilIdle();
        assertEquals("no_route", find(q, kept.id).reason);
        assertEquals(FakeFolder.id(kept.name), find(q, kept.id).partId);
        assertEquals("conflict", find(q, twin.id).reason);
        r.clearFinished("b4");
        assertTrue("the twin leaves the kept part", env.folder.has(kept.name));
        r.clearFinished("b3");
        assertFalse("the kept part goes with its own job", env.folder.has(kept.name));
    }
}
