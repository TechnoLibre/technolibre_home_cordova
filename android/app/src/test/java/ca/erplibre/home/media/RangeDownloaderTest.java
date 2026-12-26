package ca.erplibre.home.media;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import okhttp3.mockwebserver.SocketPolicy;
import okio.Buffer;

/** The Range download into a kept part: resume, range checks, hash and head before the rename. */
public class RangeDownloaderTest {

    static final long MIB = 1_048_576L;

    MockWebServer web;
    FakeContentServer fake;
    final List<Long> sleeps = new ArrayList<>();
    final List<Long> confirmed = new ArrayList<>();
    final AtomicBoolean network = new AtomicBoolean(true);

    void serve(byte[] content) throws Exception {
        fake = new FakeContentServer(content);
        web.setDispatcher(fake);
    }

    @Before
    public void start() throws Exception {
        web = new MockWebServer();
        web.start();
        serve(FakeContentServer.flac(20 * (int) MIB));
    }

    @After
    public void stop() throws Exception {
        web.shutdown();
    }

    TransferKeys.Key key() {
        return new TransferKeys.Key("s1", web.url("/").toString(), "db1", "k-invented", "dev-1", 7L, true, false);
    }

    TransferJob job() {
        TransferJob j = new TransferJob("00000000000000aa", "b1", TransferJob.DOWN, "s1", 3L);
        j.trackId = 41;
        j.name = "02 Song.flac";
        j.size = fake.content.length;
        j.sha256 = fake.sha;
        return j;
    }

    Outcome run(TransferJob j, MemoryPartSink sink) {
        Gate g = new Gate() {
            @Override
            public boolean networkOk(boolean allowMetered) {
                return network.get();
            }

            @Override
            public boolean stopped(String jobId) {
                return false;
            }
        };
        return new RangeDownloader(MediaRpc.client(), ms -> sleeps.add(ms)).download(key(), j, sink, g,
            x -> confirmed.add(x.confirmed));
    }

    static MockResponse range206(byte[] body, String contentRange) {
        return new MockResponse().setResponseCode(206).setHeader("Content-Range", contentRange)
            .setBody(new Buffer().write(body));
    }

    @Test
    public void downloads_in_bounded_ranges_and_commits_after_the_hash() throws Exception {
        MemoryPartSink sink = new MemoryPartSink();
        Outcome o = run(job(), sink);
        assertEquals(TransferJob.DONE, o.state);
        assertEquals("02 Song.flac", o.extra.getString("savedName"));
        assertEquals(1, sink.commits);
        assertArrayEquals(fake.content, sink.data);
        assertEquals("bytes=0-4194303", fake.requests.get(0).getHeader("Range"));
        long next = 0;
        for (int i = 0; i < fake.ranges.size(); i++) {
            long[] r = fake.ranges.get(i);
            assertEquals(next, r[0]);
            assertTrue(r[1] - r[0] + 1 <= 16_777_216L);
            RecordedRequest req = fake.requests.get(i);
            assertEquals("Bearer k-invented", req.getHeader("Authorization"));
            assertEquals("/erplibre_mobile_media/api/track/41/content?db=db1", req.getPath());
            assertEquals("identity", req.getHeader("Accept-Encoding"));
            next = r[1] + 1;
        }
    }

    @Test
    public void resumes_a_kept_part_after_rehashing_it() throws Exception {
        MemoryPartSink sink = new MemoryPartSink().holding(Arrays.copyOf(fake.content, 6_291_456));
        assertEquals(TransferJob.DONE, run(job(), sink).state);
        assertEquals(1, sink.reads - 1);
        assertEquals(6_291_456L, fake.ranges.get(0)[0]);
        assertArrayEquals(fake.content, sink.data);
    }

