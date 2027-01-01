package ca.erplibre.home.media;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;

import ca.erplibre.home.BuildConfig;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The bridge between JavaScript and the transfers with Odoo
 * (MediaTransfers and the foreground service it starts).
 *
 * JavaScript may name only: library URIs the library may read now
 * (MediaLibraryPlugin.readAllowed) for an upload or a hash, a tree held
 * with read and write (MediaImportPlugin.writeTrees) for a download, with
 * an album's relPath or a new album's name ImportNames.folderName accepts,
 * download files whose name, size and SHA-256 MediaSyncArgs accepts, and a
 * document of a held write tree that is a media file for deleteLocal.
 * Anything else is refused before a job exists.
 *
 * setServer hands a server's pairing key to TransferKeys, in memory only:
 * it is never written to a file, a preference, a log or a job, so a killed
 * process loses it and the app hands it again. Its shape is checked first
 * (MediaSyncArgs.serverKey), so a key can never be filed under another
 * server.
 *
 * Rejections: removed (a -PnoMediaOdoo build, every method but available),
 * invalid_arguments, uri_not_allowed, folder_invalid, queue_full, failed.
 * Events: transferProgress, transferState, keyNeeded (retained until a
 * listener takes it), batchDone, hashed, and hashProgress at most every
 * 250 ms per file. Queue calls run on one worker thread, hashes on another.
 */
@CapacitorPlugin(name = "MediaSync")
public class MediaSyncPlugin extends Plugin {

    private static final long HASH_PROGRESS_MS = 250L;

    private final ExecutorService queue = Executors.newSingleThreadExecutor();
    private final ExecutorService hashing = Executors.newSingleThreadExecutor();
    private final Map<String, AtomicBoolean> hashes = new ConcurrentHashMap<>();
    private final SecureRandom random = new SecureRandom();

    @Override
    public void load() {
        if (!(BuildConfig.MEDIA_ODOO && MediaTransfers.AVAILABLE)) return;
        MediaTransfers.setEvents(this::forward);
    }

    @Override
    protected void handleOnDestroy() {
        if (BuildConfig.MEDIA_ODOO && MediaTransfers.AVAILABLE) MediaTransfers.setEvents(null);
        for (AtomicBoolean c : hashes.values()) c.set(true);
        hashing.shutdown();
        queue.shutdown();
        super.handleOnDestroy();
    }

    private void forward(String name, JSONObject data) {
        try {
            notifyListeners(name, JSObject.fromJSONObject(data), "keyNeeded".equals(name));
        } catch (JSONException ignored) {
            // the runner's events are plain JSON
        }
    }

    /** Whether this build lacks the transfers: the call is rejected with removed. */
    private boolean removed(PluginCall call) {
        if (BuildConfig.MEDIA_ODOO && MediaTransfers.AVAILABLE) return false;
        call.reject("removed", "removed");
        return true;
    }

    @PluginMethod
    public void available(PluginCall call) {
        JSObject answer = new JSObject();
        answer.put("available", BuildConfig.MEDIA_ODOO && MediaTransfers.AVAILABLE);
        call.resolve(answer);
    }

    /** {strings}: the service's texts, kept for a service running without the WebView. */
    @PluginMethod
    public void setStrings(PluginCall call) {
        if (removed(call)) return;
        JSObject o = call.getObject("strings");
        if (o == null) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        Map<String, String> strings = new HashMap<>();
        for (Iterator<String> it = o.keys(); it.hasNext(); ) {
            String k = it.next();
            Object v = o.opt(k);
            if (v instanceof String) strings.put(k, (String) v);
        }
        run(call, () -> {
            MediaTransfers.setStrings(getContext(), strings);
            call.resolve();
        });
    }

