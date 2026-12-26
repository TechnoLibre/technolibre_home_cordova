package ca.erplibre.home.media;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Set;

/**
 * The persisted queue of transfer jobs, in FILE under the app's files
 * directory as {"version":1,"jobs":[…],"aborts":[{server, upload}]}. It holds
 * no secret. Each change rewrites the whole file through FILE.tmp, synced,
 * then renamed over FILE, so a kill leaves either the old or the new queue.
 * load turns a RUNNING job into INTERRUPTED, since the process that ran it is
 * gone, and keeps a file that does not parse aside as FILE.bad. The pending
 * aborts are the open uploads a cancel or a clear dropped: each reserves its
 * declared size in the server's quota until mobile_abort reaches it, so they
 * outlive the jobs. Jobs keep their insertion order; next takes the first
 * runnable one. Every method is synchronized. No Android type.
 */
final class TransferQueue {

    static final String FILE = "media_transfers.json";
    static final int MAX_JOBS = 5000;

    /** add would take the queue past MAX_JOBS; nothing was added. */
    static final class QueueFull extends Exception {
        QueueFull() {
            super("queue_full");
        }
    }

    private final File dir;
    private final List<TransferJob> jobs = new ArrayList<>();
    private final List<String[]> aborts = new ArrayList<>();

    private TransferQueue(File dir) {
        this.dir = dir;
    }

    static TransferQueue load(File dir) {
        TransferQueue q = new TransferQueue(dir);
        File f = new File(dir, FILE);
        if (!f.exists()) return q;
        try {
            JSONObject o = new JSONObject(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8));
            JSONArray js = o.optJSONArray("jobs");
            for (int i = 0; js != null && i < js.length(); i++) {
                TransferJob j = TransferJob.fromJson(js.getJSONObject(i));
                if (TransferJob.RUNNING.equals(j.state)) j.state = TransferJob.INTERRUPTED;
                q.jobs.add(j);
            }
            JSONArray as = o.optJSONArray("aborts");
            for (int i = 0; as != null && i < as.length(); i++) {
                JSONObject a = as.getJSONObject(i);
                q.aborts.add(new String[] {a.getString("server"), a.getString("upload")});
            }
        } catch (IOException | JSONException e) {
            q.jobs.clear();
            q.aborts.clear();
            f.renameTo(new File(dir, FILE + ".bad"));
        }
        return q;
    }

    synchronized List<TransferJob> all() {
        return new ArrayList<>(jobs);
    }

    synchronized void add(List<TransferJob> more) throws QueueFull {
        if (jobs.size() + more.size() > MAX_JOBS) throw new QueueFull();
        jobs.addAll(more);
        save();
    }

    /** Persists j, which is one of the queue's jobs (or replaces the job of the same id). */
    synchronized void update(TransferJob j) {
        for (int i = 0; i < jobs.size(); i++) {
            if (jobs.get(i).id.equals(j.id)) {
                jobs.set(i, j);
                break;
            }
        }
        save();
    }

    synchronized TransferJob get(String jobId) {
        for (TransferJob j : jobs) if (j.id.equals(jobId)) return j;
        return null;
    }

    synchronized void remove(String jobId) {
        for (Iterator<TransferJob> it = jobs.iterator(); it.hasNext(); ) {
            if (it.next().id.equals(jobId)) it.remove();
        }
        save();
    }

    synchronized void removeBatch(String batchId) {
        for (Iterator<TransferJob> it = jobs.iterator(); it.hasNext(); ) {
            if (it.next().batchId.equals(batchId)) it.remove();
        }
        save();
    }

    /** Gives every job of the batch the folder created for it, which is no longer to create. */
    synchronized void setBatchFolder(String batchId, String relPath) {
        for (TransferJob j : jobs) {
            if (!j.batchId.equals(batchId)) continue;
            j.relPath = relPath;
            j.newAlbum = null;
        }
        save();
    }

    /** Drops the finished jobs of the batch; a failed or skipped one still naming an upload queues its abort. */
    synchronized void clearFinished(String batchId) {
        for (Iterator<TransferJob> it = jobs.iterator(); it.hasNext(); ) {
            TransferJob j = it.next();
            if (!j.batchId.equals(batchId) || !j.finished()) continue;
            if (!TransferJob.DONE.equals(j.state) && j.upload != null) addAbortLocked(j.server, j.upload);
            it.remove();
        }
        save();
    }

    /** The first runnable job, in insertion order, whose server is not blocked; null when none. */
    synchronized TransferJob next(Set<String> blockedServers, long now) {
        for (TransferJob j : jobs) {
            if (j.runnable(now) && !blockedServers.contains(j.server)) return j;
        }
        return null;
    }

    /** The earliest next check of a VERIFYING job, or Long.MAX_VALUE when there is none. */
    synchronized long nextWakeAt(long now) {
        long at = Long.MAX_VALUE;
        for (TransferJob j : jobs) {
            if (TransferJob.VERIFYING.equals(j.state)) at = Math.min(at, j.nextCheckAt);
        }
        return at;
    }

    synchronized List<TransferJob> batch(String batchId) {
        List<TransferJob> out = new ArrayList<>();
        for (TransferJob j : jobs) if (j.batchId.equals(batchId)) out.add(j);
        return out;
    }

    synchronized void addAbort(String server, String upload) {
        addAbortLocked(server, upload);
        save();
    }

    /** The pending aborts of server, as {server, upload} pairs. */
    synchronized List<String[]> aborts(String server) {
        List<String[]> out = new ArrayList<>();
        for (String[] a : aborts) if (a[0].equals(server)) out.add(a.clone());
        return out;
    }

    /** The servers that have a pending abort. */
    synchronized Set<String> abortServers() {
        Set<String> out = new java.util.HashSet<>();
        for (String[] a : aborts) out.add(a[0]);
        return out;
    }

    synchronized void dropAbort(String upload) {
        for (Iterator<String[]> it = aborts.iterator(); it.hasNext(); ) {
            if (it.next()[1].equals(upload)) it.remove();
        }
        save();
    }

    private void addAbortLocked(String server, String upload) {
        for (String[] a : aborts) if (a[1].equals(upload)) return;
        aborts.add(new String[] {server, upload});
    }

    private void save() {
        JSONObject o = new JSONObject();
        try {
            o.put("version", 1);
            JSONArray js = new JSONArray();
            for (TransferJob j : jobs) js.put(j.toJson());
            o.put("jobs", js);
            JSONArray as = new JSONArray();
            for (String[] a : aborts) as.put(new JSONObject().put("server", a[0]).put("upload", a[1]));
            o.put("aborts", as);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        File tmp = new File(dir, FILE + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(o.toString().getBytes(StandardCharsets.UTF_8));
            out.flush();
            out.getFD().sync();
        } catch (IOException e) {
            tmp.delete();
            return;
        }
        if (!tmp.renameTo(new File(dir, FILE))) tmp.delete();
    }
}
