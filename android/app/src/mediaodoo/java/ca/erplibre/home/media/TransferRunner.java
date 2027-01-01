package ca.erplibre.home.media;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Runs the persisted transfer queue one job at a time, in insertion order:
 * one file at a time keeps the phone's radio, disk and the server's worker
 * to a single stream. A job whose server has no key in TransferKeys stops
 * at key_needed ("missing") without a request; an outcome that blocks its
 * server (a refused key, a full quota or server, a route that does not
 * answer) parks that server for the rest of the run, so its other jobs
 * wait while the other servers go on. A job reads running while it runs
 * and is persisted at each confirmed offset, so a killed process resumes
 * from the queue (load turns running into interrupted).
 *
 * pause, cancel and stopAll may run on other threads while a job runs:
 * they flag the job, which the engines read between requests, and stopAll
 * also cancels the request in flight and persists its state at once. An
 * outcome is applied only to a job still running under the queue's lock,
 * so a late outcome never overwrites a time_limit. Cancelled uploads leave
 * their mobile_abort queued in the queue; the queued aborts of a server are
 * sent before its jobs run and when the queue goes idle.
 *
 * Events, by name: transferProgress (at most every PROGRESS_MS per job,
 * plus one at each state change; an album id means something only with
 * its server, which goes along), transferState, keyNeeded {server,
 * reason: missing or refused}, batchDone once the last job of a batch has
 * finished (then the parts no queued job names are swept), and hashed.
 */
final class TransferRunner {

    static final long PROGRESS_MS = 250L;

    /** How a run ended: whether a job waits for the network, and when a verifying job is due. */
    static final class Idle {
        final boolean waitingNetwork;
        final long wakeAt;

        Idle(boolean waitingNetwork, long wakeAt) {
            this.waitingNetwork = waitingNetwork;
            this.wakeAt = wakeAt;
        }
    }

    /** The stops that wait for the person, in the order a notice names them. */
    static final String[] PERSON_STOPS = {TransferJob.KEY_NEEDED, TransferJob.QUOTA_EXCEEDED,
        TransferJob.SERVER_FULL, TransferJob.TIME_LIMIT, TransferJob.NO_SPACE, TransferJob.DENIED,
        TransferJob.WAITING_NETWORK};

    private static final String STOP_PAUSE = "pause";
    private static final String STOP_CANCEL = "cancel";

    private final TransferQueue q;
    private final ChunkUploader up;
    private final RangeDownloader down;
    private final TransferEnv env;
    /** The servers parked for this process, each with the state that parked it. */
    private final Map<String, String> blocked = new HashMap<>();
    private final Set<String> keyNeededSent = new HashSet<>();
    private final Map<String, String> stopRequests = new HashMap<>();
    private final Map<String, Long> lastProgress = new HashMap<>();
    private final Set<String> newStops = new HashSet<>();
    private final Set<String> heldAtMark = new HashSet<>();
    private volatile String stopAllState;
    private volatile TransferJob running;

    TransferRunner(TransferQueue q, ChunkUploader up, RangeDownloader down, TransferEnv env) {
        this.q = q;
        this.up = up;
        this.down = down;
        this.env = env;
    }

    TransferQueue queue() {
        return q;
    }

    synchronized Set<String> blocked() {
        return new HashSet<>(blocked.keySet());
    }

    /** The batch of the job running now, or null. */
    String runningBatch() {
        TransferJob r = running;
        return r == null ? null : r.batchId;
    }

    /** Clears a stopAll, so that the next run goes on. */
    void clearStop() {
        stopAllState = null;
    }

    Idle runUntilIdle() {
        flushAborts();
        while (stopAllState == null) {
            TransferJob j = q.next(blocked(), env.nowMs());
            if (j == null) break;
            runOne(j);
        }
        flushAborts();
        boolean waiting = false;
        for (TransferJob j : q.all()) {
            if (TransferJob.WAITING_NETWORK.equals(j.state)) waiting = true;
        }
        return new Idle(waiting, q.nextWakeAt(env.nowMs()));
    }