    /** A server's key, in memory only; its key_needed jobs may run again. */
    @PluginMethod
    public void setServer(PluginCall call) {
        if (removed(call)) return;
        String server = call.getString("server");
        String url = call.getString("url");
        String username = call.getString("username");
        String db = call.getString("db");
        String key = call.getString("key");
        String device = call.getString("deviceUuid");
        Long uid = call.getLong("uid");
        if (uid == null || key == null || key.isEmpty() || device == null || device.isEmpty()
            || !MediaSyncArgs.serverKey(server, url, username, db, uid)) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        boolean allowHttp = Boolean.TRUE.equals(call.getBoolean("allowHttp", false));
        boolean allowMetered = Boolean.TRUE.equals(call.getBoolean("allowMetered", false));
        TransferKeys.put(new TransferKeys.Key(server, url, db, key, device, uid, allowHttp, allowMetered));
        run(call, () -> {
            MediaTransfers.keyChanged(getContext(), server);
            call.resolve();
        });
    }

    /** Drops a server's key from memory. */
    @PluginMethod
    public void forgetServer(PluginCall call) {
        if (removed(call)) return;
        String server = call.getString("server");
        if (server == null) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        TransferKeys.drop(server);
        call.resolve();
    }

    /** {batchId, server, albumId, albumName, localAlbumId, files}: one job per file, in order. */
    @PluginMethod
    public void enqueueUpload(PluginCall call) {
        if (removed(call)) return;
        String batch = call.getString("batchId");
        String server = call.getString("server");
        Long albumId = call.getLong("albumId");
        String localAlbumId = call.getString("localAlbumId");
        JSONArray files = call.getArray("files");
        if (batch == null || batch.isEmpty() || server == null || albumId == null || albumId <= 0
            || localAlbumId == null || files == null || files.length() == 0) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        MediaUris.Allowed allowed = MediaLibraryPlugin.readAllowed(getContext());
        List<TransferJob> jobs = new ArrayList<>();
        for (int i = 0; i < files.length(); i++) {
            JSONObject f = files.optJSONObject(i);
            String uri = f == null ? null : str(f, "uri");
            String name = f == null ? null : str(f, "name");
            String sha = f == null ? null : str(f, "sha256");
            if (uri == null || name == null || name.isEmpty() || (sha != null && !MediaSyncArgs.sha256(sha))) {
                call.reject("invalid_arguments", "invalid_arguments");
                return;
            }
            if (!allowed.item(uri)) {
                call.reject(MediaUris.NOT_ALLOWED, MediaUris.NOT_ALLOWED);
                return;
            }
            TransferJob j = new TransferJob(MediaSyncArgs.jobId(random), batch, TransferJob.UP, server, albumId);
            j.albumName = call.getString("albumName");
            j.localAlbumId = localAlbumId;
            j.uri = uri;
            j.name = name;
            j.size = f.isNull("size") ? -1L : f.optLong("size", -1L);
            j.mtime = f.optLong("mtime", 0L);
            j.sha256 = sha;
            JSONObject meta = f.optJSONObject("meta");
            j.meta = meta == null ? null : meta.toString();
            jobs.add(j);
        }
        enqueue(call, jobs);
    }

