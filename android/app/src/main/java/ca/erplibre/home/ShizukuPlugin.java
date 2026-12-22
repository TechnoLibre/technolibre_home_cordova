package ca.erplibre.home;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * The Shizuku access, for Options › Sécurité › Accès étendu par Shizuku
 * and the pages that read through it. Every Shizuku call goes through
 * {@link ShizukuBridge}: the src/shizuku class in a default build, the
 * src/noshizuku stub in a {@code -PnoShizuku} one, whose state reads
 * {@code removed}.
 *
 * getShizuku resolves {@code {inBuild, status, uid, version}}
 * ({@link ShizukuBridge#state}) on {@code stateExec}, as the read may wait
 * for the binder. Each change Shizuku reports (its binder received or
 * dead, an answer to the permission dialog) reaches the page as the event
 * {@code shizukuState}, with the state read again on {@code stateExec}.
 *
 * requestShizuku resolves the state at once when it is {@code granted};
 * otherwise it opens Shizuku's permission dialog and keeps the call until
 * the next change Shizuku reports, or {@link ShizukuMath#REQUEST_TIMEOUT_MS},
 * then resolves the state read then: a dialog left open or a Shizuku that
 * dies never leaves the call unresolved. It rejects with the bridge's
 * failure code: {@code removed}, {@code not_running} or
 * {@code unsupported}.
 *
 * openShizuku starts the Shizuku app; it rejects {@code not_installed}
 * when the package visibility gate does not show it, and
 * {@code open_failed} when Android does not start it.
 *
 * The readings of the shell, which may last a minute, run on
 * {@code readExec}, apart from the state, which never waits behind them.
 */
@CapacitorPlugin(name = "ShizukuPlugin")
public class ShizukuPlugin extends Plugin {

    /** The state reads, one at a time: getShizuku, requestShizuku, the changes Shizuku reports. */
    private final ExecutorService stateExec = Executors.newSingleThreadExecutor();
    /** The shell readings, each on a thread of its own up to {@link ShizukuMath#READS_THREADS}. */
    private final ExecutorService readExec = Executors.newFixedThreadPool(ShizukuMath.READS_THREADS);
    /** The deadline of each pending permission request. */
    private final ScheduledExecutorService timeouts = Executors.newSingleThreadScheduledExecutor();

    /** The permission requests waiting for Shizuku's answer; guarded by itself. */
    private final List<PluginCall> pending = new ArrayList<>();

    @Override
    public void load() {
        ShizukuBridge.init(getContext(), this::onShizukuChange);
    }

    @Override
    protected void handleOnDestroy() {
        ShizukuBridge.release();
        stateExec.shutdownNow();
        readExec.shutdownNow();
        timeouts.shutdownNow();
        super.handleOnDestroy();
    }

    /**
     * Called by Shizuku's listeners on the main looper: it only posts the
     * read, which sends the state to the page and resolves every pending
     * request with it.
     */
    private void onShizukuChange() {
        Context ctx = getContext();
        try {
            stateExec.execute(() -> {
                JSONObject s = ShizukuBridge.state(ctx);
                notifyListeners("shizukuState", js(s));
                endPending(s);
            });
        } catch (RejectedExecutionException e) {
            // The plugin is destroyed: no page listens any more
        }
    }

    @PluginMethod
    public void getShizuku(PluginCall call) {
        Context ctx = getContext();
        onState(call, () -> call.resolve(js(ShizukuBridge.state(ctx))));
    }

    @PluginMethod
    public void requestShizuku(PluginCall call) {
        Context ctx = getContext();
        onState(call, () -> {
            JSONObject s = ShizukuBridge.state(ctx);
            if (ShizukuMath.STATUS_GRANTED.equals(s.optString("status"))) {
                call.resolve(js(s));
                return;
            }
            // Kept before the dialog opens, so that an answer coming at once still finds it
            synchronized (pending) {
                pending.add(call);
            }
            try {
                ShizukuBridge.request(ctx);
            } catch (ShizukuMath.Failure e) {
                if (takePending(call)) call.reject(e.code, e.code);
                return;
            }
            try {
                timeouts.schedule(() -> {
                    if (takePending(call)) onState(call, () -> call.resolve(js(ShizukuBridge.state(ctx))));
                }, ShizukuMath.REQUEST_TIMEOUT_MS, TimeUnit.MILLISECONDS);
            } catch (RejectedExecutionException e) {
                if (takePending(call)) call.resolve(js(ShizukuBridge.state(ctx)));
            }
        });
    }

    @PluginMethod
    public void openShizuku(PluginCall call) {
        Context ctx = getContext();
        if (PackageVisibility.app(ctx, ShizukuMath.SHIZUKU_PACKAGE) == null) {
            call.reject("Shizuku is not installed", ShizukuMath.STATUS_NOT_INSTALLED);
            return;
        }
        Intent launch = ctx.getPackageManager().getLaunchIntentForPackage(ShizukuMath.SHIZUKU_PACKAGE);
        if (launch == null) {
            call.reject("Shizuku has no launcher", "open_failed");
            return;
        }
        try {
            ctx.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (ActivityNotFoundException | SecurityException e) {
            call.reject("Shizuku did not open", "open_failed");
            return;
        }
        call.resolve();
    }

    /** Runs {@code work} on {@code stateExec}; a destroyed plugin rejects the call {@code read_failed}. */
    private void onState(PluginCall call, Runnable work) {
        try {
            stateExec.execute(work);
        } catch (RejectedExecutionException e) {
            call.reject("Shizuku state not read", "read_failed");
        }
    }

    /** Removes {@code call} from the pending requests; true when it was still there. */
    private boolean takePending(PluginCall call) {
        synchronized (pending) {
            return pending.remove(call);
        }
    }

    /** Resolves every pending request with {@code s}. */
    private void endPending(JSONObject s) {
        List<PluginCall> calls;
        synchronized (pending) {
            calls = new ArrayList<>(pending);
            pending.clear();
        }
        for (PluginCall c : calls) c.resolve(js(s));
    }

    private static JSObject js(JSONObject s) {
        try {
            return JSObject.fromJSONObject(s);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }
}