    @Test
    public void a_part_longer_than_the_file_starts_over() throws Exception {
        MemoryPartSink sink = new MemoryPartSink().holding(new byte[fake.content.length + 10]);
        assertEquals(TransferJob.DONE, run(job(), sink).state);
        assertEquals(1, sink.truncates);
        assertEquals(0L, fake.ranges.get(0)[0]);
    }

    @Test
    public void range_not_honoured_restarts_from_zero() throws Exception {
        MemoryPartSink sink = new MemoryPartSink().holding(Arrays.copyOf(fake.content, 6 * (int) MIB));
        fake.on((s, a, b) -> s.whole());
        assertEquals(TransferJob.DONE, run(job(), sink).state);
        assertEquals(1, sink.truncates);
        assertArrayEquals(fake.content, sink.data);
        assertEquals(1, fake.requests.size());
    }

    @Test
    public void a_200_from_zero_is_taken_whole() throws Exception {
        MemoryPartSink sink = new MemoryPartSink();
        fake.on((s, a, b) -> s.whole());
        assertEquals(TransferJob.DONE, run(job(), sink).state);
        assertEquals(0, sink.truncates);
        assertArrayEquals(fake.content, sink.data);
    }

    @Test
    public void a_wrong_content_range_is_refused() throws Exception {
        MemoryPartSink sink = new MemoryPartSink();
        for (int i = 0; i < 2; i++) {
            fake.on((s, a, b) -> range206(Arrays.copyOfRange(s.content, 100, 200),
                "bytes 100-199/" + s.content.length));
        }
        Outcome o = run(job(), sink);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("protocol", o.reason);
        assertEquals(0, sink.data.length);
        assertEquals(2, fake.requests.size());
    }

    @Test
    public void an_etag_of_other_content_fails_changed() throws Exception {
        MemoryPartSink sink = new MemoryPartSink();
        char[] a = new char[64];
        Arrays.fill(a, 'a');
        fake.on((s, x, y) -> s.partial(x, y).setHeader("ETag", "\"" + new String(a) + "\""));
        Outcome o = run(job(), sink);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("changed", o.reason);
        assertTrue(sink.deleted);
    }

    @Test
    public void a_proxy_etag_is_ignored() throws Exception {
        MemoryPartSink sink = new MemoryPartSink();
        fake.on((s, x, y) -> s.partial(x, y).setHeader("ETag", "\"5f3a1c2b-a00000\""));
        fake.on((s, x, y) -> s.partial(x, y).setHeader("ETag", "W/\"" + s.sha.replace('a', 'b') + "\""));
        Outcome o = run(job(), sink);
        assertEquals(TransferJob.DONE, o.state);
        assertEquals(1, sink.commits);
    }

    @Test
    public void sha_mismatch_retries_once_from_zero_then_fails() throws Exception {
        fake.sendEtag = false;
        MemoryPartSink sink = new MemoryPartSink();
        TransferJob j = job();
        j.sha256 = fake.sha.replace(fake.sha.charAt(0), fake.sha.charAt(0) == 'a' ? 'b' : 'a');
        Outcome o = run(j, sink);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("hash_mismatch", o.reason);
        assertEquals(1, sink.truncates);
        assertTrue(sink.deleted);
        assertEquals(0, sink.commits);
    }

    @Test
    public void disk_full_keeps_the_part_and_stops_no_space() throws Exception {
        MemoryPartSink sink = new MemoryPartSink();
        sink.fullAfter = 2 * MIB;
        TransferJob j = job();
        Outcome o = run(j, sink);
        assertEquals(TransferJob.NO_SPACE, o.state);
        assertFalse(sink.deleted);
        assertEquals(sink.data.length, j.confirmed);
        assertTrue(j.confirmed > MIB && j.confirmed <= 2 * MIB);
    }

    @Test
    public void too_little_free_space_stops_before_any_request() throws Exception {
        MemoryPartSink sink = new MemoryPartSink();
        sink.free = fake.content.length + 536_870_912L - 1;
        assertEquals(TransferJob.NO_SPACE, run(job(), sink).state);
        assertEquals(0, web.getRequestCount());
        MemoryPartSink unknown = new MemoryPartSink();
        unknown.free = null;
        assertEquals(TransferJob.DONE, run(job(), unknown).state);
    }

