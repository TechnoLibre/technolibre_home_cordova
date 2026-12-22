package ca.erplibre.home;

import android.content.Context;
import android.content.pm.PackageManager;
import android.os.SystemClock;

import org.json.JSONObject;

import rikka.shizuku.Shizuku;

/**
 * The Shizuku access of every build but a {@code -PnoShizuku} one, which
 * compiles the stub of src/noshizuku instead: the only class of the app
 * that calls the Shizuku library.
 *
 * <p>Every {@code Shizuku.*} call sits inside {@code catch (RuntimeException)}:
 * without a binder the library throws {@code IllegalStateException}, and a
 * binder that dies between {@code pingBinder} and the call turns its
 * {@code RemoteException} into a bare {@code RuntimeException}.
 * {@link #state} reads such a failure as {@code not_running},
 * {@link #request} as {@code Failure("not_running")}.
 *
 * <p>Shizuku calls its listeners on the main looper, and
 * {@code addBinderReceivedListenerSticky} calls its listener at once when
 * the binder is already there: {@code onChange} must only post work.
 * {@link #state} blocks up to {@link ShizukuMath#BINDER_WAIT_MS} and is
 * never called on the main thread.
 */
final class ShizukuBridge {

    private ShizukuBridge() {}

    private static Shizuku.OnBinderReceivedListener received;
    private static Shizuku.OnBinderDeadListener dead;
    private static Shizuku.OnRequestPermissionResultListener result;

    /**
     * Calls {@code onChange} when Shizuku's binder comes, when it dies and
     * when the user answers this app's permission request. A later call
     * replaces the listeners of the earlier one, so that a plugin rebuilt
     * with its bridge leaves no listener of the old one behind.
     */
    static void init(Context ctx, Runnable onChange) {
        synchronized (ShizukuBridge.class) {
            try {
                if (received != null) Shizuku.removeBinderReceivedListener(received);
                if (dead != null) Shizuku.removeBinderDeadListener(dead);
                if (result != null) Shizuku.removeRequestPermissionResultListener(result);
                received = onChange::run;
                dead = onChange::run;
                result = (code, grant) -> {
                    if (code == ShizukuMath.REQUEST_CODE) onChange.run();
                };
                Shizuku.addBinderReceivedListenerSticky(received);
                Shizuku.addBinderDeadListener(dead);
                Shizuku.addRequestPermissionResultListener(result);
            } catch (RuntimeException e) {
                // The listeners stay as they were; the next state read still polls the binder
            }
        }
    }

    /**
     * {@code {inBuild: true, status, uid, version}}: the status of
     * {@link ShizukuMath#status}, and the uid and server version Shizuku
     * runs with when it is granted, else null. When the Shizuku app is
     * installed it polls {@code pingBinder} every
     * {@link ShizukuMath#BINDER_POLL_MS} up to
     * {@link ShizukuMath#BINDER_WAIT_MS}, as the binder reaches a freshly
     * started app a moment after it; otherwise it pings once.
     */
    static JSONObject state(Context ctx) {
        boolean installed = PackageVisibility.app(ctx, ShizukuMath.SHIZUKU_PACKAGE) != null;
        try {
            boolean alive = Shizuku.pingBinder();
            long deadline = SystemClock.elapsedRealtime() + ShizukuMath.BINDER_WAIT_MS;
            while (!alive && installed && SystemClock.elapsedRealtime() < deadline) {
                SystemClock.sleep(ShizukuMath.BINDER_POLL_MS);
                alive = Shizuku.pingBinder();
            }
            if (!alive) {
                return ShizukuMath.stateJson(true, ShizukuMath.status(true, installed, false, false, false, false),
                    null, null);
            }
            boolean preV11 = Shizuku.isPreV11();
            boolean granted = !preV11 && Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED;
            boolean rationale = !preV11 && !granted && Shizuku.shouldShowRequestPermissionRationale();
            Integer uid = granted ? Shizuku.getUid() : null;
            Integer version = granted ? Shizuku.getVersion() : null;
            return ShizukuMath.stateJson(true, ShizukuMath.status(true, installed, true, preV11, granted, rationale),
                uid, version);
        } catch (RuntimeException e) {
            return ShizukuMath.stateJson(true, ShizukuMath.STATUS_NOT_RUNNING, null, null);
        }
    }

    /**
     * Opens Shizuku's permission dialog; its answer reaches the
     * {@code onChange} of {@link #init}. It fails {@code not_running}
     * without a binder and {@code unsupported} for a server older than
     * Shizuku 11, which has no such dialog.
     */
    static void request(Context ctx) throws ShizukuMath.Failure {
        try {
            if (!Shizuku.pingBinder()) throw new ShizukuMath.Failure(ShizukuMath.STATUS_NOT_RUNNING);
            if (Shizuku.isPreV11()) throw new ShizukuMath.Failure(ShizukuMath.STATUS_UNSUPPORTED);
            Shizuku.requestPermission(ShizukuMath.REQUEST_CODE);
        } catch (RuntimeException e) {
            throw new ShizukuMath.Failure(ShizukuMath.STATUS_NOT_RUNNING);
        }
    }

    /** Releases what the bridge holds for the plugin: nothing, as no reading binds a shell service. */
    static void release() {
    }
}
