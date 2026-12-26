package ca.erplibre.home;

import android.content.ComponentName;
import android.content.Context;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.os.IBinder;
import android.os.Parcel;
import android.os.RemoteException;
import android.os.SystemClock;

import org.json.JSONObject;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import rikka.shizuku.Shizuku;
import rikka.shizuku.Shizuku.UserServiceArgs;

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
 *
 * <p>{@link #call} binds the shell service ({@link ShellService}) once,
 * under one lock, so that a single bind is in flight, and keeps its
 * binder until Shizuku reports it disconnected or a transaction finds it
 * dead; the transactions themselves run concurrently. The connection's
 * callbacks come on the main looper and take no lock: the thread that
 * binds waits on a latch they count down.
 */
final class ShizukuBridge {

    private ShizukuBridge() {}

    private static Shizuku.OnBinderReceivedListener received;
    private static Shizuku.OnBinderDeadListener dead;
    private static Shizuku.OnRequestPermissionResultListener result;

    /** Guards the bind of the shell service. */
    private static final Object BIND_LOCK = new Object();
    /** The shell service's binder while bound, else null. */
    private static volatile IBinder shell;
    /** Counted down by the connection when the service connects; replaced at each bind. */
    private static volatile CountDownLatch connected;
    /** The arguments of the bind, built once; release unbinds with the same ones. */
    private static volatile UserServiceArgs serviceArgs;
    /**
     * Set by {@link #release}, cleared by {@link #init}: while set, a bind
     * fails {@code bind_failed}, and a service that connects anyway is
     * ended at once, so that a reading still running when the plugin is
     * destroyed leaves no shell service alive.
     */
    private static volatile boolean released;

    private static final ServiceConnection CONNECTION = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder binder) {
            if (binder != null && binder.pingBinder()) shell = binder;
            // A service that connects after release, its bind given up, ends at once
            if (released) end();
            CountDownLatch latch = connected;
            if (latch != null) latch.countDown();
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            shell = null;
        }
    };

    /**
     * Calls {@code onChange} when Shizuku's binder comes, when it dies and
     * when the user answers this app's permission request. A later call
     * replaces the listeners of the earlier one, so that a plugin rebuilt
     * with its bridge leaves no listener of the old one behind.
     */
    static void init(Context ctx, Runnable onChange) {
        released = false;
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

    /**
     * Runs {@code op} with {@code arg} in the shell service and answers its
     * reply string. It fails with the status when Shizuku is not
     * {@code granted}, {@code bind_failed} when the service does not
     * connect within {@link ShizukuMath#BIND_TIMEOUT_MS}, and
     * {@code read_failed} when the transaction fails, the binder dies,
     * the reply carries an exception or no string.
     */
    static String call(Context ctx, int op, int arg) throws ShizukuMath.Failure {
        String status = state(ctx).optString("status");
        if (!ShizukuMath.STATUS_GRANTED.equals(status)) throw new ShizukuMath.Failure(status);
        IBinder binder = bind(ctx);
        Parcel data = Parcel.obtain();
        Parcel reply = Parcel.obtain();
        try {
            data.writeInterfaceToken(ShellProtocol.DESCRIPTOR);
            data.writeInt(op);
            data.writeInt(arg);
            if (!binder.transact(ShellProtocol.TX_READ, data, reply, 0)) {
                throw new ShizukuMath.Failure(ShizukuMath.STATUS_READ_FAILED);
            }
            reply.readException();
            String out = reply.readString();
            if (out == null) throw new ShizukuMath.Failure(ShizukuMath.STATUS_READ_FAILED);
            return out;
        } catch (RemoteException | RuntimeException e) {
            forget(binder);
            throw new ShizukuMath.Failure(ShizukuMath.STATUS_READ_FAILED);
        } finally {
            data.recycle();
            reply.recycle();
        }
    }

    /** The bound shell service, binding it when none is alive. */
    private static IBinder bind(Context ctx) throws ShizukuMath.Failure {
        synchronized (BIND_LOCK) {
            if (released) throw new ShizukuMath.Failure(ShizukuMath.STATUS_BIND_FAILED);
            IBinder b = shell;
            if (b != null && b.pingBinder()) return b;
            shell = null;
            CountDownLatch latch = new CountDownLatch(1);
            connected = latch;
            try {
                Shizuku.bindUserService(args(ctx), CONNECTION);
            } catch (RuntimeException e) {
                throw new ShizukuMath.Failure(ShizukuMath.STATUS_BIND_FAILED);
            }
            try {
                if (!latch.await(ShizukuMath.BIND_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
                    throw new ShizukuMath.Failure(ShizukuMath.STATUS_BIND_FAILED);
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new ShizukuMath.Failure(ShizukuMath.STATUS_BIND_FAILED);
            }
            b = shell;
            if (b == null) throw new ShizukuMath.Failure(ShizukuMath.STATUS_BIND_FAILED);
            if (released) {
                // release ran while this bind waited: the service it brought up ends too
                end();
                throw new ShizukuMath.Failure(ShizukuMath.STATUS_BIND_FAILED);
            }
            return b;
        }
    }

    /** Drops {@code binder} when it is still the kept one, so that the next call binds again. */
    private static void forget(IBinder binder) {
        if (shell == binder) shell = null;
    }

    private static UserServiceArgs args(Context ctx) {
        UserServiceArgs a = serviceArgs;
        if (a == null) {
            a = new UserServiceArgs(new ComponentName(ctx.getPackageName(), ShellService.class.getName()))
                .tag(ShizukuMath.SERVICE_TAG)
                .processNameSuffix(ShizukuMath.PROCESS_SUFFIX)
                .daemon(false)
                .debuggable(BuildConfig.DEBUG)
                .version(ShellProtocol.VERSION);
            serviceArgs = a;
        }
        return a;
    }

    /**
     * Ends the shell service and marks the bridge released, before any
     * other step, so that a bind in flight ends what it brings up. It
     * takes no lock, as the plugin calls it on the main thread while a
     * bind may wait.
     */
    static void release() {
        released = true;
        end();
    }

    /**
     * The destroy transaction to the kept service, then the unbind with
     * removal, which has Shizuku destroy it too.
     */
    private static void end() {
        IBinder b = shell;
        shell = null;
        if (b != null) {
            Parcel data = Parcel.obtain();
            try {
                b.transact(ShellProtocol.TX_DESTROY, data, null, IBinder.FLAG_ONEWAY);
            } catch (RemoteException | RuntimeException e) {
                // The service is already gone
            } finally {
                data.recycle();
            }
        }
        UserServiceArgs a = serviceArgs;
        if (a == null) return;
        try {
            Shizuku.unbindUserService(a, CONNECTION, true);
        } catch (RuntimeException e) {
            // Shizuku stopped: its server ended the service with it
        }
    }
}