    @Test
    public void a_removed_track_is_skipped_gone() throws Exception {
        MemoryPartSink sink = new MemoryPartSink().holding(Arrays.copyOf(fake.content, 1000));
        fake.on((s, a, b) -> FakeMediaServer.routeError(404, "not_found"));
        Outcome o = run(job(), sink);
        assertEquals(TransferJob.SKIPPED, o.state);
        assertEquals("gone", o.reason);
        assertTrue(sink.deleted);
    }

    @Test
    public void a_401_is_key_needed_and_keeps_the_part() throws Exception {
        MemoryPartSink sink = new MemoryPartSink().holding(Arrays.copyOf(fake.content, 1000));
        fake.on((s, a, b) -> new MockResponse().setResponseCode(401).setBody("Unauthorized"));
        Outcome o = run(job(), sink);
        assertEquals(TransferJob.KEY_NEEDED, o.state);
        assertTrue(o.blocksServer());
        assertFalse(sink.deleted);
        assertEquals(1000, sink.data.length);
    }

    @Test
    public void a_416_truncates_and_retries_once() throws Exception {
        MemoryPartSink sink = new MemoryPartSink().holding(Arrays.copyOf(fake.content, 1000));
        fake.on((s, a, b) -> FakeMediaServer.routeError(416, "range_not_satisfiable"));
        assertEquals(TransferJob.DONE, run(job(), sink).state);
        assertEquals(1, sink.truncates);
        assertEquals(0L, fake.ranges.get(1)[0]);
        MemoryPartSink twice = new MemoryPartSink();
        fake.on((s, a, b) -> FakeMediaServer.routeError(416, "range_not_satisfiable"));
        fake.on((s, a, b) -> FakeMediaServer.routeError(416, "range_not_satisfiable"));
        Outcome o = run(job(), twice);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("protocol", o.reason);
    }

    @Test
    public void a_seekless_provider_starts_over() throws Exception {
        MemoryPartSink sink = new MemoryPartSink().holding(Arrays.copyOf(fake.content, 1000));
        sink.notSeekable = true;
        fake.cap = 64 * MIB;
        fake.on((s, a, b) -> s.whole());
        assertEquals(TransferJob.DONE, run(job(), sink).state);
        assertEquals(1, sink.truncates);
        assertEquals(0L, fake.ranges.get(0)[0]);
    }

    @Test
    public void a_seekless_provider_takes_capped_ranges_on_one_stream() throws Exception {
        MemoryPartSink sink = new MemoryPartSink();
        sink.notSeekable = true;
        fake.cap = 4 * MIB;
        assertEquals(TransferJob.DONE, run(job(), sink).state);
        assertEquals(0, sink.truncates);
        assertEquals(1, sink.opens);
        assertEquals(5, fake.ranges.size());
        assertArrayEquals(fake.content, sink.data);
    }

    @Test
    public void a_seekless_resume_starts_over_once_then_keeps_its_stream() throws Exception {
        MemoryPartSink sink = new MemoryPartSink().holding(Arrays.copyOf(fake.content, 1000));
        sink.notSeekable = true;
        fake.cap = 4 * MIB;
        assertEquals(TransferJob.DONE, run(job(), sink).state);
        assertEquals(1, sink.truncates);
        assertEquals(0L, fake.ranges.get(0)[0]);
        assertEquals(5, fake.ranges.size());
        assertArrayEquals(fake.content, sink.data);
    }

