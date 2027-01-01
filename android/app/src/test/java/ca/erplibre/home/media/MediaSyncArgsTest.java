package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.security.SecureRandom;

/**
 * The checks MediaSyncPlugin applies to what JavaScript hands it: the
 * shape of a server key, and each file of a download, whose name comes
 * from a server and is never trusted to be a plain media file name.
 */
public class MediaSyncArgsTest {

    private static final String SHA = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    @Test
    public void a_server_is_url_username_and_database() {
        assertTrue(MediaSyncArgs.serverKey("https://odoo.example.test|alice|db1",
            "https://odoo.example.test", "alice", "db1", 7));
        assertTrue(MediaSyncArgs.serverKey("http://odoo.example.test/erp|alice|db1",
            "http://odoo.example.test/erp", "alice", "db1", 7));
    }

    @Test
    public void the_server_id_keeps_the_url_as_the_app_stored_it() {
        assertTrue(MediaSyncArgs.serverKey("https://odoo.example.test/|alice|db1",
            "https://odoo.example.test", "alice", "db1", 7));
        assertTrue(MediaSyncArgs.serverKey(" odoo.example.test |alice|db1",
            "https://odoo.example.test", "alice", "db1", 7));
        assertEquals("https://odoo.example.test", MediaSyncArgs.normalizeUrl(" odoo.example.test// "));
        assertEquals("HTTP://odoo.example.test", MediaSyncArgs.normalizeUrl("HTTP://odoo.example.test/"));
    }

    @Test
    public void a_server_that_does_not_match_its_parts_is_refused() {
        assertFalse(MediaSyncArgs.serverKey("https://odoo.example.test|bob|db1",
            "https://odoo.example.test", "alice", "db1", 7));
        assertFalse(MediaSyncArgs.serverKey("https://other.example.test|alice|db1",
            "https://odoo.example.test", "alice", "db1", 7));
        assertFalse(MediaSyncArgs.serverKey("https://odoo.example.test/|alice|db1",
            "https://odoo.example.test/", "alice", "db1", 7));
        assertFalse(MediaSyncArgs.serverKey("odoo.example.test|alice|db1", "odoo.example.test", "alice", "db1", 7));
        assertFalse(MediaSyncArgs.serverKey("https://odoo.example.test|alice|db1",
            "https://odoo.example.test", "alice", "db1", 0));
        assertFalse(MediaSyncArgs.serverKey("https://odoo.example.test||db1", "https://odoo.example.test", "", "db1",
            7));
        assertFalse(MediaSyncArgs.serverKey("|alice|db1", "https://", "alice", "db1", 7));
        assertFalse(MediaSyncArgs.serverKey(null, "https://odoo.example.test", "alice", "db1", 7));
    }

    @Test
    public void a_sha256_is_64_lower_hex() {
        assertTrue(MediaSyncArgs.sha256(SHA));
        assertFalse(MediaSyncArgs.sha256(SHA.toUpperCase()));
        assertFalse(MediaSyncArgs.sha256(SHA.substring(1)));
        assertFalse(MediaSyncArgs.sha256(null));
    }

    @Test
    public void a_download_file_is_a_plain_media_name_of_a_known_size() {
        assertTrue(MediaSyncArgs.downloadFile(41, 1000, SHA, "02 Song.flac"));
        assertTrue(MediaSyncArgs.downloadFile(41, 0, SHA, "Clip.mp4"));
        assertTrue(MediaSyncArgs.downloadFile(41, ImportLimits.MAX_FILE_BYTES, SHA, "a.mp3"));
        assertFalse(MediaSyncArgs.downloadFile(0, 1000, SHA, "02 Song.flac"));
        assertFalse(MediaSyncArgs.downloadFile(41, -1, SHA, "02 Song.flac"));
        assertFalse(MediaSyncArgs.downloadFile(41, ImportLimits.MAX_FILE_BYTES + 1, SHA, "a.mp3"));
        assertFalse(MediaSyncArgs.downloadFile(41, 1000, "x", "02 Song.flac"));
    }

    @Test
    public void a_download_name_from_a_server_is_never_trusted() {
        for (String name : new String[] {"../a.mp3", "dir/a.mp3", ".hidden.mp3", ".erplibre-dl-0123.mp3",
            "notes.txt", "list.m3u", "a.mp3 ", "a:b.mp3", "", "á.mp3"}) {
            assertFalse(name, MediaSyncArgs.downloadName(name));
        }
        assertTrue(MediaSyncArgs.downloadName("á.mp3"));
    }

    @Test
    public void job_ids_are_16_lower_hex_and_differ() {
        SecureRandom r = new SecureRandom();
        String a = MediaSyncArgs.jobId(r);
        assertTrue(a, a.matches("[0-9a-f]{16}"));
        assertNotEquals(a, MediaSyncArgs.jobId(r));
        assertEquals(16, MediaSyncArgs.jobId(r).length());
    }
}
