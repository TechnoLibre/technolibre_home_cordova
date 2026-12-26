package ca.erplibre.home.media;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assume.assumeTrue;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

import okhttp3.OkHttpClient;

/**
 * The native client against a real Odoo with erplibre_mobile_media, run
 * only when MEDIA_ODOO_LIVE_URL names one (a throwaway database): the
 * other variables are MEDIA_ODOO_LIVE_DB, MEDIA_ODOO_LIVE_UID,
 * MEDIA_ODOO_LIVE_KEY (an API key of that user) and MEDIA_ODOO_LIVE_DEVICE
 * (an active device of that user). It creates an album, sends a WAV in
 * several chunks, sends it again (deduplicated), reads it back by ranges
 * and checks the bytes, then checks that a refused key and a removed track
 * read as the contract says. It never deletes anything on the server.
 * Without the variables every case is skipped.
 */
public class MediaOdooLiveTest {

    private static final String URL = System.getenv("MEDIA_ODOO_LIVE_URL");

    private TransferKeys.Key key;
    private OkHttpClient http;
    private MediaRpc rpc;

    @Before
    public void setUp() {
        assumeTrue("MEDIA_ODOO_LIVE_URL not set", URL != null && !URL.isEmpty());
        key = new TransferKeys.Key("live", URL, System.getenv("MEDIA_ODOO_LIVE_DB"), System.getenv("MEDIA_ODOO_LIVE_KEY"),
            System.getenv("MEDIA_ODOO_LIVE_DEVICE"), Long.parseLong(System.getenv("MEDIA_ODOO_LIVE_UID")),
            URL.startsWith("http://"), true);
        http = MediaRpc.client();
        rpc = new MediaRpc(http);
    }

    /** A valid WAV of size bytes whose samples hold a pattern of seed, so each run's content is its own. */
    static byte[] wav(int size, long seed) {
        byte[] b = new byte[size];
        ByteBuffer h = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN);
        h.put("RIFF".getBytes(StandardCharsets.US_ASCII)).putInt(size - 8).put("WAVE".getBytes(StandardCharsets.US_ASCII));
        h.put("fmt ".getBytes(StandardCharsets.US_ASCII)).putInt(16).putShort((short) 1).putShort((short) 2)
            .putInt(44_100).putInt(176_400).putShort((short) 4).putShort((short) 16);
        h.put("data".getBytes(StandardCharsets.US_ASCII)).putInt(size - 44);
        java.util.Random r = new java.util.Random(seed);
        for (int i = 44; i < size; i++) b[i] = (byte) r.nextInt(256);
        return b;
    }

    static Gate open() {
        return new Gate() {
            @Override
            public boolean networkOk(boolean allowMetered) {
                return true;
            }

            @Override
            public boolean stopped(String jobId) {
                return false;
            }
        };
    }

    static ChunkUploader.Listener quiet() {
        return new ChunkUploader.Listener() {
            @Override
            public void confirmed(TransferJob j) {}

            @Override
            public void hashed(TransferJob j) {}

            @Override
            public void abortLeft(TransferJob j, String upload) {}
        };
    }

    long newAlbum() throws Exception {
        JSONArray args = new JSONArray().put("Live test " + UUID.randomUUID()).put("devices").put(new JSONArray())
            .put("read").put("on_demand").put(key.deviceUuid).put(UUID.randomUUID().toString());
        return ((JSONObject) rpc.call(key, "erplibre.media.album", "mobile_album_create", args)).getLong("id");
    }

    TransferJob upJob(long album, FakeSource src) {
        TransferJob j = new TransferJob(String.format("%016x", System.nanoTime()), "b", TransferJob.UP,
            "live", album);
        j.name = "01 Live.wav";
        j.uri = "content://x";
        j.size = src.size();
        j.mtime = src.lastModified();
        return j;
    }

    @Test
    public void sends_in_chunks_dedups_and_reads_back_by_ranges() throws Exception {
        long album = newAlbum();
        byte[] bytes = wav(10 * 1_048_576 + 12_345, System.nanoTime());
        FakeSource src = new FakeSource(bytes, 1_700_000_000_000L);
        TransferJob up = upJob(album, src);
        Outcome sent = new ChunkUploader(http, rpc, Thread::sleep).upload(key, up, src, open(), quiet());
        assertEquals(sent.state + " " + sent.reason, TransferJob.DONE, sent.state);
        assertTrue(sent.trackId > 0);
        assertEquals(src.size(), up.confirmed);

        TransferJob again = upJob(album, src);
        Outcome dedup = new ChunkUploader(http, rpc, Thread::sleep).upload(key, again, src, open(), quiet());
        assertEquals(TransferJob.DONE, dedup.state);
        assertEquals(sent.trackId, dedup.trackId);

        JSONObject state = (JSONObject) rpc.call(key, "erplibre.media.album", "mobile_album_state",
            new JSONArray().put(album).put(0).put(key.deviceUuid));
        JSONObject track = state.getJSONArray("tracks").getJSONObject(0);
        assertEquals(up.sha256, track.getString("sha256"));
        assertEquals(bytes.length, Math.round(track.getDouble("size")));

        TransferJob down = new TransferJob("00000000000000aa", "d", TransferJob.DOWN, "live", album);
        down.trackId = sent.trackId;
        down.name = "01 Live.wav";
        down.size = bytes.length;
        down.sha256 = up.sha256;
        MemoryPartSink sink = new MemoryPartSink();
        Outcome got = new RangeDownloader(http, Thread::sleep).download(key, down, sink, open(), x -> {});
        assertEquals(got.state + " " + got.reason, TransferJob.DONE, got.state);
        assertArrayEquals(bytes, sink.data);
        assertEquals("01 Live.wav", sink.committed);
    }

    @Test
    public void a_refused_key_is_key_needed_and_a_missing_track_is_gone() throws Exception {
        long album = newAlbum();
        TransferKeys.Key bad = new TransferKeys.Key("live", URL, key.db, "k-invented", key.deviceUuid, key.uid,
            key.allowHttp, true);
        FakeSource src = new FakeSource(wav(4096, 7), 1L);
        Outcome refused = new ChunkUploader(http, rpc, Thread::sleep).upload(bad, upJob(album, src), src, open(), quiet());
        assertEquals(TransferJob.KEY_NEEDED, refused.state);

        TransferJob down = new TransferJob("00000000000000ab", "d", TransferJob.DOWN, "live", album);
        down.trackId = 999_999_999L;
        down.name = "x.wav";
        down.size = 10;
        down.sha256 = "0000000000000000000000000000000000000000000000000000000000000000";
        Outcome bearer401 = new RangeDownloader(http, Thread::sleep).download(bad, down, new MemoryPartSink(), open(), x -> {});
        assertEquals(TransferJob.KEY_NEEDED, bearer401.state);
        Outcome gone = new RangeDownloader(http, Thread::sleep).download(key, down, new MemoryPartSink(), open(), x -> {});
        assertEquals(gone.state + " " + gone.reason, TransferJob.SKIPPED, gone.state);
        assertEquals("gone", gone.reason);
    }
}
