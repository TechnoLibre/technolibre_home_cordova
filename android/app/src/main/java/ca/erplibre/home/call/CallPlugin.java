package ca.erplibre.home.call;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.List;

/**
 * ErplibreCall: the native side of the app's calls (callPlugin.ts). One
 * call at a time across all accounts (CallRegistry); its name, texts and
 * account session are kept in memory (CallSession) for the call's life.
 * The platform work is the backend's (CallBackend.shared): this class names
 * no Android class newer than API 24 in a member or a lambda, since
 * Capacitor resolves every member signature at registration
 * (PluginApiLevelTest). Telecom carries the call from API 26
 * (CallTelecomBackend); below, the app's own audio and notifications do
 * (CallLegacyBackend), without hold.
 *
 * Events: "callEvent" {callId, type, ...} (CallNativeEvent). An event of the
 * user's choice (answer, reject, hangup, hold, unhold) is kept until the
 * page listens, the plugin not loaded yet included; route, mute and silence
 * events are only sent to current listeners.
 *
 * An incoming call rings CallRingTimeout.RING_MS at most, and an answer
 * no page has taken waits CallRingTimeout.FOLLOW_MS: at the end, unless the
 * page that reported the call or received the answer still listens, it
 * ends natively as missed, its missed-call notification posted by the
 * backend.
 *
 * BLUETOOTH_CONNECT (Android 12+) is asked when the user first chooses a
 * Bluetooth route (CallRoutes.asksBluetooth), never before: on Android 12
 * and 13 it names the headset in the route list, from Android 14 Telecom
 * names it without the permission. The route is requested whatever the
 * answer.
 */
@CapacitorPlugin(
    name = "ErplibreCall",
    permissions = {
        @Permission(alias = CallPlugin.BLUETOOTH, strings = { Manifest.permission.BLUETOOTH_CONNECT }),
    }
)
public class CallPlugin extends Plugin {

    /** Permission alias of BLUETOOTH_CONNECT. */
    static final String BLUETOOTH = "bluetooth";

    /** The log tag of the call code. */
    public static final String TAG = "ErplibreCall";
    static final String EVENT = "callEvent";

    private static volatile CallPlugin loaded;
    /** The application context, set by the first load: the ring timer ends a call through it. */
    private static volatile Context appContext;
    /** The Answer that created the activity, for the page's boot (takeLaunchAnswer). */
    private static final CallLaunchAnswer launchAnswer = new CallLaunchAnswer();
    /** The ring of the incoming call, or the wait of its answer, ended as missed when no page follows it. */
    private static final CallRingTimeout ringTimeout = new CallRingTimeout();
    /** Kept events emitted while no plugin is loaded, in order. */
    private static final List<JSObject> waiting = new ArrayList<>();

    @Override
    public void load() {
        CallNotifier.ensureChannels(getContext());
        appContext = getContext().getApplicationContext();
        List<JSObject> pending;
        synchronized (waiting) {
            loaded = this;
            pending = new ArrayList<>(waiting);
            waiting.clear();
            // A kept answer is this page's from here: its wait is left to it while it listens
            for (JSObject ev : pending) {
                if ("answer".equals(ev.getString("type"))) ringTimeout.handTo(ev.getString("callId"), this);
            }
        }
        for (JSObject ev : pending) notifyListeners(EVENT, ev, true);
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (waiting) {
            if (loaded == this) loaded = null;
        }
    }

    /** A call event {callId, type}. */
    public static JSObject event(String callId, String type) {
        JSObject ev = new JSObject();
        ev.put("callId", callId);
        ev.put("type", type);
        return ev;
    }

    /**
     * Sends ev to the page; keep holds it until the page listens. An answer
     * turns its call's ring into the wait for a page to take it
     * (CallRingTimeout.FOLLOW_MS), owned by the plugin loaded now.
     */
    public static void emit(JSObject ev, boolean keep) {
        CallPlugin p;
        synchronized (waiting) {
            p = loaded;
            if ("answer".equals(ev.getString("type"))) {
                String callId = ev.getString("callId");
                endUnfollowed(ringTimeout.answer(callId, p), callId, CallRingTimeout.FOLLOW_MS);
            }
            if (p == null) {
                if (keep) waiting.add(ev);
                return;
            }
        }
        p.notifyListeners(EVENT, ev, keep);
    }

    /** Whether a loaded plugin has a page listening to its events. */
    static boolean listening() {
        return listener() != null;
    }

    /** The loaded plugin when a page listens to its events, else null. */
    private static CallPlugin listener() {
        CallPlugin p = loaded;
        return p != null && p.hasListeners(EVENT) ? p : null;
    }

    /**
     * Turns an Answer of a call notification into the "answer" event, kept
     * until the page listens. Called by MainActivity for each launch
     * intent, after its first guarded read of the extras; an intent that is
     * not an Answer of the call held now changes nothing. With created (the
     * intent that created the activity), the answer is also kept for the
     * page's boot (takeLaunchAnswer); an intent reaching a running activity
     * finds its page listening.
     */
    public static void takeAnswer(Context c, Intent intent, boolean created) {
        String callId = CallNotifier.takeAnswer(intent);
        if (callId == null || !callId.equals(CallSession.currentId())) return;
        CallNotifier.cancelIncoming(c);
        if (created) launchAnswer.keep(callId);
        emit(event(callId, "answer"), true);
    }

    /**
     * {callId}: the Answer that created the activity, when its call is the
     * one held now; null otherwise. Given once. The page that takes it
     * follows the call from here: its wait stops.
     */
    @PluginMethod
    public void takeLaunchAnswer(PluginCall call) {
        JSObject ret = new JSObject();
        String callId = launchAnswer.take(CallSession.currentId());
        if (callId != null) ringTimeout.stop(callId);
        ret.put("callId", callId == null ? JSObject.NULL : callId);
        call.resolve(ret);
    }