    /** {batchId, server, albumId, albumName, rootUri, folder: {relPath} | {newAlbum}, files}. */
    @PluginMethod
    public void enqueueDownload(PluginCall call) {
        if (removed(call)) return;
        String batch = call.getString("batchId");
        String server = call.getString("server");
        Long albumId = call.getLong("albumId");
        String rootUri = call.getString("rootUri");
        JSObject folder = call.getObject("folder");
        JSONArray files = call.getArray("files");
        if (batch == null || batch.isEmpty() || server == null || albumId == null || albumId <= 0 || rootUri == null
            || folder == null || files == null || files.length() == 0) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        String relPath = MediaImportPlugin.stringOf(folder, "relPath");
        String newAlbum = MediaImportPlugin.stringOf(folder, "newAlbum");
        if ((relPath == null) == (newAlbum == null)) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        if (!MediaImportPlugin.writeTrees(getContext()).tree(rootUri)) {
            call.reject(MediaUris.NOT_ALLOWED, MediaUris.NOT_ALLOWED);
            return;
        }
        String album = null;
        if (newAlbum != null) {
            album = ImportNames.folderName(newAlbum);
            if (album == null) {
                call.reject("folder_invalid", "folder_invalid");
                return;
            }
        }
        List<TransferJob> jobs = new ArrayList<>();
        for (int i = 0; i < files.length(); i++) {
            JSONObject f = files.optJSONObject(i);
            long trackId = f == null ? 0L : f.optLong("trackId", 0L);
            long size = f == null ? -1L : f.optLong("size", -1L);
            String sha = f == null ? null : str(f, "sha256");
            String name = f == null ? null : str(f, "name");
            if (!MediaSyncArgs.downloadFile(trackId, size, sha, name)) {
                call.reject("invalid_arguments", "invalid_arguments");
                return;
            }
            TransferJob j = new TransferJob(MediaSyncArgs.jobId(random), batch, TransferJob.DOWN, server, albumId);
            j.albumName = call.getString("albumName");
            j.rootUri = rootUri;
            j.relPath = relPath;
            j.newAlbum = album;
            j.trackId = trackId;
            j.size = size;
            j.sha256 = sha;
            j.name = name;
            jobs.add(j);
        }
        enqueue(call, jobs);
    }

    /** Queues jobs on the worker and answers {jobIds, started}; started is false when Android refused the service now. */
    private void enqueue(PluginCall call, List<TransferJob> jobs) {
        run(call, () -> {
            boolean started;
            try {
                started = MediaTransfers.enqueue(getContext(), jobs);
            } catch (TransferQueue.QueueFull e) {
                call.reject("queue_full", "queue_full");
                return;
            }
            JSArray ids = new JSArray();
            for (TransferJob j : jobs) ids.put(j.id);
            JSObject answer = new JSObject();
            answer.put("jobIds", ids);
            answer.put("started", started);
            call.resolve(answer);
        });
    }

    /** {batchId?}: the jobs of that batch, or all, as TransferJobInfo. */
    @PluginMethod
    public void jobs(PluginCall call) {
        if (removed(call)) return;
        String batch = call.getString("batchId");
        run(call, () -> {
            JSArray out = new JSArray();
            for (TransferJob j : MediaTransfers.jobs(getContext())) {
                if (batch != null && !batch.equals(j.batchId)) continue;
                out.put(info(j));
            }
            JSObject answer = new JSObject();
            answer.put("jobs", out);
            call.resolve(answer);
        });
    }

    @PluginMethod
    public void pause(PluginCall call) {
        if (removed(call)) return;
        String batch = call.getString("batchId");
        run(call, () -> {
            MediaTransfers.pause(getContext(), batch);
            call.resolve();
        });
    }

