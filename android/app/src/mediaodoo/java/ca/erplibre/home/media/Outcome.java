package ca.erplibre.home.media;

import org.json.JSONObject;

/**
 * How one run of a job ended: its new state, the reason of a skip or a
 * failure (a key of media.odoo.reason in the app), the track of a finished
 * upload, and extra figures for the app, taken only from the whitelist
 * EXTRA_FIELDS of the server's answer (used, quota, received, field, ids,
 * state) or savedName for a download. blocksServer says whether every
 * other job of the same server would end the same way.
 */
final class Outcome {

    static final String[] EXTRA_FIELDS = {"used", "quota", "received", "field", "ids", "state"};

    final String state;
    final String reason;
    final long trackId;
    final JSONObject extra;

    Outcome(String state, String reason, long trackId, JSONObject extra) {
        this.state = state;
        this.reason = reason;
        this.trackId = trackId;
        this.extra = extra != null ? extra : new JSONObject();
    }

    static Outcome of(String state, String reason) {
        return new Outcome(state, reason, 0L, null);
    }

    /** The whitelisted fields of an answer or of error.data.context. */
    static JSONObject whitelist(JSONObject source) {
        JSONObject out = new JSONObject();
        if (source == null) return out;
        for (String f : EXTRA_FIELDS) {
            if (!source.has(f)) continue;
            try {
                out.put(f, source.get(f));
            } catch (org.json.JSONException ignored) {
                // a field that cannot be read is left out
            }
        }
        return out;
    }

    boolean blocksServer() {
        if (TransferJob.KEY_NEEDED.equals(state) || TransferJob.QUOTA_EXCEEDED.equals(state)
            || TransferJob.SERVER_FULL.equals(state)) {
            return true;
        }
        return TransferJob.FAILED.equals(state)
            && ("database_mismatch".equals(reason) || "no_route".equals(reason) || "http_refused".equals(reason));
    }
}