    /**
     * {callId}: the call held now (CallSession), null without one. The page
     * reads it before a kept answer joins: a kept event outlives its call.
     */
    @PluginMethod
    public void heldCall(PluginCall call) {
        JSObject ret = new JSObject();
        String callId = CallSession.currentId();
        ret.put("callId", callId == null ? JSObject.NULL : callId);
        call.resolve(ret);
    }

    private CallBackend backend() {
        return CallBackend.shared(getContext());
    }

    @PluginMethod
    public void startOutgoing(PluginCall call) {
        begin(call, false);
    }

    @PluginMethod
    public void reportIncoming(PluginCall call) {
        begin(call, true);
    }

    /**
     * Claims the line for the call and hands it to the backend; {ok: false}
     * when another call holds the line, there is no backend, or the
     * platform refuses the call. A begin for the call that already holds
     * the line (a page reloaded while it rings or runs) answers {ok: true}
     * and touches neither its session nor the backend: Telecom refuses a
     * second ringing call, and a refusal would roll back the live one.
     * Only a begin that claimed the line rolls it back. A page that reports
     * the ringing call again owns its ring from then on.
     */
    private void begin(PluginCall call, boolean incoming) {
        String callId = call.getString("callId");
        if (callId == null) {
            call.reject("missing callId");
            return;
        }
        CallBackend b = backend();
        JSObject ret = new JSObject();
        if (b == null || !CallRegistry.get().begin(callId)) {
            boolean same = b != null && callId.equals(CallRegistry.get().current());
            if (same && incoming) endUnfollowed(ringTimeout.ringAgain(callId, this), callId, CallRingTimeout.RING_MS);
            ret.put("ok", same);
            call.resolve(ret);
            return;
        }
        boolean silent = incoming && Boolean.TRUE.equals(call.getBoolean("silent", false));
        JSObject session = call.getObject("session");
        CallSession.hold(callId, call.getString("name", ""), CallLabels.from(call.getObject("labels")),
            incoming, silent,
            session == null ? null : session.getString("odooUrl"),
            session == null ? null : session.getString("database"),
            session == null ? null : session.getString("sessionId"));
        boolean ok;
        try {
            ok = incoming ? b.reportIncoming(callId, silent) : b.startOutgoing(callId);
        } catch (RuntimeException e) {
            ok = false;
        }
        if (!ok) {
            CallSession.drop(callId);
            CallRegistry.get().end(callId);
        } else if (incoming) {
            endUnfollowed(ringTimeout.ring(callId, this), callId, CallRingTimeout.RING_MS);
        }
        ret.put("ok", ok);
        call.resolve(ret);
    }

    /**
     * After ms, ends callId as missed through the backend when its ring or
     * wait `token` (0: none armed) still runs, the call is still held, and
     * its owner is not the page listening then (CallRingTimeout.expire).
     */
    private static void endUnfollowed(long token, String callId, long ms) {
        if (token == 0) return;
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            if (!ringTimeout.expire(token, CallSession.currentId(), listener())) return;
            Context app = appContext;
            CallBackend b = app == null ? null : CallBackend.shared(app);
            if (b != null) b.end(callId, "missed");
        }, ms);
    }

    @PluginMethod
    public void setState(PluginCall call) {
        String callId = call.getString("callId");
        String state = call.getString("state");
        if (callId == null || !isState(state)) {
            call.reject("bad state");
            return;
        }
        // The page follows the call from here: it rings no more, or its own timer ends it
        ringTimeout.stop(callId);
        CallBackend b = backend();
        if (b != null) b.setState(callId, state, Boolean.TRUE.equals(call.getBoolean("micLive", false)));
        call.resolve();
    }

    private static boolean isState(String s) {
        return "dialing".equals(s) || "connecting".equals(s) || "active".equals(s) || "held".equals(s);
    }

    @PluginMethod
    public void setMuted(PluginCall call) {
        String callId = call.getString("callId");
        CallBackend b = backend();
        if (callId != null && b != null) b.setMuted(callId, Boolean.TRUE.equals(call.getBoolean("muted", false)));
        call.resolve();
    }

    @PluginMethod
    public void requestEndpoint(PluginCall call) {
        boolean neverAsked = getPermissionState(BLUETOOTH) == PermissionState.PROMPT;
        if (CallRoutes.asksBluetooth(Build.VERSION.SDK_INT, call.getString("endpointId"), neverAsked)) {
            requestPermissionForAlias(BLUETOOTH, call, "bluetoothAnswered");
            return;
        }
        switchEndpoint(call);
    }

    /** The answer to BLUETOOTH_CONNECT, granted or not: the Bluetooth route is requested all the same. */
    @PermissionCallback
    private void bluetoothAnswered(PluginCall call) {
        switchEndpoint(call);
    }

    private void switchEndpoint(PluginCall call) {
        String callId = call.getString("callId");
        String endpointId = call.getString("endpointId");
        CallBackend b = backend();
        if (callId == null || endpointId == null || b == null || !b.requestEndpoint(callId, endpointId)) {
            call.reject("unknown endpoint");
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void end(PluginCall call) {
        String callId = call.getString("callId");
        if (callId == null) {
            call.reject("missing callId");
            return;
        }
        String cause = call.getString("cause");
        ringTimeout.stop(callId);
        CallBackend b = backend();
        if (b != null) b.end(callId, CallCauses.isKnown(cause) ? cause : "error");
        else {
            CallSession.drop(callId);
            CallRegistry.get().end(callId);
        }
        call.resolve();
    }
}
