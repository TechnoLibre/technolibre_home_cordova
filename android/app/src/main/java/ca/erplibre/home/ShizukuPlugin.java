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
import java.util.function.Predicate;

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
 * Each rejects with the status when Shizuku is not {@code granted}, and
 * {@code bind_failed} or {@code read_failed} as {@link ShizukuBridge#call}
 * fails, which reads the state once per reading; a reply the shell
 * service answers as an error, or that does not parse, rejects
 * {@code read_failed}.
 *
 * readPorts resolves the open ports of the phone ({@link PortsMath}): the
 * option « See every installed app » decides here, never in the page,
 * whether the shell reads the package list, so that with the option off
 * no app is named and the process name of an app's socket is blanked.
 * The interfaces that decide the exposure of a link-local socket are read
 * in this process ({@link NetworkLinks}).
 *
 * readTop resolves the memory and processor of every app and system
 * process ({@link TopMath}). The shell answers every rank; here, with the
 * option off, the ranks of the apps the package visibility gate hides
 * merge into one nameless rank before the first {@link TopMath#TOP_N} are
 * kept, so that no hidden app is named nor pushes a visible one out.
 *
 * readPackages resolves what the package visibility gate hides from the
 * app audit ({@link PackageDumpMath}): the packages of this app's Android
 * user that the gate hides, that are hidden on the phone, or that hold a
 * sensitive permission granted by default. With the option « See every
 * installed app » off it rejects {@code option_off} before the shell is
 * called, as every row names an app. A dump that lacks this app reads
 * {@code read: false}.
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
        // Executors first: a reading still running then finds the bridge released and binds nothing
        stateExec.shutdownNow();
        readExec.shutdownNow();
        timeouts.shutdownNow();
        ShizukuBridge.release();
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

    @PluginMethod
    public void readPorts(PluginCall call) {
        Context ctx = getContext();
        onRead(call, () -> {
            boolean names = PackageVisibility.optionOn(ctx);
            int arg = names ? ShellProtocol.FLAG_PACKAGES : 0;
            String out;
            try {
                out = ShizukuBridge.call(ctx, ShellProtocol.OP_PORTS, arg);
            } catch (ShizukuMath.Failure e) {
                call.reject("Shizuku reading failed", e.code);
                return;
            }
            JSONObject page;
            try {
                JSONObject reply = new JSONObject(out);
                if (reply.has("error")) throw new JSONException("shell error");
                PortsMath.Reading r = PortsMath.fromJson(reply);
                PortsMath.View v = PortsMath.view(r, NetworkLinks.read(), names);
                page = PortsMath.pageJson(r, v, pkg -> PackageVisibility.label(ctx, pkg), System.currentTimeMillis());
            } catch (JSONException | RuntimeException e) {
                call.reject("Shizuku reading unreadable", ShizukuMath.STATUS_READ_FAILED);
                return;
            }
            call.resolve(js(page));
        });
    }

    @PluginMethod
    public void readTop(PluginCall call) {
        Context ctx = getContext();
        onRead(call, () -> {
            boolean names = PackageVisibility.optionOn(ctx);
            String out;
            try {
                out = ShizukuBridge.call(ctx, ShellProtocol.OP_TOP, 0);
            } catch (ShizukuMath.Failure e) {
                call.reject("Shizuku reading failed", e.code);
                return;
            }
            JSONObject page;
            try {
                JSONObject reply = new JSONObject(out);
                if (reply.has("error")) throw new JSONException("shell error");
                TopMath.Reading r = TopMath.fromJson(reply);
                List<TopMath.Rank> cpu;
                List<TopMath.Rank> ram;
                if (names) {
                    cpu = TopMath.limit(r.cpu, TopMath.TOP_N);
                    ram = TopMath.limit(r.ram, TopMath.TOP_N);
                } else {
                    Predicate<String> shown = name -> PackageVisibility.visible(ctx, name);
                    cpu = TopMath.maskHidden(r.cpu, shown, TopMath.TOP_N);
                    ram = TopMath.maskHidden(r.ram, shown, TopMath.TOP_N);
                }
                page = TopMath.pageJson(r, cpu, ram, names, name -> PackageVisibility.label(ctx, name),
                    System.currentTimeMillis());
            } catch (JSONException | RuntimeException e) {
                call.reject("Shizuku reading unreadable", ShizukuMath.STATUS_READ_FAILED);
                return;
            }
            call.resolve(js(page));
        });
    }

    @PluginMethod
    public void readPackages(PluginCall call) {
        Context ctx = getContext();
        onRead(call, () -> {
            if (!PackageVisibility.optionOn(ctx)) {
                call.reject("See every installed app is off", "option_off");
                return;
            }
            int user = android.os.Process.myUid() / PortsMath.PER_USER_RANGE;
            String out;
            try {
                out = ShizukuBridge.call(ctx, ShellProtocol.OP_PACKAGES, user);
            } catch (ShizukuMath.Failure e) {
                call.reject("Shizuku reading failed", e.code);
                return;
            }
            JSONObject page;
            try {
                JSONObject reply = new JSONObject(out);
                if (reply.has("error") && !reply.has("read")) throw new JSONException("shell error");
                PackageDumpMath.Reading r = PackageDumpMath.fromJson(reply);
                List<PackageDumpMath.Row> rows =
                    PackageDumpMath.interesting(r.packages, PackageVisibility.visiblePredicate(ctx));
                page = PackageDumpMath.pageJson(r, PackageDumpMath.complete(r, ctx.getPackageName()), rows,
                    pkg -> PackageVisibility.label(ctx, pkg), System.currentTimeMillis());
            } catch (JSONException | RuntimeException e) {
                call.reject("Shizuku reading unreadable", ShizukuMath.STATUS_READ_FAILED);
                return;
            }
            call.resolve(js(page));
        });
    }

    /**
     * Runs {@code work} on {@code readExec}; a destroyed plugin, or a
     * RuntimeException that {@code work} lets out, rejects the call
     * {@code read_failed}, so that no reading leaves its call unresolved.
     */
    private void onRead(PluginCall call, Runnable work) {
        try {
            readExec.execute(() -> {
                try {
                    work.run();
                } catch (RuntimeException e) {
                    call.reject("Shizuku reading failed", ShizukuMath.STATUS_READ_FAILED);
                }
            });
        } catch (RejectedExecutionException e) {
            call.reject("Shizuku reading not run", ShizukuMath.STATUS_READ_FAILED);
        }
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