    @Test
    public void a_part_that_is_not_a_regular_file_is_read_back_before_its_commit() throws Exception {
        MemoryPartSink regular = new MemoryPartSink();
        assertEquals(TransferJob.DONE, run(job(), regular).state);
        assertEquals(1, regular.reads);
        MemoryPartSink pipe = new MemoryPartSink();
        pipe.notDurable = true;
        assertEquals(TransferJob.DONE, run(job(), pipe).state);
        assertEquals(2, pipe.reads);
        assertArrayEquals(fake.content, pipe.data);
    }

    @Test
    public void a_pipe_that_stored_fewer_bytes_than_it_took_restarts_once_then_fails() throws Exception {
        MemoryPartSink sink = new MemoryPartSink();
        sink.notDurable = true;
        sink.storedUpTo = fake.content.length - 1;
        Outcome o = run(job(), sink);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("hash_mismatch", o.reason);
        assertEquals(1, sink.truncates);
        assertTrue(sink.deleted);
        assertEquals(0, sink.commits);
    }

    @Test
    public void a_security_exception_is_denied_and_keeps_the_part() throws Exception {
        MemoryPartSink sink = new MemoryPartSink().holding(Arrays.copyOf(fake.content, 1000));
        sink.denied = true;
        Outcome o = run(job(), sink);
        assertEquals(TransferJob.DENIED, o.state);
        assertFalse(sink.deleted);
    }

    @Test
    public void a_file_over_four_gib_is_skipped_too_large() throws Exception {
        TransferJob j = job();
        j.size = 4_294_967_296L;
        Outcome o = run(j, new MemoryPartSink());
        assertEquals(TransferJob.SKIPPED, o.state);
        assertEquals("too_large", o.reason);
        assertEquals(0, web.getRequestCount());
    }

    @Test
    public void a_capped_206_moves_on_from_its_end() throws Exception {
        MemoryPartSink sink = new MemoryPartSink();
        fake.on((s, a, b) -> s.partial(a, Math.min(b, a + 4 * MIB - 1)));
        TransferJob j = job();
        assertEquals(TransferJob.DONE, run(j, sink).state);
        assertEquals(4 * MIB, fake.ranges.get(1)[0]);
        assertArrayEquals(fake.content, sink.data);
    }

