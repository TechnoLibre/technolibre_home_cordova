package ca.erplibre.home.media;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * One file to send to Odoo or to download from it, as the transfer queue
 * persists it. A job names its server as "url|username|database" and never
 * holds the pairing key, which lives in TransferKeys only. confirmed is the
 * last offset the server acknowledged (upload) or the bytes of the part
 * already written and synced (download); a resume starts there. size is -1
 * until measured when the library gave none. meta and extra are JSON texts:
 * the tags sent with mobile_begin, and the figures of a stop ({used, quota}).
 * partId is the document id of the download part this job created, the only
 * document a cancel or a clear may delete for it; partName is its display
 * name when the provider cannot rename (the part bears the final name).
 * Both are cleared once the part is deleted or becomes the album's file.
 * processed says JS has reconciled the finished job. No Android type.
 */
final class TransferJob {

    static final String UP = "up";
    static final String DOWN = "down";

    static final String QUEUED = "queued";
    static final String RUNNING = "running";
    static final String INTERRUPTED = "interrupted";
    static final String PAUSED = "paused";
    static final String WAITING_NETWORK = "waiting_network";
    static final String KEY_NEEDED = "key_needed";
    static final String NO_SPACE = "no_space";
    static final String QUOTA_EXCEEDED = "quota_exceeded";
    static final String SERVER_FULL = "server_full";
    static final String DENIED = "denied";
    static final String TIME_LIMIT = "time_limit";
    static final String VERIFYING = "verifying";
    static final String DONE = "done";
    static final String SKIPPED = "skipped";
    static final String FAILED = "failed";

    private static final Set<String> STATES = new HashSet<>(Arrays.asList(QUEUED, RUNNING, INTERRUPTED, PAUSED,
        WAITING_NETWORK, KEY_NEEDED, NO_SPACE, QUOTA_EXCEEDED, SERVER_FULL, DENIED, TIME_LIMIT, VERIFYING, DONE,
        SKIPPED, FAILED));

    final String id;
    final String batchId;
    final String direction;
    final String server;
    final long albumId;
    String albumName;
    String localAlbumId;
    String rootUri;
    String relPath;
    String newAlbum;
    String uri;
    String name;
    long size = -1L;
    long mtime;
    String sha256;
    long trackId;
    String upload;
    long confirmed;
    String state = QUEUED;
    String reason;
    String savedName;
    String meta;
    String extra;
    int attempts;
    long nextCheckAt;
    long updatedAt;
    String partName;
    String partId;
    boolean processed;

    TransferJob(String id, String batchId, String direction, String server, long albumId) {
        this.id = id;
        this.batchId = batchId;
        this.direction = direction;
        this.server = server;
        this.albumId = albumId;
    }

    /** The part is deleted, or renamed into the album: the job owns no document any more. */
    void forgetPart() {
        partId = null;
        partName = null;
    }

    /** DONE, SKIPPED or FAILED: nothing more runs for this job. */
    boolean finished() {
        return DONE.equals(state) || SKIPPED.equals(state) || FAILED.equals(state);
    }

    /** QUEUED or INTERRUPTED, or VERIFYING once its next check is due at now. */
    boolean runnable(long now) {
        if (QUEUED.equals(state) || INTERRUPTED.equals(state)) return true;
        return VERIFYING.equals(state) && nextCheckAt <= now;
    }

    JSONObject toJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("id", id);
            o.put("batchId", batchId);
            o.put("direction", direction);
            o.put("server", server);
            o.put("albumId", albumId);
            o.put("albumName", orNull(albumName));
            o.put("localAlbumId", orNull(localAlbumId));
            o.put("rootUri", orNull(rootUri));
            o.put("relPath", orNull(relPath));
            o.put("newAlbum", orNull(newAlbum));
            o.put("uri", orNull(uri));
            o.put("name", orNull(name));
            o.put("size", size);
            o.put("mtime", mtime);
            o.put("sha256", orNull(sha256));
            o.put("trackId", trackId);
            o.put("upload", orNull(upload));
            o.put("confirmed", confirmed);
            o.put("state", state);
            o.put("reason", orNull(reason));
            o.put("savedName", orNull(savedName));
            o.put("meta", orNull(meta));
            o.put("extra", orNull(extra));
            o.put("attempts", attempts);
            o.put("nextCheckAt", nextCheckAt);
            o.put("updatedAt", updatedAt);
            o.put("partName", orNull(partName));
            o.put("partId", orNull(partId));
            o.put("processed", processed);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        return o;
    }

    /** The job o describes; a state this version does not know reads as INTERRUPTED. */
    static TransferJob fromJson(JSONObject o) throws JSONException {
        TransferJob j = new TransferJob(o.getString("id"), o.getString("batchId"), o.getString("direction"),
            o.getString("server"), o.getLong("albumId"));
        j.albumName = str(o, "albumName");
        j.localAlbumId = str(o, "localAlbumId");
        j.rootUri = str(o, "rootUri");
        j.relPath = str(o, "relPath");
        j.newAlbum = str(o, "newAlbum");
        j.uri = str(o, "uri");
        j.name = str(o, "name");
        j.size = o.optLong("size", -1L);
        j.mtime = o.optLong("mtime", 0L);
        j.sha256 = str(o, "sha256");
        j.trackId = o.optLong("trackId", 0L);
        j.upload = str(o, "upload");
        j.confirmed = o.optLong("confirmed", 0L);
        String state = str(o, "state");
        j.state = state != null && STATES.contains(state) ? state : INTERRUPTED;
        j.reason = str(o, "reason");
        j.savedName = str(o, "savedName");
        j.meta = str(o, "meta");
        j.extra = str(o, "extra");
        j.attempts = o.optInt("attempts", 0);
        j.nextCheckAt = o.optLong("nextCheckAt", 0L);
        j.updatedAt = o.optLong("updatedAt", 0L);
        j.partName = str(o, "partName");
        j.partId = str(o, "partId");
        j.processed = o.optBoolean("processed", false);
        return j;
    }

    private static Object orNull(String s) {
        return s == null ? JSONObject.NULL : s;
    }

    private static String str(JSONObject o, String key) {
        return o.isNull(key) ? null : o.optString(key, null);
    }
}
