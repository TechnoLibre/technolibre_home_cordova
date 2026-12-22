package ca.erplibre.home;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * The rules of the Shizuku access, shared by both builds: the constants of
 * the bridge, the status a page shows, the kind of user Shizuku runs as,
 * and the failures the bridge reports. Nothing here touches a Shizuku
 * class: the real bridge lives in src/shizuku, the stub of a
 * {@code -PnoShizuku} build in src/noshizuku.
 */
final class ShizukuMath {

    /** The package of the Shizuku app, which starts the privileged server. */
    static final String SHIZUKU_PACKAGE = "moe.shizuku.privileged.api";
    /** The request code of Shizuku's permission dialog; a result with another code is not this app's. */
    static final int REQUEST_CODE = 4827;
    /** How long a state read waits for the binder Shizuku sends at the app's start. */
    static final long BINDER_WAIT_MS = 1_500;
    static final long BINDER_POLL_MS = 100;
    /** How long a reading waits for the shell service to bind. */
    static final long BIND_TIMEOUT_MS = 10_000;
    /** How long a permission request waits for Shizuku's dialog to answer before it resolves the current state. */
    static final long REQUEST_TIMEOUT_MS = 60_000;
    /** Threads of the readings, so that a long reading never holds the others. */
    static final int READS_THREADS = 3;
    /** The fixed tag of the shell service: R8 renames its class, the tag stays. */
    static final String SERVICE_TAG = "erplibre-shell";
    static final String PROCESS_SUFFIX = "shell";

    static final String STATUS_REMOVED = "removed";
    static final String STATUS_NOT_INSTALLED = "not_installed";
    static final String STATUS_NOT_RUNNING = "not_running";
    static final String STATUS_UNSUPPORTED = "unsupported";
    static final String STATUS_GRANTED = "granted";
    static final String STATUS_DENIED = "denied";
    static final String STATUS_NOT_GRANTED = "not_granted";
    /** A reading whose shell service did not connect. */
    static final String STATUS_BIND_FAILED = "bind_failed";
    /** A reading whose transaction failed, or whose reply could not be read. */
    static final String STATUS_READ_FAILED = "read_failed";

    private ShizukuMath() {}

    /**
     * A failed Shizuku call, by its code: {@code removed} (a -PnoShizuku
     * build), {@code not_running}, {@code unsupported} (a server older
     * than Shizuku 11), {@code bind_failed} or {@code read_failed}.
     */
    static final class Failure extends Exception {
        final String code;

        Failure(String code) {
            super(code);
            this.code = code;
        }
    }

    /**
     * The status, in this order: {@code removed} when the build leaves
     * Shizuku out; with a live binder, {@code unsupported},
     * {@code granted}, {@code denied} (Shizuku refuses without asking
     * again) or {@code not_granted}; without one, {@code not_running} when
     * the Shizuku app is installed, else {@code not_installed}. A live
     * binder wins over the package check, so a Shizuku installed under
     * another package name still reads as running.
     */
    static String status(boolean inBuild, boolean installed, boolean binderAlive, boolean preV11,
                         boolean granted, boolean rationale) {
        if (!inBuild) return STATUS_REMOVED;
        if (binderAlive) {
            if (preV11) return STATUS_UNSUPPORTED;
            if (granted) return STATUS_GRANTED;
            return rationale ? STATUS_DENIED : STATUS_NOT_GRANTED;
        }
        return installed ? STATUS_NOT_RUNNING : STATUS_NOT_INSTALLED;
    }

    /** {@code shell} for uid 2000 (started through adb), {@code root} for 0, else {@code other}. */
    static String uidKind(int uid) {
        if (uid == 2000) return "shell";
        if (uid == 0) return "root";
        return "other";
    }

    /** {@code {inBuild, status, uid, version}}, a null uid or version written as JSON null. */
    static JSONObject stateJson(boolean inBuild, String status, Integer uid, Integer version) {
        JSONObject s = new JSONObject();
        try {
            s.put("inBuild", inBuild);
            s.put("status", status);
            s.put("uid", uid == null ? JSONObject.NULL : uid);
            s.put("version", version == null ? JSONObject.NULL : version);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        return s;
    }
}