    private void runOne(TransferJob j) {
        TransferKeys.Key k = TransferKeys.get(j.server);
        if (k == null) {
            finishRun(j, Outcome.of(TransferJob.KEY_NEEDED, "missing"), true);
            return;
        }
        if (!env.networkOk(k.allowMetered)) {
            synchronized (q) {
                j.state = TransferJob.WAITING_NETWORK;
                j.updatedAt = env.nowMs();
                q.update(j);
            }
            noteStop(j.state);
            stateEvent(j);
            return;
        }
        synchronized (q) {
            j.state = TransferJob.RUNNING;
            j.reason = null;
            j.updatedAt = env.nowMs();
            q.update(j);
        }
        running = j;
        stateEvent(j);
        Outcome o;
        try {
            o = TransferJob.UP.equals(j.direction) ? upload(k, j) : download(k, j);
        } finally {
            running = null;
        }
        finishRun(j, o, false);
    }

    private Outcome upload(TransferKeys.Key k, final TransferJob j) {
        FileSource src;
        try {
            src = env.source(j);
        } catch (SecurityException e) {
            return Outcome.of(TransferJob.DENIED, "denied");
        } catch (IOException e) {
            if (j.upload != null && !up.abort(k, j.upload)) q.addAbort(j.server, j.upload);
            j.upload = null;
            return Outcome.of(TransferJob.FAILED, "gone");
        }
        return up.upload(k, j, src, gate(), new ChunkUploader.Listener() {
            @Override
            public void confirmed(TransferJob x) {
                persistProgress(x);
            }

            @Override
            public void hashed(TransferJob x) {
                q.update(x);
                JSONObject d = new JSONObject();
                put(d, "localAlbumId", x.localAlbumId);
                put(d, "name", x.name);
                put(d, "uri", x.uri);
                put(d, "size", x.size);
                put(d, "mtime", x.mtime);
                put(d, "sha256", x.sha256);
                env.event("hashed", d);
            }

            @Override
            public void abortLeft(TransferJob x, String upload) {
                q.addAbort(x.server, upload);
            }
        });
    }

    private Outcome download(TransferKeys.Key k, TransferJob j) {
        TransferEnv.Target t;
        try {
            t = env.target(j);
        } catch (SecurityException e) {
            return Outcome.of(TransferJob.DENIED, "denied");
        } catch (PartSink.Conflict e) {
            return Outcome.of(TransferJob.SKIPPED, "conflict");
        } catch (FileNotFoundException e) {
            return Outcome.of(TransferJob.FAILED, "gone");
        } catch (IOException e) {
            return Outcome.of(TransferJob.FAILED, "write_failed");
        }
        if (j.newAlbum != null) {
            q.setBatchFolder(j.batchId, t.relPath);
        } else if (j.relPath == null || !j.relPath.equals(t.relPath)) {
            j.relPath = t.relPath;
        }
        q.update(j);
        return down.download(k, j, t.sink, gate(), this::persistProgress);
    }

    private Gate gate() {
        return new Gate() {
            @Override
            public boolean networkOk(boolean allowMetered) {
                return env.networkOk(allowMetered);
            }

            @Override
            public boolean stopped(String jobId) {
                if (stopAllState != null) return true;
                synchronized (TransferRunner.this) {
                    return stopRequests.containsKey(jobId);
                }
            }
        };
    }

