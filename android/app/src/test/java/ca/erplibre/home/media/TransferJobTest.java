package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** A transfer job's persisted form: every field round-trips, and no key is ever part of it. */
public class TransferJobTest {

    static TransferJob upJob() {
        TransferJob j = new TransferJob("0123456789abcdef", "b1", TransferJob.UP, "https://odoo.example.test|alice|db1", 3L);
        j.albumName = "Live";
        j.localAlbumId = "la1";
        j.rootUri = "content://tree/root";
        j.relPath = "Live";
        j.newAlbum = null;
        j.uri = "content://doc/1";
        j.name = "01 Intro.mp3";
        j.size = 10_485_760L;
        j.mtime = 1_700_000_000_000L;
        j.sha256 = null;
        j.trackId = 0L;
        j.upload = "u1";
        j.confirmed = 8_388_608L;
        j.state = TransferJob.RUNNING;
        j.reason = null;
        j.savedName = null;
        j.meta = "{\"title\":\"Intro\"}";
        j.extra = null;
        j.attempts = 2;
        j.nextCheckAt = 0L;
        j.updatedAt = 42L;
        j.partName = null;
        j.partId = "primary:Live/.erplibre-dl-1";
        j.processed = false;
        return j;
    }

    @Test
    public void json_round_trip_keeps_every_field() throws Exception {
        TransferJob a = upJob();
        TransferJob b = TransferJob.fromJson(new JSONObject(a.toJson().toString()));
        assertEquals(a.id, b.id);
        assertEquals(a.batchId, b.batchId);
        assertEquals(a.direction, b.direction);
        assertEquals(a.server, b.server);
        assertEquals(a.albumId, b.albumId);
        assertEquals(a.albumName, b.albumName);
        assertEquals(a.localAlbumId, b.localAlbumId);
        assertEquals(a.rootUri, b.rootUri);
        assertEquals(a.relPath, b.relPath);
        assertNull(b.newAlbum);
        assertEquals(a.uri, b.uri);
        assertEquals(a.name, b.name);
        assertEquals(a.size, b.size);
        assertEquals(a.mtime, b.mtime);
        assertNull(b.sha256);
        assertEquals(a.trackId, b.trackId);
        assertEquals(a.upload, b.upload);
        assertEquals(8_388_608L, b.confirmed);
        assertEquals(a.state, b.state);
        assertNull(b.reason);
        assertNull(b.savedName);
        assertEquals("Intro", new JSONObject(b.meta).getString("title"));
        assertNull(b.extra);
        assertEquals(a.attempts, b.attempts);
        assertEquals(a.nextCheckAt, b.nextCheckAt);
        assertEquals(a.updatedAt, b.updatedAt);
        assertNull(b.partName);
        assertEquals("primary:Live/.erplibre-dl-1", b.partId);
        assertFalse(b.processed);
    }

    @Test
    public void the_json_never_names_a_key() {
        Set<String> expected = new HashSet<>(Arrays.asList(
            "id", "batchId", "direction", "server", "albumId", "albumName", "localAlbumId", "rootUri",
            "relPath", "newAlbum", "uri", "name", "size", "mtime", "sha256", "trackId", "upload",
            "confirmed", "state", "reason", "savedName", "meta", "extra", "attempts", "nextCheckAt",
            "updatedAt", "partName", "partId", "processed"));
        Set<String> keys = new HashSet<>();
        for (java.util.Iterator<String> it = upJob().toJson().keys(); it.hasNext(); ) keys.add(it.next());
        assertEquals(expected, keys);
        assertFalse(keys.contains("key"));
    }

    @Test
    public void forgetting_the_part_clears_its_id_and_name() {
        TransferJob j = upJob();
        j.partName = j.name;
        j.forgetPart();
        assertNull(j.partId);
        assertNull(j.partName);
    }

    @Test
    public void an_unknown_state_reads_as_interrupted() throws Exception {
        JSONObject o = upJob().toJson();
        o.put("state", "exploded");
        assertEquals(TransferJob.INTERRUPTED, TransferJob.fromJson(o).state);
    }

    @Test
    public void finished_and_runnable() {
        TransferJob j = upJob();
        j.state = TransferJob.DONE;
        assertTrue(j.finished());
        assertFalse(j.runnable(0));
        j.state = TransferJob.QUEUED;
        assertTrue(j.runnable(0));
        j.state = TransferJob.VERIFYING;
        j.nextCheckAt = 100;
        assertFalse(j.runnable(99));
        assertTrue(j.runnable(100));
    }
}