    @Test
    public void a_body_cut_mid_range_keeps_what_was_written() throws Exception {
        MemoryPartSink sink = new MemoryPartSink();
        fake.on((s, a, b) -> s.partial(a, b).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY));
        TransferJob j = job();
        assertEquals(TransferJob.DONE, run(j, sink).state);
        long cut = confirmed.get(0);
        assertTrue(cut > 0 && cut < 4 * MIB);
        assertEquals(cut, fake.ranges.get(1)[0]);
        assertEquals(1, sleeps.size());
        assertArrayEquals(fake.content, sink.data);
        network.set(false);
        MemoryPartSink other = new MemoryPartSink();
        assertEquals(TransferJob.WAITING_NETWORK, run(job(), other).state);
    }

    @Test
    public void an_html_404_keeps_the_part_and_is_no_route() throws Exception {
        MemoryPartSink sink = new MemoryPartSink().holding(Arrays.copyOf(fake.content, 1000));
        fake.on((s, a, b) -> FakeMediaServer.html(404));
        Outcome o = run(job(), sink);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("no_route", o.reason);
        assertTrue(o.blocksServer());
        assertFalse(sink.deleted);
    }

    @Test
    public void database_mismatch_blocks_the_server_and_keeps_the_part() throws Exception {
        MemoryPartSink sink = new MemoryPartSink().holding(Arrays.copyOf(fake.content, 1000));
        fake.on((s, a, b) -> FakeMediaServer.routeError(409, "database_mismatch"));
        Outcome o = run(job(), sink);
        assertEquals("database_mismatch", o.reason);
        assertTrue(o.blocksServer());
        assertFalse(sink.deleted);
    }

    @Test
    public void a_taken_name_at_commit_is_a_conflict_never_a_suffix() throws Exception {
        serve(FakeContentServer.flac(4096));
        MemoryPartSink sink = new MemoryPartSink();
        sink.takenFolded.add(ImportNames.fold("02 song.FLAC"));
        Outcome o = run(job(), sink);
        assertEquals(TransferJob.SKIPPED, o.state);
        assertEquals("conflict", o.reason);
        assertTrue(sink.deleted);
        assertNull(sink.committed);
        MemoryPartSink suffixing = new MemoryPartSink();
        suffixing.suffixOnRename = true;
        assertEquals("conflict", run(job(), suffixing).reason);
    }

    @Test
    public void a_head_that_is_not_its_kind_is_never_committed() throws Exception {
        byte[] noise = new byte[4096];
        Arrays.fill(noise, (byte) 0x55);
        serve(noise);
        MemoryPartSink sink = new MemoryPartSink();
        Outcome o = run(job(), sink);
        assertEquals(TransferJob.FAILED, o.state);
        assertEquals("not_media", o.reason);
        assertTrue(sink.deleted);
        assertEquals(0, sink.commits);
        serve(FakeContentServer.flac(4096));
        TransferJob j = job();
        j.name = "02 Song.mp4";
        MemoryPartSink video = new MemoryPartSink();
        Outcome v = run(j, video);
        assertEquals("audio bytes under a video name", "not_media", v.reason);
        assertEquals(0, video.commits);
    }
    /** A job that recorded creating its part, under the final name as on a provider without rename. */
    TransferJob owning() {
        TransferJob j = job();
        j.partId = "primary:Live/02 Song.flac";
        j.partName = j.name;
        return j;
    }

    @Test
    public void every_outcome_that_deletes_or_renames_the_part_forgets_it() throws Exception {
        char[] a = new char[64];
        Arrays.fill(a, 'a');
        fake.on((s, x, y) -> s.partial(x, y).setHeader("ETag", "\"" + new String(a) + "\""));
        TransferJob changed = owning();
        assertEquals("changed", run(changed, new MemoryPartSink()).reason);
        assertNull(changed.partId);
        assertNull(changed.partName);

        fake.on((s, x, y) -> FakeMediaServer.routeError(404, "not_found"));
        TransferJob gone = owning();
        assertEquals("gone", run(gone, new MemoryPartSink()).reason);
        assertNull(gone.partId);

        serve(FakeContentServer.flac(4096));
        fake.sendEtag = false;
        TransferJob mismatch = owning();
        mismatch.sha256 = fake.sha.replace(fake.sha.charAt(0), fake.sha.charAt(0) == 'a' ? 'b' : 'a');
        assertEquals("hash_mismatch", run(mismatch, new MemoryPartSink()).reason);
        assertNull(mismatch.partId);

        TransferJob taken = owning();
        MemoryPartSink takenSink = new MemoryPartSink();
        takenSink.takenFolded.add(ImportNames.fold(taken.name));
        assertEquals("conflict", run(taken, takenSink).reason);
        assertNull(taken.partId);

        TransferJob done = owning();
        assertEquals(TransferJob.DONE, run(done, new MemoryPartSink()).state);
        assertNull("the part is the album's file now", done.partId);
        assertNull(done.partName);

        byte[] noise = new byte[4096];
        Arrays.fill(noise, (byte) 0x55);
        serve(noise);
        TransferJob notMedia = owning();
        assertEquals("not_media", run(notMedia, new MemoryPartSink()).reason);
        assertNull(notMedia.partId);
        assertNull(notMedia.partName);
    }

    @Test
    public void an_outcome_that_keeps_the_part_keeps_its_id() throws Exception {
        fake.on((s, x, y) -> new MockResponse().setResponseCode(401).setBody("Unauthorized"));
        TransferJob j = owning();
        assertEquals(TransferJob.KEY_NEEDED, run(j, new MemoryPartSink()).state);
        assertEquals("primary:Live/02 Song.flac", j.partId);
        assertEquals(j.name, j.partName);
    }
}