    /** Applies o to j, when j still runs (or did not start: notRun); then the events and the batch's end. */
    private void finishRun(TransferJob j, Outcome o, boolean notRun) {
        String stop;
        synchronized (this) {
            stop = stopRequests.remove(j.id);
        }
        if (STOP_CANCEL.equals(stop)) {
            dropJob(j);
            return;
        }
        synchronized (q) {
            if (!notRun && !TransferJob.RUNNING.equals(j.state)) {
                q.update(j);
                return;
            }
            String state = o.state;
            if (STOP_PAUSE.equals(stop) && TransferJob.PAUSED.equals(state)) state = TransferJob.PAUSED;
            j.state = state;
            j.reason = o.reason;
            if (o.trackId > 0) j.trackId = o.trackId;
            String saved = o.extra.optString("savedName", null);
            if (saved != null) j.savedName = saved;
            JSONObject extra = Outcome.whitelist(o.extra);
            j.extra = extra.length() > 0 ? extra.toString() : null;
            j.updatedAt = env.nowMs();
            q.update(j);
        }
        noteStop(j.state);
        if (o.blocksServer()) {
            boolean tell;
            synchronized (this) {
                blocked.put(j.server, o.state);
                tell = TransferJob.KEY_NEEDED.equals(o.state) && keyNeededSent.add(j.server);
            }
            if (tell) {
                JSONObject d = new JSONObject();
                put(d, "server", j.server);
                put(d, "reason", "missing".equals(o.reason) ? "missing" : "refused");
                env.event("keyNeeded", d);
            }
        }
        stateEvent(j);
        progressEvent(j);
        if (j.finished()) batchEnd(j);
    }

    private synchronized void noteStop(String state) {
        for (String s : PERSON_STOPS) {
            if (s.equals(state)) newStops.add(state);
        }
    }

    /** Starts a record of the stops: the ones jobs hold now are not new. */
    void markStops() {
        Set<String> held = new HashSet<>();
        for (TransferJob j : q.all()) held.add(j.state);
        synchronized (this) {
            newStops.clear();
            heldAtMark.clear();
            heldAtMark.addAll(held);
        }
    }

    /**
     * The first of PERSON_STOPS that a job reached since markStops, that a
     * job still holds and that none held at the mark, or null; the record
     * is cleared. A stop left from an earlier run is not named again, so a
     * service started for nothing new posts no notice.
     */
    String takeNewStop() {
        Set<String> reached;
        synchronized (this) {
            reached = new HashSet<>(newStops);
            reached.removeAll(heldAtMark);
            newStops.clear();
        }
        Set<String> held = new HashSet<>();
        for (TransferJob j : q.all()) held.add(j.state);
        for (String s : PERSON_STOPS) {
            if (reached.contains(s) && held.contains(s)) return s;
        }
        return null;
    }

    /**
     * Whether a run has something to do: a job runnable now on a server not
     * blocked, a verifying job due within withinMs, or a queued abort whose
     * server has a key.
     */
    boolean hasWork(long withinMs) {
        long now = env.nowMs();
        if (q.next(blocked(), now) != null) return true;
        long wake = q.nextWakeAt(now);
        if (wake != Long.MAX_VALUE && wake - now <= withinMs) return true;
        for (String server : q.abortServers()) {
            if (TransferKeys.get(server) != null) return true;
        }
        return false;
    }

    private void batchEnd(TransferJob j) {
        List<TransferJob> batch = q.batch(j.batchId);
        int done = 0;
        int skipped = 0;
        int failed = 0;
        for (TransferJob b : batch) {
            if (!b.finished()) return;
            if (TransferJob.DONE.equals(b.state)) done++;
            else if (TransferJob.SKIPPED.equals(b.state)) skipped++;
            else failed++;
        }
        JSONObject d = new JSONObject();
        put(d, "batchId", j.batchId);
        put(d, "direction", j.direction);
        put(d, "server", j.server);
        put(d, "albumId", j.albumId);
        put(d, "done", done);
        put(d, "skipped", skipped);
        put(d, "failed", failed);
        env.event("batchDone", d);
        if (TransferJob.DOWN.equals(j.direction)) env.sweep(j, liveIds());
    }

    /**
     * The ids of every job still in the queue, finished or not: a failed
     * download keeps its part for a retry, so a part is swept only once its
     * job was cancelled or cleared.
     */
    private Set<String> liveIds() {
        Set<String> live = new HashSet<>();
        for (TransferJob x : q.all()) live.add(x.id);
        return live;
    }