    /** {server?, batchId?, automatic?}: see TransferRunner.resume. */
    @PluginMethod
    public void resume(PluginCall call) {
        if (removed(call)) return;
        String server = call.getString("server");
        String batch = call.getString("batchId");
        boolean automatic = Boolean.TRUE.equals(call.getBoolean("automatic", false));
        run(call, () -> {
            MediaTransfers.resume(getContext(), server, batch, automatic);
            call.resolve();
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        if (removed(call)) return;
        String batch = call.getString("batchId");
        String job = call.getString("jobId");
        run(call, () -> {
            MediaTransfers.cancel(getContext(), batch, job);
            call.resolve();
        });
    }

    @PluginMethod
    public void retry(PluginCall call) {
        if (removed(call)) return;
        String batch = call.getString("batchId");
        if (batch == null) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        run(call, () -> {
            MediaTransfers.retry(getContext(), batch);
            call.resolve();
        });
    }

    @PluginMethod
    public void clearFinished(PluginCall call) {
        if (removed(call)) return;
        String batch = call.getString("batchId");
        if (batch == null) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        run(call, () -> {
            MediaTransfers.clearFinished(getContext(), batch);
            call.resolve();
        });
    }

    /** {jobIds}: finished jobs JavaScript has reconciled (rescan, link, hash). */
    @PluginMethod
    public void markProcessed(PluginCall call) {
        if (removed(call)) return;
        JSONArray ids = call.getArray("jobIds");
        if (ids == null) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        List<String> list = new ArrayList<>();
        for (int i = 0; i < ids.length(); i++) {
            String id = ids.optString(i, null);
            if (id != null) list.add(id);
        }
        run(call, () -> {
            MediaTransfers.markProcessed(getContext(), list);
            call.resolve();
        });
    }

    /** {hashId, files: [{uri, size, mtime}]}: the SHA-256 of each, read natively; see hashAll. */
    @PluginMethod
    public void hashFiles(PluginCall call) {
        if (removed(call)) return;
        String hashId = call.getString("hashId");
        JSONArray files = call.getArray("files");
        if (hashId == null || files == null) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        AtomicBoolean cancelled = new AtomicBoolean(false);
        if (hashes.putIfAbsent(hashId, cancelled) != null) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        try {
            hashing.execute(() -> hashAll(call, hashId, files, cancelled));
        } catch (RejectedExecutionException e) {
            hashes.remove(hashId);
            call.reject("failed", "failed");
        }
    }

    /**
     * Hashes each file in turn, in 64 KiB reads, and answers {hashes:
     * [{uri, sha256, error}]}: error gone (no such file), denied (its grant
     * is gone), uri_not_allowed (not a URI the library may read),
     * cancelled (this file and every later one), or failed.
     */
    private void hashAll(PluginCall call, String hashId, JSONArray files, AtomicBoolean cancelled) {
        try {
            MediaUris.Allowed allowed = MediaLibraryPlugin.readAllowed(getContext());
            JSArray out = new JSArray();
            for (int i = 0; i < files.length(); i++) {
                JSONObject f = files.optJSONObject(i);
                String uri = f == null ? null : str(f, "uri");
                long size = f == null ? -1L : f.optLong("size", -1L);
                JSObject one = new JSObject();
                one.put("uri", uri);
                String sha = null;
                String error = null;
                if (cancelled.get()) {
                    error = "cancelled";
                } else if (uri == null || !allowed.item(uri)) {
                    error = MediaUris.NOT_ALLOWED;
                } else {
                    final int index = i;
                    final long[] last = {0L};
                    try (InputStream in = getContext().getContentResolver().openInputStream(Uri.parse(uri))) {
                        if (in == null) throw new FileNotFoundException("no stream");
                        sha = StreamHash.sha256(in, cancelled, bytes -> {
                            long now = System.currentTimeMillis();
                            if (now - last[0] < HASH_PROGRESS_MS) return;
                            last[0] = now;
                            JSObject p = new JSObject();
                            p.put("hashId", hashId);
                            p.put("index", index);
                            p.put("bytes", bytes);
                            p.put("size", size);
                            notifyListeners("hashProgress", p);
                        });
                    } catch (StreamHash.Cancelled e) {
                        error = "cancelled";
                    } catch (FileNotFoundException e) {
                        error = "gone";
                    } catch (SecurityException e) {
                        error = "denied";
                    } catch (IOException | RuntimeException e) {
                        error = "failed";
                    }
                }
                one.put("sha256", sha == null ? JSONObject.NULL : sha);
                one.put("error", error == null ? JSONObject.NULL : error);
                out.put(one);
            }
            JSObject answer = new JSObject();
            answer.put("hashes", out);
            call.resolve(answer);
        } finally {
            hashes.remove(hashId);
        }
    }

    /** {hashId}: the file being hashed and the later ones answer cancelled. */
    @PluginMethod
    public void cancelHash(PluginCall call) {
        if (removed(call)) return;
        AtomicBoolean c = hashes.get(call.getString("hashId", ""));
        if (c != null) c.set(true);
        call.resolve();
    }

    /** {uri}: deletes one media file the person confirmed, see deleteOne. */
    @PluginMethod
    public void deleteLocal(PluginCall call) {
        if (removed(call)) return;
        String uri = call.getString("uri");
        if (uri == null) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        run(call, () -> deleteOne(call, uri));
    }

    /**
     * Deletes uri only when it is a document of a tree held with write
     * (never the tree itself), not a folder (deleteDocument on a folder of
     * the external storage provider deletes it with everything inside),
     * and named as a media file. A document already gone is no error.
     */
    private void deleteOne(PluginCall call, String uri) {
        if (!MediaImportPlugin.writeTrees(getContext()).item(uri)) {
            call.reject(MediaUris.NOT_ALLOWED, MediaUris.NOT_ALLOWED);
            return;
        }
        Uri doc = Uri.parse(uri);
        String mime;
        String name;
        try (Cursor c = getContext().getContentResolver().query(doc,
            new String[] {Document.COLUMN_MIME_TYPE, Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            if (c == null || !c.moveToFirst()) {
                call.resolve();
                return;
            }
            mime = c.getString(0);
            name = c.getString(1);
        } catch (SecurityException e) {
            call.reject(MediaUris.NOT_ALLOWED, MediaUris.NOT_ALLOWED);
            return;
        } catch (RuntimeException e) {
            call.reject("failed", "failed");
            return;
        }
        if (Document.MIME_TYPE_DIR.equals(mime) || MediaKinds.kindOf(name, null) == null) {
            call.reject(MediaUris.NOT_ALLOWED, MediaUris.NOT_ALLOWED);
            return;
        }
        try {
            DocumentsContract.deleteDocument(getContext().getContentResolver(), doc);
            call.resolve();
        } catch (FileNotFoundException e) {
            call.resolve();
        } catch (SecurityException e) {
            call.reject(MediaUris.NOT_ALLOWED, MediaUris.NOT_ALLOWED);
        } catch (RuntimeException e) {
            call.reject("failed", "failed");
        }
    }

    /** Runs work on the queue thread; a plugin being destroyed answers failed. */
    private void run(PluginCall call, Runnable work) {
        try {
            queue.execute(() -> {
                try {
                    work.run();
                } catch (RuntimeException e) {
                    call.reject("failed", "failed");
                }
            });
        } catch (RejectedExecutionException e) {
            call.reject("failed", "failed");
        }
    }

    /** A job as JavaScript reads it (TransferJobInfo); it holds no key. */
    static JSObject info(TransferJob j) {
        JSObject o = new JSObject();
        o.put("id", j.id);
        o.put("batchId", j.batchId);
        o.put("direction", j.direction);
        o.put("server", j.server);
        o.put("albumId", j.albumId);
        o.put("albumName", orNull(j.albumName));
        o.put("localAlbumId", orNull(j.localAlbumId));
        o.put("name", orNull(j.name));
        o.put("uri", orNull(j.uri));
        o.put("size", j.size);
        o.put("mtime", j.mtime);
        o.put("confirmed", j.confirmed);
        o.put("state", j.state);
        o.put("reason", orNull(j.reason));
        o.put("trackId", j.trackId > 0 ? j.trackId : JSONObject.NULL);
        o.put("savedName", orNull(j.savedName));
        o.put("relPath", orNull(j.relPath));
        o.put("sha256", orNull(j.sha256));
        o.put("upload", orNull(j.upload));
        o.put("processed", j.processed);
        o.put("updatedAt", j.updatedAt);
        Object extra = JSONObject.NULL;
        if (j.extra != null) {
            try {
                extra = new JSONObject(j.extra);
            } catch (JSONException ignored) {
                // a stop's figures are written by the runner as an object
            }
        }
        o.put("extra", extra);
        return o;
    }

    private static Object orNull(String s) {
        return s == null ? JSONObject.NULL : s;
    }

    private static String str(JSONObject o, String key) {
        Object v = o.opt(key);
        return v instanceof String ? (String) v : null;
    }
}
