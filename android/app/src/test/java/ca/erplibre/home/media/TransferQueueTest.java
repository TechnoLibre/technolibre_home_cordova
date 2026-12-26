package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;

/** The persisted queue: atomic writes, a kill turns running into interrupted, per-server picking. */
public class TransferQueueTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    static TransferJob job(String id, String batch, String server, String state) {
        TransferJob j = new TransferJob(id, batch, TransferJob.UP, server, 3L);
        j.name = id + ".mp3";
        j.state = state;
        return j;
    }

    @Test
    public void load_turns_running_into_interrupted() throws Exception {
        File dir = tmp.newFolder();
        TransferQueue q = TransferQueue.load(dir);
        TransferJob j = job("a", "b1", "s1", TransferJob.RUNNING);
        j.confirmed = 4_194_304L;
        q.add(Collections.singletonList(j));
        TransferJob back = TransferQueue.load(dir).all().get(0);
        assertEquals(TransferJob.INTERRUPTED, back.state);
        assertEquals(4_194_304L, back.confirmed);
    }

    @Test
    public void writes_go_through_a_temp_file() throws Exception {
        File dir = tmp.newFolder();
        Files.write(new File(dir, TransferQueue.FILE + ".tmp").toPath(), "garbage".getBytes(StandardCharsets.UTF_8));
        TransferQueue q = TransferQueue.load(dir);
        TransferJob j = job("a", "b1", "s1", TransferJob.QUEUED);
        q.add(Collections.singletonList(j));
        j.confirmed = 5;
        q.update(j);
        assertEquals(new HashSet<>(Collections.singletonList(TransferQueue.FILE)),
            new HashSet<>(Arrays.asList(dir.list())));
        assertEquals(5L, TransferQueue.load(dir).all().get(0).confirmed);
    }

    @Test
    public void a_corrupt_file_loads_empty_and_is_kept_aside() throws Exception {
        File dir = tmp.newFolder();
        Files.write(new File(dir, TransferQueue.FILE).toPath(), "{not json".getBytes(StandardCharsets.UTF_8));
        TransferQueue q = TransferQueue.load(dir);
        assertTrue(q.all().isEmpty());
        assertTrue(new File(dir, TransferQueue.FILE + ".bad").exists());
    }

    @Test
    public void next_skips_blocked_servers_and_finished_jobs() throws Exception {
        TransferQueue q = TransferQueue.load(tmp.newFolder());
        q.add(Arrays.asList(job("A", "b1", "s1", TransferJob.QUEUED), job("B", "b2", "s2", TransferJob.INTERRUPTED),
            job("C", "b1", "s1", TransferJob.DONE)));
        assertEquals("B", q.next(new HashSet<>(Collections.singletonList("s1")), 0).id);
        assertEquals("A", q.next(Collections.<String>emptySet(), 0).id);
    }

    @Test
    public void a_verifying_job_is_due_only_after_its_check_time() throws Exception {
        TransferQueue q = TransferQueue.load(tmp.newFolder());
        TransferJob j = job("A", "b1", "s1", TransferJob.VERIFYING);
        j.nextCheckAt = 1000;
        q.add(Collections.singletonList(j));
        assertNull(q.next(Collections.<String>emptySet(), 999));
        assertEquals("A", q.next(Collections.<String>emptySet(), 1000).id);
    }

    @Test
    public void add_beyond_max_jobs_throws_queue_full() throws Exception {
        TransferQueue q = TransferQueue.load(tmp.newFolder());
        List<TransferJob> many = new ArrayList<>();
        for (int i = 0; i < TransferQueue.MAX_JOBS; i++) many.add(job("j" + i, "b1", "s1", TransferJob.QUEUED));
        q.add(many);
        try {
            q.add(Collections.singletonList(job("x", "b2", "s1", TransferJob.QUEUED)));
            fail();
        } catch (TransferQueue.QueueFull expected) {
            assertEquals(TransferQueue.MAX_JOBS, q.all().size());
        }
    }

    @Test
    public void set_batch_folder_updates_every_job_of_the_batch() throws Exception {
        TransferQueue q = TransferQueue.load(tmp.newFolder());
        TransferJob a = job("A", "b1", "s1", TransferJob.QUEUED);
        TransferJob b = job("B", "b1", "s1", TransferJob.QUEUED);
        TransferJob c = job("C", "b2", "s1", TransferJob.QUEUED);
        a.newAlbum = "Live";
        b.newAlbum = "Live";
        c.newAlbum = "Other";
        q.add(Arrays.asList(a, b, c));
        q.setBatchFolder("b1", "Live (2)");
        for (TransferJob j : q.batch("b1")) {
            assertEquals("Live (2)", j.relPath);
            assertNull(j.newAlbum);
        }
        assertEquals("Other", q.batch("b2").get(0).newAlbum);
    }

    @Test
    public void clear_finished_keeps_other_batches_and_unfinished_jobs() throws Exception {
        TransferQueue q = TransferQueue.load(tmp.newFolder());
        q.add(Arrays.asList(job("A", "b1", "s1", TransferJob.DONE), job("B", "b1", "s1", TransferJob.QUEUED),
            job("C", "b2", "s1", TransferJob.DONE)));
        q.clearFinished("b1");
        List<String> ids = new ArrayList<>();
        for (TransferJob j : q.all()) ids.add(j.id);
        assertEquals(Arrays.asList("B", "C"), ids);
    }

    @Test
    public void clear_finished_queues_the_abort_of_a_failed_open_upload() throws Exception {
        TransferQueue q = TransferQueue.load(tmp.newFolder());
        TransferJob f = job("A", "b1", "s1", TransferJob.FAILED);
        f.upload = "u9";
        q.add(Collections.singletonList(f));
        q.clearFinished("b1");
        assertEquals("u9", q.aborts("s1").get(0)[1]);
    }

    @Test
    public void aborts_survive_a_reload_and_are_per_server() throws Exception {
        File dir = tmp.newFolder();
        TransferQueue q = TransferQueue.load(dir);
        q.addAbort("s1", "u1");
        q.addAbort("s2", "u2");
        q.addAbort("s1", "u1");
        TransferQueue back = TransferQueue.load(dir);
        assertEquals(1, back.aborts("s1").size());
        assertEquals("u1", back.aborts("s1").get(0)[1]);
        assertEquals("u2", back.aborts("s2").get(0)[1]);
        back.dropAbort("u1");
        assertTrue(TransferQueue.load(dir).aborts("s1").isEmpty());
    }

    @Test
    public void next_wake_is_the_earliest_verifying_check() throws Exception {
        TransferQueue q = TransferQueue.load(tmp.newFolder());
        assertEquals(Long.MAX_VALUE, q.nextWakeAt(0));
        TransferJob a = job("A", "b1", "s1", TransferJob.VERIFYING);
        a.nextCheckAt = 5000;
        TransferJob b = job("B", "b1", "s1", TransferJob.VERIFYING);
        b.nextCheckAt = 3000;
        q.add(Arrays.asList(a, b, job("C", "b1", "s1", TransferJob.QUEUED)));
        assertEquals(3000L, q.nextWakeAt(0));
    }

    @Test
    public void remove_and_remove_batch() throws Exception {
        TransferQueue q = TransferQueue.load(tmp.newFolder());
        q.add(Arrays.asList(job("A", "b1", "s1", TransferJob.QUEUED), job("B", "b1", "s1", TransferJob.QUEUED),
            job("C", "b2", "s1", TransferJob.QUEUED)));
        q.remove("A");
        assertEquals(2, q.all().size());
        q.removeBatch("b1");
        assertEquals("C", q.all().get(0).id);
    }
}