    /** Removes a cancelled job: its open upload is queued for mobile_abort, the part of a download not done deleted. */
    private void dropJob(TransferJob j) {
        if (j.upload != null) q.addAbort(j.server, j.upload);
        if (TransferJob.DOWN.equals(j.direction) && !TransferJob.DONE.equals(j.state)) env.dropPart(j);
        q.remove(j.id);
    }

    /** Removes the finished jobs of batchId; the part a download not done kept is deleted with its job. */
    void clearFinished(String batchId) {
        List<TransferJob> parts = new ArrayList<>();
        synchronized (q) {
            for (TransferJob j : q.batch(batchId)) {
                if (j.finished() && TransferJob.DOWN.equals(j.direction) && !TransferJob.DONE.equals(j.state)) {
                    parts.add(j);
                }
            }
            q.clearFinished(batchId);
        }
        for (TransferJob j : parts) env.dropPart(j);
    }

    private void persistProgress(TransferJob j) {
        q.update(j);
        long now = env.nowMs();
        Long last;
        synchronized (this) {
            last = lastProgress.get(j.id);
            if (last != null && now - last < PROGRESS_MS) return;
            lastProgress.put(j.id, now);
        }
        progressEvent(j);
    }

    private void progressEvent(TransferJob j) {
        List<TransferJob> batch = q.batch(j.batchId);
        int finished = 0;
        for (TransferJob b : batch) if (b.finished()) finished++;
        JSONObject d = new JSONObject();
        put(d, "jobId", j.id);
        put(d, "batchId", j.batchId);
        put(d, "server", j.server);
        put(d, "albumId", j.albumId);
        put(d, "state", j.state);
        put(d, "name", j.name);
        put(d, "confirmed", j.confirmed);
        put(d, "size", j.size);
        put(d, "done", finished);
        put(d, "total", batch.size());
        env.event("transferProgress", d);
    }

    private void stateEvent(TransferJob j) {
        JSONObject d = new JSONObject();
        put(d, "jobId", j.id);
        put(d, "batchId", j.batchId);
        put(d, "albumId", j.albumId);
        put(d, "localAlbumId", j.localAlbumId);
        put(d, "direction", j.direction);
        put(d, "state", j.state);
        put(d, "reason", j.reason);
        put(d, "trackId", j.trackId);
        put(d, "savedName", j.savedName);
        put(d, "relPath", j.relPath);
        JSONObject extra = null;
        if (j.extra != null) {
            try {
                extra = new JSONObject(j.extra);
            } catch (JSONException e) {
                extra = null;
            }
        }
        put(d, "extra", extra);
        env.event("transferState", d);
    }

    /** Sends the queued aborts of every server that has a key; an abort that fails stays queued. */
    private void flushAborts() {
        Set<String> servers = new HashSet<>();
        for (TransferJob j : q.all()) servers.add(j.server);
        servers.addAll(q.abortServers());
        for (String server : servers) {
            TransferKeys.Key k = TransferKeys.get(server);
            if (k == null) continue;
            for (String[] a : q.aborts(server)) {
                if (stopAllState != null) return;
                if (!up.abort(k, a[1])) break;
                q.dropAbort(a[1]);
            }
        }
    }

    // ---- controls, from any thread ---------------------------------------

    /**
     * The key of server changed: a block by a refused or missing key is
     * lifted and its key_needed jobs queue again. A block by a full quota,
     * a full server or a route stays until retry, so that handing the same
     * key on each return to the app does not ask the server again.
     */
    void unblock(String server) {
        synchronized (this) {
            if (TransferJob.KEY_NEEDED.equals(blocked.get(server))) blocked.remove(server);
            keyNeededSent.remove(server);
        }
        clearStop();
        requeue(server, null, true, false);
    }

    void pause(String batchId) {
        TransferJob r = running;
        synchronized (q) {
            for (TransferJob j : q.all()) {
                if (batchId != null && !batchId.equals(j.batchId)) continue;
                if (j == r || j.finished()) continue;
                if (TransferJob.VERIFYING.equals(j.state)) continue;
                j.state = TransferJob.PAUSED;
                q.update(j);
            }
        }
        if (r != null && (batchId == null || batchId.equals(r.batchId))) {
            synchronized (this) {
                stopRequests.put(r.id, STOP_PAUSE);
            }
        }
    }

    /**
     * Queues again the jobs of server (null: all) and batchId (null: all).
     * Automatic: interrupted, time_limit, waiting_network, and key_needed
     * of a server whose key is in memory. Otherwise paused, no_space and
     * denied too.
     */
    void resume(String server, String batchId, boolean automatic) {
        clearStop();
        requeue(server, batchId, automatic, false);
    }

    /** resume, plus the failures a retry may cure, with their server blocks lifted. */
    void retry(String batchId) {
        clearStop();
        Set<String> servers = new HashSet<>();
        for (TransferJob j : q.batch(batchId)) servers.add(j.server);
        synchronized (this) {
            blocked.keySet().removeAll(servers);
            keyNeededSent.removeAll(servers);
        }
        requeue(null, batchId, false, true);
    }

    /** Requeues the jobs waiting for the network. */
    void networkBack() {
        synchronized (q) {
            for (TransferJob j : q.all()) {
                if (!TransferJob.WAITING_NETWORK.equals(j.state)) continue;
                j.state = TransferJob.QUEUED;
                q.update(j);
            }
        }
    }

    private void requeue(String server, String batchId, boolean automatic, boolean retry) {
        synchronized (q) {
            for (TransferJob j : q.all()) {
                if (server != null && !server.equals(j.server)) continue;
                if (batchId != null && !batchId.equals(j.batchId)) continue;
                if (!requeues(j, automatic, retry)) continue;
                j.state = TransferJob.QUEUED;
                j.reason = null;
                j.attempts = 0;
                if (retry) j.extra = null;
                q.update(j);
            }
        }
    }

    private static boolean requeues(TransferJob j, boolean automatic, boolean retry) {
        String s = j.state;
        if (TransferJob.INTERRUPTED.equals(s) || TransferJob.TIME_LIMIT.equals(s)
            || TransferJob.WAITING_NETWORK.equals(s)) {
            return true;
        }
        if (TransferJob.KEY_NEEDED.equals(s)) return TransferKeys.get(j.server) != null;
        if (automatic) return false;
        if (TransferJob.PAUSED.equals(s) || TransferJob.NO_SPACE.equals(s) || TransferJob.DENIED.equals(s)) return true;
        if (!retry) return false;
        if (TransferJob.QUOTA_EXCEEDED.equals(s) || TransferJob.SERVER_FULL.equals(s)) return true;
        return TransferJob.FAILED.equals(s) && ("unreachable".equals(j.reason) || "no_route".equals(j.reason)
            || "database_mismatch".equals(j.reason) || "http_refused".equals(j.reason));
    }

    /** Removes jobId, or every job of batchId; a running one stops at its next request. */
    void cancel(String batchId, String jobId) {
        TransferJob r = running;
        for (TransferJob j : q.all()) {
            boolean match = jobId != null ? jobId.equals(j.id) : batchId == null || batchId.equals(j.batchId);
            if (!match) continue;
            if (j == r) {
                synchronized (this) {
                    stopRequests.put(j.id, STOP_CANCEL);
                }
                up.cancel();
                down.cancel();
                continue;
            }
            dropJob(j);
        }
    }

    /**
     * Stops every unfinished job with state (time_limit when Android's
     * limit ends the service): the request in flight is cancelled and the
     * state persisted at once, without waiting for the worker.
     */
    void stopAll(String state) {
        stopAllState = state;
        synchronized (q) {
            for (TransferJob j : q.all()) {
                if (j.finished() || TransferJob.VERIFYING.equals(j.state)) continue;
                j.state = state;
                j.updatedAt = env.nowMs();
                q.update(j);
            }
        }
        up.cancel();
        down.cancel();
    }

    private static void put(JSONObject o, String key, Object value) {
        try {
            o.put(key, value == null ? JSONObject.NULL : value);
        } catch (JSONException ignored) {
            // a plain value always goes in
        }
    }
}
