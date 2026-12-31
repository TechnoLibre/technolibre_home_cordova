package ca.erplibre.home.streamdeck;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Base64;
import android.util.Log;
import android.view.ViewTreeObserver;
import android.webkit.WebView;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

import ca.erplibre.home.BatteryExemption;
import ca.erplibre.home.audio.PlaybackLevels;
import ca.erplibre.home.media.DeckPlayerBridge;
import ca.erplibre.home.streamdeck.encoder.ImageEncoder;
import ca.erplibre.home.streamdeck.events.EventEmitter;
import ca.erplibre.home.streamdeck.leds.NeoLedConfig;
import ca.erplibre.home.streamdeck.leds.NeoLedUsable;
import ca.erplibre.home.streamdeck.usb.AttachedDevice;
import ca.erplibre.home.streamdeck.usb.DeviceDetachedException;
import ca.erplibre.home.streamdeck.usb.UsbHotplugReceiver;
import ca.erplibre.home.streamdeck.usb.UsbPermissionRequester;

/**
 * Capacitor plugin entry. Maintains one DeckSession per connected Stream Deck,
 * keyed by USB device name internally and exposed by serial number to JS.
 * With the screen off and the deck kept lit through the sleep, it runs the
 * media keys itself on the player, turns the pages of the deck's layout
 * and writes its keys (routeKey, NativeMediaRoute, NativeKeyMap), and
 * draws the Neo's strip (paintNativeStrip): the WebView suspends the page
 * about a minute after the screen goes off.
 */
@CapacitorPlugin(name = "StreamDeckPlugin")
public class StreamDeckPlugin extends Plugin implements UsbHotplugReceiver.Listener {

    private static final String TAG = "StreamDeckPlugin";

    private UsbManager usb;
    private UsbHotplugReceiver hotplug;
    private UsbPermissionRequester permissions;

    /** Open sessions by USB device name and by serial. A session leaves it
     *  from its own close(), whoever closed it, so a deck whose reader
     *  failed can be attached again. */
    private final SessionRegistry<DeckSession> registry =
        new SessionRegistry<>(new SessionRegistry.Hooks<DeckSession>() {
            @Override public boolean isOpen(DeckSession s) { return s.isOpen(); }
            @Override public void connected(DeckSession s) {
                // Under the registry monitor, so it precedes the policy's
                // closed() for this session, which runs after unregister.
                reattach.registered(s.device().getDeviceName());
                // The spec's payload: JS caches the deck from `info`
                // without a getDeckInfo round-trip.
                JSObject ev = new JSObject();
                ev.put("deckId", s.serial());
                ev.put("info", infoOf(s));
                emitter.emit("deckConnected", ev);
                // The native media path runs only with a deck to serve; a
                // deck (re)opened holds none of the keys written before.
                String deckId = s.serial();
                mainHandler.post(() -> {
                    nativeKeys.forgetPainted(deckId);
                    nativeMediaChanged();
                    scheduleNativeKeys();
                });
                NeoLedThread leds = neoLeds;
                // A replugged Neo starts dark: written again in full.
                if (leds != null && s.spec().touchPoints > 0) leds.driver.connected(s.serial());
            }
            @Override public void disconnected(DeckSession s, String reason) {
                JSObject ev = new JSObject();
                ev.put("deckId", s.serial());
                if (reason != null) ev.put("reason", reason);
                emitter.emit("deckDisconnected", ev);
                // The page forgets the deck's layout and touch points: so
                // does the plugin, so a deck plugged again is the page's
                // until it hands them anew.
                pageWrites.forget(s.serial());
                mainHandler.post(StreamDeckPlugin.this::nativeMediaChanged);
            }
        });
    /** Last attach error per USB device name — surfaced via listAllUsbDevices
     * so the diagnostic UI can show why a known device is not in listDecks
     * even when the failure event was emitted before any listener attached. */
    private final Map<String, String> lastAttachError = new HashMap<>();
    /** Reason of the last session close per USB device name, for
     *  getSessionHealth; guarded by itself. */
    private final Map<String, String> lastCloseReason = new HashMap<>();

    /** Pending detach close jobs, keyed by USB deviceName. Detach events
     *  are debounced — some Android stacks fire detach immediately
     *  followed by a fresh attach (transient enumeration). Closing the
     *  session synchronously on detach + opening a new one on attach
     *  causes the reader thread to die mid-flight and surfaces as
     *  "buttons work once then stop". */
    private final Map<String, Runnable> pendingCloseJobs = new HashMap<>();
    private static final long DETACH_DEBOUNCE_MS = 250L;
    /** The Neo strip drawn natively counts the time each second. */
    private static final long STRIP_TICK_MS = 1_000L;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    /** The screen going on and off, sent to JS as screenChanged {on,
     *  locked}: the controller dims the decks with the screen, not with
     *  the page, and keeps their private surfaces dark while locked. The
     *  user unlocking is sent as lockChanged {locked}, the lock read then,
     *  and resyncs the lock poll, whose next reading goes out whatever it
     *  is. The screen drives the lock poll too. */
    private final ScreenWatch screenWatch = new ScreenWatch(new ScreenWatch.Listener() {
        @Override
        public void screen(boolean on) {
            boolean locked = deviceLocked();
            StreamDeckPlugin.this.screenOn = on;
            StreamDeckPlugin.this.locked = locked;
            StreamDeckPlugin.this.nativeMediaChanged();
            StreamDeckPlugin.this.lockPoll.screen(on);
            JSObject ev = new JSObject();
            ev.put("on", on);
            ev.put("locked", locked);
            // Qualified: the emitter field is declared further down.
            StreamDeckPlugin.this.emitter.emit("screenChanged", ev);
        }

        @Override
        public void userPresent() {
            boolean locked = deviceLocked();
            StreamDeckPlugin.this.locked = locked;
            StreamDeckPlugin.this.nativeMediaChanged();
            StreamDeckPlugin.this.lockPoll.resync();
            JSObject ev = new JSObject();
            ev.put("locked", locked);
            StreamDeckPlugin.this.emitter.emit("lockChanged", ev);
        }
    });

    /** Reopens a deck whose session closed itself; see ReattachPolicy. */
    private final ReattachPolicy reattach = new ReattachPolicy(SystemClock::elapsedRealtime);
    /** Decks a restartSessions reopens once their close outlasts its wait. */
    private final RestartReopen restartReopen = new RestartReopen();
    /** The Neo touch point LEDs; created in load(), stopped by handleOnDestroy. */
    private volatile NeoLedThread neoLeds;

    /** Runs the retries; created in load(), shut down by stopReattach(). */
    private volatile ScheduledExecutorService reattachTimer;
    /** The retry waiting on reattachTimer, by USB device name. */
    private final ReattachTimers reattachTimers = new ReattachTimers((task, delayMs) -> {
        ScheduledExecutorService timer = this.reattachTimer;
        if (timer == null) return null;
        try {
            ScheduledFuture<?> f = timer.schedule(task, delayMs, TimeUnit.MILLISECONDS);
            return () -> f.cancel(false);
        } catch (RejectedExecutionException e) {
            return null;  // shut down: the plugin is going away
        }
    });

    /** Single shared partial wake lock — held while the keepAwake option
     *  is on and at least one session is open, so the USB bus doesn't
     *  suspend after the first interrupt-IN event. updateWakeLock()
     *  is the only place that takes or drops it. */
    private PowerManager.WakeLock wakeLock;
    /** Both off by default; see DeckPowerOptions. */
    private DeckPowerOptions power;

    /** "A deck press brings the paused app forward, over a lit screen
     *  too" — armed by the JS side with the deck kept lit during sleep,
     *  via setWakeOnKeyPress. A press lights a screen off only with
     *  showOverLockScreen on, armed or not (see
     *  DeckPowerOptions.bringAppForwardOnKeyPress and
     *  wakeScreenOnKeyPress). Static so the per-session
     *  keyPressHook can read it without holding a reference to the plugin. */
    private static volatile boolean wakeOnKeyPress = false;
    /** "A deck press with the screen off may turn it on" (with
     *  showOverLockScreen) — on unless the JS side keeps the deck lit for
     *  the music only, where the phone stays asleep; set with
     *  setWakeOnKeyPress's screenOff, which DeckPowerOptions stores too,
     *  and read back from it by load(). */
    private static volatile boolean wakeWhenScreenOff = true;

    /** Whether a deck press with the screen off may turn it on, as last
     *  set by setWakeOnKeyPress's screenOff; true until set. Read by
     *  MediaKeyActivity, which a deck press starts too. */
    public static boolean screenOffWakeArmed() { return wakeWhenScreenOff; }

    /** What the deck does while the phone sleeps ("off", "lit" or
     *  "media"), from setWakeOnKeyPress; read by the USB reader
     *  (routeKey). */
    private volatile String deckSleep = NativeMediaRoute.MODE_OFF;
    /** Whether the screen is on, from ScreenWatch and load(); read by the
     *  USB reader (routeKey). */
    private volatile boolean screenOn = true;
    /** Whether the phone is locked (deviceLocked), read with each screen
     *  change, unlock and lock poll reading, the lock the page is told of,
     *  and by load(); read by the USB reader (routeKey). */
    private volatile boolean locked;
    /** Every page of each deck's layout and the page it shows
     *  (setNativeMediaKeys); the USB reader turns its pages (routeKey). */
    private final NativeKeyMap nativeKeys = new NativeKeyMap();
    /** Whether the keys run natively now (NativeMediaRoute.active), as
     *  last applied by nativeMediaChanged on the main looper, and the
     *  page's key and strip writes it drops meanwhile; read by the
     *  plugin's thread with each page write and layout. */
    private final PageWriteGate pageWrites = new PageWriteGate(nativeKeys);
    /** The player the media keys drive natively, made at first use. Main
     *  looper only. */
    private DeckPlayerBridge nativePlayer;
    /** Whether writeNativeKeys is posted already; main looper only. */
    private boolean nativeKeysPosted;
    /** writeNativeKeys, posted once for any number of changes before it runs. */
    private final Runnable nativeKeysWrite = () -> {
        nativeKeysPosted = false;
        writeNativeKeys();
    };
    /** The page's « Track {index} of {count} », sent with setNativeMediaKeys. */
    private volatile String nativeTrackOf;
    /** deckId → the Neo strip frame last written natively (NeoStripView.frame,
     *  "" for black). Main looper only. */
    private final Map<String, String> stripFrames = new HashMap<>();
    /** The strip's next tick, each second while the music plays natively. */
    private final Runnable stripTick = this::paintNativeStrip;
    /** The check, PAGE_PROBE_MS after the screen went off with the deck
     *  kept lit, of whether the page still runs (probePage). */
    private final Runnable pageProbe = this::probePage;
    /** How long after the screen goes off probePage asks the page. */
    private static final long PAGE_PROBE_MS = 90_000L;
    /** How long probePage waits for the page's answer. */
    private static final long PAGE_ANSWER_MS = 3_000L;
    /** True between handleOnPause and handleOnResume — the only window
     *  where the wake-on-press path should actually fire an intent.
     *  Without this gate every press would relaunch MainActivity even
     *  while the user is already looking at the app. */
    private static volatile boolean activityPaused = false;

    /** How long the app has held the screen, resumed, focused and alone
     *  on it; fed on the main thread by handleOnResume, handleOnPause,
     *  focusWatch and endWaitsOfGoneConfirm. */
    private final FocusSpan focusSpan = new FocusSpan();
    /** Ends the hotplug waits whose system confirmation is gone. */
    private final Runnable confirmCheck = this::endWaitsOfGoneConfirm;
    /** Window focus changes of the activity, into focusSpan; registered
     *  in load(). */
    private final ViewTreeObserver.OnWindowFocusChangeListener focusWatch = hasFocus -> {
        long now = SystemClock.elapsedRealtime();
        onFocusSpan(focusSpan.shared(inMultiWindow(), now) | focusSpan.focused(hasFocus, now));
    };

    /** keyChanged goes through here: held while no JS key handler has
     *  said it listens (keyListenerReady), delivered once one has, marked
     *  held: true, so the page does not take it for a press it receives
     *  late (its atMs is older). A launch by USB attach lets the reader
     *  see a press before the page subscribes. Closed again by a page load
     *  (removeAllListeners). */
    private final KeyEventGate<JSObject> keyGate = new KeyEventGate<>(
        new KeyEventGate.Sink<JSObject>() {
            @Override public void deliver(JSObject ev) { notifyListeners("keyChanged", ev); }
            @Override public void deliverHeld(JSObject ev) {
                ev.put("held", true);
                notifyListeners("keyChanged", ev);
            }
        },
        KeyEventGate.MAX_HELD, KeyEventGate.MAX_AGE_MS);

    private final EventEmitter emitter = (name, data) -> {
        if ("keyChanged".equals(name)) {
            routeKey(data);
            keyGate.submit(data, SystemClock.elapsedRealtime());
        } else {
            if ("neoTouched".equals(name)) routeTouch(data);
            notifyListeners(name, data);
        }
    };

    /** The lock read each second while JS watches it (watchLock) and the
     *  screen is on, on the main thread; each reading LockPoll sends (a
     *  change, or locked) reaches JS as lockChanged {locked}. */
    private final LockPoll lockPoll = new LockPoll(
        this::deviceLocked,
        (task, delayMs) -> {
            mainHandler.postDelayed(task, delayMs);
            return () -> mainHandler.removeCallbacks(task);
        },
        locked -> {
            this.locked = locked;
            nativeMediaChanged();
            JSObject ev = new JSObject();
            ev.put("locked", locked);
            this.emitter.emit("lockChanged", ev);
        });

    /** The bridge calls this on every page load, before the page's
     *  scripts run: key events wait for the new page's keyListenerReady. */
    @Override
    public void removeAllListeners() {
        keyGate.close();
        super.removeAllListeners();
    }

    /** The JS key handler is subscribed to keyChanged: deliver the key
     *  events held since launch or the last page load, at most
     *  KeyEventGate.MAX_HELD and none older than MAX_AGE_MS, then every
     *  later one directly. Resolves {delivered, dropped}. */
    @PluginMethod
    public void keyListenerReady(PluginCall call) {
        KeyEventGate.Release r = keyGate.open(SystemClock.elapsedRealtime());
        if (r.delivered > 0 || r.dropped > 0) {
            Log.i(TAG, "keyChanged held before the page listened: delivered "
                + r.delivered + ", dropped " + r.dropped);
        }
        JSObject ret = new JSObject();
        ret.put("delivered", r.delivered);
        ret.put("dropped", r.dropped);
        call.resolve(ret);
    }

    @Override
    public void load() {
        Context ctx = getContext();
        usb = (UsbManager) ctx.getSystemService(Context.USB_SERVICE);
        permissions = new UsbPermissionRequester(ctx, usb);
        power = DeckPowerOptions.of(ctx);
        wakeWhenScreenOff = power.screenOffWakeArmed();
        reattachTimer = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "deck-reattach");
            t.setDaemon(true);
            return t;
        });
        neoLeds = new NeoLedThread(registry);
        hotplug = new UsbHotplugReceiver(this);
        hotplug.attach(ctx);
        screenWatch.attach(ctx);
        screenOn = screenOnNow();
        locked = deviceLocked();
        lockPoll.screen(screenOn);
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ErpLibre:StreamDeck");
            wakeLock.setReferenceCounted(false);
        } catch (Throwable t) {
            Log.w(TAG, "wake lock init failed: " + t.getMessage());
        }
        // The lifecycle service runs only to receive onTaskRemoved on
        // swipe-from-recents — the Activity lifecycle does not guarantee
        // onDestroy on that path, so handleOnDestroy alone leaves the deck
        // painted with the last tile. The service has no other duties.
        // Arm the wake-on-keypress path: every keyChanged in DeckSession
        // calls this hook, which only does something when the user
        // opted in (wakeOnKeyPress), the activity is currently paused
        // (locked screen / backgrounded), and the screen is lit already
        // or showOverLockScreen lets the press light it. The hook runs on
        // the main thread: PowerManager and startActivity are binder calls,
        // kept off the USB reader's path for each key report.
        DeckSession.setKeyPressHook(() -> mainHandler.post(this::onDeckKeyPressed));
        StreamDeckLifecycleService.setTaskRemovedHandler(() -> {
            stopReattach();
            resetAllSessions();
        });
        try {
            ctx.startService(new Intent(ctx, StreamDeckLifecycleService.class));
        } catch (Throwable t) {
            Log.w(TAG, "startService(StreamDeckLifecycleService) failed: " + t.getMessage());
        }
        watchWindowFocus(true);
        scanExistingDevices();
    }

    @Override
    protected void handleOnPause() {
        activityPaused = true;
        focusSpan.resumed(false, SystemClock.elapsedRealtime());
        super.handleOnPause();
    }

    /** focusWatch on the activity's window, {@code on} or off. The decor
     *  view's observer outlives its attachment: one taken before the
     *  window is attached merges into the window's own. */
    private void watchWindowFocus(boolean on) {
        android.app.Activity activity = getActivity();
        if (activity == null || activity.getWindow() == null) return;
        ViewTreeObserver vto = activity.getWindow().getDecorView().getViewTreeObserver();
        if (!vto.isAlive()) return;
        if (on) vto.addOnWindowFocusChangeListener(focusWatch);
        else vto.removeOnWindowFocusChangeListener(focusWatch);
    }

    /** True while the activity shares the screen (split screen, freeform
     *  windows): there the system's confirmation can stay up in another
     *  window while the app is resumed and focused. */
    private boolean inMultiWindow() {
        android.app.Activity activity = getActivity();
        return activity != null && activity.isInMultiWindowMode();
    }

    /** A span of focusSpan {@code started}: endWaitsOfGoneConfirm runs once
     *  it may have lasted FocusSpan.SETTLE_MS. */
    private void onFocusSpan(boolean started) {
        if (!started) return;
        mainHandler.removeCallbacks(confirmCheck);
        mainHandler.postDelayed(confirmCheck, FocusSpan.SETTLE_MS);
    }

    /**
     * A hotplug attach waits for the system's confirmation, an activity
     * that takes the screen from the app. The app holding the screen again
     * for FocusSpan.SETTLE_MS means that confirmation is gone: accepted, its
     * grant completes the wait; cancelled or dismissed, nothing grants the
     * permission, so the wait fails permission_missing now rather than
     * after 30 s, and its journal line names the request permission
     * button. No dialog follows: the next comes from a new plug or that
     * button. A wait started during the span keeps waiting, its
     * confirmation possibly not up yet; with a locked phone, the app does
     * not hold the screen while the confirmation is still up. Nor does it
     * in multi-window mode (inMultiWindow), read on each resume and focus
     * change and again here: a span that began on a full screen ends once
     * the app shares it.
     */
    private void endWaitsOfGoneConfirm() {
        if (permissions == null) return;
        long now = SystemClock.elapsedRealtime();
        onFocusSpan(focusSpan.shared(inMultiWindow(), now));
        long since = focusSpan.settledSince(now);
        if (since < 0) return;
        permissions.confirmGone(since);
    }

    /**
     * A permission granted while the app was away, by the system's
     * confirmation or the settings, completes the request still waiting on
     * it. Then every permitted deck that nothing holds is opened
     * (ReattachPlan.returnDecks): one whose attach ended for lack of the
     * permission, or whose retries were given up for its permission.
     * A deck given up after its reopens failed stays closed, since
     * reopening it would start its retries over on each resume, and so
     * does a deck whose last attach failed to open it. A deck still without
     * permission is left alone, since opening it would raise the dialog;
     * its permissionDenied line says how to grant it. Off the main thread:
     * opening a deck makes EP0 transfers.
     */
    @Override
    protected void handleOnResume() {
        activityPaused = false;
        long now = SystemClock.elapsedRealtime();
        onFocusSpan(focusSpan.shared(inMultiWindow(), now) | focusSpan.resumed(true, now));
        super.handleOnResume();
        runOffMain("deck-resume", () -> {
            if (permissions == null || usb == null) return;
            permissions.recheck();
            List<String> opened = attachReturnDeckNames(null);
            if (!opened.isEmpty()) Log.i(TAG, "resume: opening idle deck(s) " + opened);
        });
    }

    /**
     * The USB_DEVICE_ATTACHED intent of the manifest filter, delivered to
     * the running activity (singleTask) and, through BridgeActivity.load,
     * at a cold start too. Android sends it once the user accepted its
     * confirmation for the device, or at once when "always open" was ticked
     * for it: either way the permission is held. A request waiting on that
     * permission completes and opens the deck; with none waiting, the
     * deck is opened here if ReattachPlan.returnDecks picks it, as on
     * resume. Another app can send the same action with any extra:
     * AttachedDevice.of reads it, and an unreadable one is skipped.
     */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent == null || !UsbManager.ACTION_USB_DEVICE_ATTACHED.equals(intent.getAction())) {
            return;
        }
        UsbDevice device = AttachedDevice.of(
            () -> intent.getParcelableExtra(UsbManager.EXTRA_DEVICE),
            UsbDevice.class,
            e -> Log.w(TAG, "attach intent extras: " + e));
        if (device == null || !DeckRegistry.isElgato(device.getVendorId())) return;
        runOffMain("deck-attach-intent", () -> {
            if (permissions == null || usb == null) return;
            permissions.recheck();
            List<String> opened =
                attachReturnDeckNames(Collections.singleton(device.getDeviceName()));
            if (!opened.isEmpty()) Log.i(TAG, "attach intent: opening " + opened);
        });
    }

    /** {@code task} on a daemon thread of its own: opening a deck makes EP0
     *  transfers, which the main thread cannot wait for. */
    private static void runOffMain(String threadName, Runnable task) {
        DeckOpenThread.start(threadName, task);
    }

    @Override
    protected void handleOnDestroy() {
        mainHandler.removeCallbacks(confirmCheck);
        watchWindowFocus(false);
        stopReattach();
        DeckSession.setKeyPressHook(null);
        if (hotplug != null) hotplug.detach(getContext());
        screenWatch.detach(getContext());
        lockPoll.watch(false);
        mainHandler.removeCallbacks(stripTick);
        mainHandler.removeCallbacks(pageProbe);
        if (nativePlayer != null) nativePlayer.release();
        if (permissions != null) permissions.close();
        NeoLedThread leds = neoLeds;
        neoLeds = null;
        if (leds != null) leds.stop();
        resetAllSessions();
        closeSessions(registry.sessions(), "app_destroyed", DeckSession.CLOSE_WAIT_MS);
        StreamDeckLifecycleService.setTaskRemovedHandler(null);
        if (wakeLock != null) {
            try { if (wakeLock.isHeld()) wakeLock.release(); }
            catch (Throwable ignored) { /* ignore */ }
        }
    }

    /**
     * Best-effort blank-every-deck. Called on both handleOnDestroy and
     * the lifecycle service's onTaskRemoved so a swipe-from-recents (which
     * may skip onDestroy) still clears the LCDs. reset() is a synchronous
     * feature-report write that bypasses the writer queue, so it lands
     * even when image jobs are still pending. Failures are logged and
     * never propagated — at this point we may be racing the OS killing
     * the process and a crash here would surface as a misleading ANR.
     */
    private void resetAllSessions() {
        for (DeckSession s : registry.sessions()) {
            try { s.reset(); }
            catch (Throwable t) {
                Log.w(TAG, "reset failed for " + s.serial() + ": " + t.getMessage());
            }
            // reset() blanks the keys only: the touch point LEDs go dark here.
            for (int i = 0; i < s.spec().touchPoints; i++) {
                try { s.setTouchPointColor(i, 0); }
                catch (Throwable t) {
                    Log.w(TAG, "touch point " + i + " off failed for " + s.serial() + ": " + t.getMessage());
                }
            }
        }
    }

    /**
     * Closes {@code sessions} side by side, each on its own thread, and
     * waits for them at most {@code boundMs}, 0 for not at all; see
     * ParallelClose. A close blocks while its session's workers end, which
     * neither the main thread nor the shared plugin thread can afford.
     */
    private void closeSessions(List<DeckSession> sessions, String reason, long boundMs) {
        List<Runnable> closes = new ArrayList<>();
        for (DeckSession s : sessions) closes.add(() -> s.close(reason));
        int running = ParallelClose.run(closes, "deck-close", boundMs);
        if (running > 0 && boundMs > 0) {
            Log.w(TAG, running + " session close(s) still running after " + boundMs
                + " ms (" + reason + ")");
        }
    }

    private void scanExistingDevices() {
        for (UsbDevice d : usb.getDeviceList().values()) {
            if (!DeckRegistry.isElgato(d.getVendorId())) continue;
            attach(d, true);
        }
    }

    /**
     * Hotplug attach. Shows no permission dialog: for every known deck the
     * manifest's USB_DEVICE_ATTACHED filter makes Android raise its own
     * confirmation (see UsbDeviceFilterTest), which grants the permission
     * when accepted, or grants it silently once "always open" was ticked.
     * A dialog of the plugin's beside it is a second one, and the dialog
     * left unanswered never reports back. The attach waits for that grant
     * instead, 30 s at most; past that it fails permission_missing, and
     * the attach intent, the next resume or the request permission button
     * opens the deck. A confirmation cancelled or dismissed fails it
     * permission_missing sooner, once the app holds the screen again
     * (endWaitsOfGoneConfirm).
     */
    @Override
    public void onDeckAttached(UsbDevice device) {
        attach(device, false);
    }

    /**
     * Reserve, obtain the permission, open, register: the one path that
     * opens a deck. Without the permission, {@code showDialog} asks for it
     * through the system dialog; false waits for a grant from another path
     * (UsbPermissionRequester.awaitGrant). The open runs on the thread
     * DeckOpenThread picks: the caller when the permission is held already
     * and the caller is not the main thread, a thread of its own otherwise.
     */
    private void attach(UsbDevice device, boolean showDialog) {
        final String name = device.getDeviceName();

        // Cancel any in-flight detach close — the device just bounced
        // (transient enumeration) and we want to keep the existing
        // session alive instead of churning through a close+reopen.
        Runnable pending;
        synchronized (pendingCloseJobs) { pending = pendingCloseJobs.remove(name); }
        if (pending != null) {
            mainHandler.removeCallbacks(pending);
            Log.i(TAG, "attach: cancelled pending close for " + name + " (transient detach)");
        }

        DeckSpec spec = DeckRegistry.lookup(device.getProductId());
        if (spec == null) {
            Log.w(TAG, "unknown Elgato product 0x" + Integer.toHexString(device.getProductId()));
            String reason =
                "unknown_product:0x" + Integer.toHexString(device.getProductId())
                + " (manufacturer=" + (device.getManufacturerName() != null ? device.getManufacturerName() : "?")
                + ", product=" + (device.getProductName() != null ? device.getProductName() : "?")
                + ")";
            recordAttachError(name, reason);
            JSObject ev = new JSObject();
            ev.put("deckId", "");
            ev.put("reason", reason);
            emitter.emit("permissionDenied", ev);
            return;
        }

        // Idempotent: the reservation is held from here until the session
        // is registered or the attempt fails. A second attach meanwhile —
        // hotplug noise, a debounced bounce, or requestPermissionForUsb
        // resolving the same permission future — is refused instead of
        // opening a parallel session that would steal the interface from
        // the first and orphan its threads. An open session is reused.
        if (!registry.reserve(name)) {
            Log.i(TAG, "attach: " + name + " already open or opening — skipping");
            return;
        }
        CompletableFuture<Boolean> permitted = showDialog
            ? permissions.request(device)
            : permissions.awaitGrant(device);
        // Never on the thread that completes the permission: see
        // DeckOpenThread.
        Executor opener = DeckOpenThread.choose(permitted.isDone(),
            Looper.myLooper() == Looper.getMainLooper());
        permitted.whenCompleteAsync((granted, err) -> {
            if (causeOf(err) instanceof DeviceDetachedException) {
                // The detach close job released the reservation already,
                // and a device back under this name may hold a new one.
                Log.i(TAG, "attach: " + name + " unplugged while waiting for its permission");
                return;
            }
            if (err != null || granted == null || !granted) {
                // Recorded before the release: ReattachPlan.returnDecks
                // reads the failure of a deck it finds free.
                String reason = err != null ? causeOf(err).getMessage() : "permission_denied";
                recordAttachError(name, reason);
                registry.release(name);
                applyReattach(name, "", reattach.attachFailed(name, reason));
                JSObject ev = new JSObject();
                ev.put("deckId", "");
                ev.put("reason", reason);
                emitter.emit("permissionDenied", ev);
                return;
            }
            DeckSession session = new DeckSession(spec, device, emitter, this::onSessionClosed);
            try {
                session.open(usb);
                if (!registry.register(name, session.serial(), session)) {
                    // Detached while opening, or closed itself before
                    // registration: nothing stays registered, and an
                    // open session here would run without an owner.
                    Log.w(TAG, "attach: " + name + " left while opening — closing");
                    closeSessions(Collections.singletonList(session), "usb_lost", 0);
                    return;
                }
                synchronized (lastAttachError) { lastAttachError.remove(name); }
                // Read after registering: setPowerOptions reaches every
                // registered session, so a change in between is not lost.
                session.setHeartbeat(power.heartbeat());
                updateWakeLock();
            } catch (DeckSession.DeckOpenException e) {
                String reason = e.getMessage();
                recordAttachError(name, reason);
                registry.release(name);
                applyReattach(name, readableSerial(device), reattach.attachFailed(name, reason));
                JSObject ev = new JSObject();
                ev.put("deckId", "");
                ev.put("reason", reason);
                emitter.emit("permissionDenied", ev);
            } catch (Throwable t) {
                String reason = "open_unexpected:" + t.getClass().getSimpleName()
                    + ":" + t.getMessage();
                recordAttachError(name, reason);
                registry.release(name);
                closeSessions(Collections.singletonList(session), "open_failed", 0);
                applyReattach(name, readableSerial(device), reattach.attachFailed(name, reason));
                JSObject ev = new JSObject();
                ev.put("deckId", "");
                ev.put("reason", reason);
                emitter.emit("permissionDenied", ev);
            }
        }, opener);
    }

    /** {@code err} without the CompletionException a dependent stage
     *  wraps it in; null stays null. */
    private static Throwable causeOf(Throwable err) {
        return err instanceof CompletionException && err.getCause() != null
            ? err.getCause() : err;
    }

    private String lastAttachErrorOf(String deviceName) {
        synchronized (lastAttachError) { return lastAttachError.get(deviceName); }
    }

    private void recordAttachError(String deviceName, String reason) {
        synchronized (lastAttachError) {
            lastAttachError.put(deviceName, reason);
        }
        Log.w(TAG, "attach failed for " + deviceName + ": " + reason);
    }

    @Override
    public void onDeckDetached(UsbDevice device) {
        final String name = device.getDeviceName();
        // The device is gone: a retry has nothing to open, and the
        // hotplug attach handles its return.
        forgetReattach(name);
        // The restart's late-reopen mark is dropped by the close job only:
        // through a detach and attach bounce, the attach finds the late
        // close still registered and skips, and the mark is what reopens
        // the deck once that close ends. On a real unplug, a close ending
        // inside the debounce finds no device and reopens nothing.
        // Debounce: ThinkPhone (and a few other Android stacks) emit
        // detach + attach in tight succession after the first interrupt
        // event. Closing the session synchronously here would tear the
        // reader thread down and leave subsequent presses unobserved.
        // Schedule the close, and let attach cancel it if the
        // device comes back within DETACH_DEBOUNCE_MS.
        Runnable closeJob = () -> {
            synchronized (pendingCloseJobs) { pendingCloseJobs.remove(name); }
            forgetReattach(name);
            restartReopen.forget(name);
            // An attach still in open() for this device will fail to
            // register and close what it opened; one still waiting for
            // its permission ends quietly (DeviceDetachedException).
            registry.release(name);
            if (permissions != null) permissions.forget(device);
            DeckSession session = registry.byDevice(name);
            if (session != null) {
                Log.i(TAG, "onDeckDetached: closing session for " + name + " (debounce expired)");
                closeSessions(Collections.singletonList(session), "usb_lost", 0);
            }
            updateWakeLock();
        };
        synchronized (pendingCloseJobs) {
            Runnable prev = pendingCloseJobs.put(name, closeJob);
            if (prev != null) mainHandler.removeCallbacks(prev);
        }
        Log.i(TAG, "onDeckDetached: scheduled close for " + name + " in " + DETACH_DEBOUNCE_MS + " ms");
        mainHandler.postDelayed(closeJob, DETACH_DEBOUNCE_MS);
    }

    /**
     * CloseListener of every session, on the thread that closed it — the
     * reader or the writer when the USB pipe failed, whose wake lock update
     * through applyReattach is then a binder call on that thread.
     * Unregistering here, not only on detach, is what lets attach,
     * restartSessions and retryAttach open the same device again. A session
     * that closed itself gets a retry scheduled by ReattachPolicy.
     */
    private void onSessionClosed(DeckSession session, String reason) {
        String name = session.device().getDeviceName();
        synchronized (lastCloseReason) { lastCloseReason.put(name, reason); }
        if (registry.unregister(name, session, reason)) {
            Log.i(TAG, "session for " + name + " closed (" + reason + ") — unregistered");
        }
        // applyReattach updates the wake lock once the retry is pending,
        // so it is not dropped in the gap before the reopen.
        applyReattach(name, session.serial(), reattach.closed(name, reason));
        if (restartReopen.closed(name)) reopenAfterRestart(name);
    }

    /**
     * Opens again a deck whose restart stopped waiting for its close (see
     * RestartReopen), on a thread of its own: this runs inside the close,
     * which a second close() waits for, and an open makes EP0 transfers.
     * A deck unplugged or without permission meanwhile is left alone.
     */
    private void reopenAfterRestart(String name) {
        UsbDevice device = usb.getDeviceList().get(name);
        if (device == null || !usb.hasPermission(device)) return;
        Log.i(TAG, "restartSessions: " + name + " closed after the wait, reopening");
        runOffMain("deck-reopen", () -> attach(device, true));
    }

    /**
     * Act on a ReattachPolicy decision for {@code name}: schedule the
     * retry, or send reattachGaveUp once the attempts are spent; then
     * update the wake lock, held while a deck waits to be reopened.
     * {@code deckId} is the serial last seen, "" when none was read.
     */
    private void applyReattach(String name, String deckId, ReattachPolicy.Decision d) {
        scheduleOrReport(name, deckId, d);
        updateWakeLock();
    }

    private void scheduleOrReport(String name, String deckId, ReattachPolicy.Decision d) {
        if (d.kind == ReattachPolicy.Decision.Kind.RETRY) {
            String which = d.attempt == 0 ? "busy retry"
                : d.attempt + "/" + ReattachPolicy.DELAYS_MS.length;
            Log.i(TAG, "re-attach " + which
                + " of " + name + " in " + d.delayMs + " ms (" + d.reason + ")");
            reattachTimers.schedule(name, d.token, d.delayMs, () -> runReattach(name, d.token));
        } else if (d.kind == ReattachPolicy.Decision.Kind.GIVE_UP) {
            Log.w(TAG, "re-attach of " + name + " given up after " + d.attempt
                + " attempts (" + d.reason + ")");
            JSObject ev = new JSObject();
            ev.put("deckId", deckId != null ? deckId : "");
            ev.put("deviceName", name);
            ev.put("attempts", d.attempt);
            ev.put("reason", d.reason);
            emitter.emit("reattachGaveUp", ev);
        }
    }

    /**
     * A retry's timer fired. Runs only if the policy still holds this
     * retry, then goes through attach — reserve, permission
     * already granted, open, register — so it can never open a second
     * session. A device without permission is not reopened, since that
     * would raise the system dialog, and no later retry would find the
     * permission granted: the policy gives up at once, and the journal
     * line of reattachGaveUp points at the request permission button.
     */
    private void runReattach(String name, long token) {
        reattachTimers.fired(name, token);
        if (!reattach.due(name, token)) return;
        UsbDevice device = usb.getDeviceList().get(name);
        if (device == null) {
            Log.i(TAG, "re-attach of " + name + " dropped: device no longer listed");
            reattach.forget(name);
            updateWakeLock();
            return;
        }
        if (registry.isBusy(name)) {
            // The attach holding the reservation reports its outcome to
            // the policy: registered, or attachFailed.
            Log.i(TAG, "re-attach of " + name + " skipped: already open or opening");
            return;
        }
        if (!usb.hasPermission(device)) {
            applyReattach(name, "",
                reattach.attachFailed(name, ReattachPolicy.PERMISSION_MISSING));
            return;
        }
        attach(device, true);
    }

    /** No retry for {@code name} any more: detached. */
    private void forgetReattach(String name) {
        reattach.forget(name);
        reattachTimers.cancel(name);
        updateWakeLock();
    }

    /** No retry for any deck any more: the plugin is being destroyed. */
    private void stopReattach() {
        reattach.stop();
        restartReopen.clear();
        reattachTimers.cancelAll();
        ScheduledExecutorService timer = reattachTimer;
        if (timer != null) timer.shutdownNow();
    }

    /** Take or drop the partial wake lock to match the keepAwake option,
     *  the open sessions and the decks waiting to be reopened: the retry
     *  timer does not advance while the CPU sleeps. Synchronized: sessions
     *  close on their own threads while the option changes on the plugin
     *  thread. */
    private synchronized void updateWakeLock() {
        if (wakeLock == null || power == null) return;
        boolean want = power.holdWakeLock(!registry.isEmpty() || reattach.reopening());
        try {
            if (want && !wakeLock.isHeld()) wakeLock.acquire();
            else if (!want && wakeLock.isHeld()) wakeLock.release();
        } catch (Throwable t) {
            Log.w(TAG, "wake lock update failed: " + t.getMessage());
        }
    }

    // ─────────────────────────── Plugin methods ──────────────────────────────

    @PluginMethod
    public void listDecks(PluginCall call) {
        JSArray arr = new JSArray();
        for (DeckSession s : registry.sessions()) arr.put(infoOf(s));
        JSObject r = new JSObject();
        r.put("decks", arr);
        call.resolve(r);
    }

    /**
     * Diagnostic: returns every USB device the phone currently sees,
     * including non-Elgato ones. Lets the diagnostic UI distinguish:
     *   - empty list             → USB OTG not working at all (cable / phone)
     *   - Elgato vendor present  → registered, plugin will pick it up
     *   - unknown vendor/product → device works, but our registry needs the PID
     */
    @PluginMethod
    public void listAllUsbDevices(PluginCall call) {
        JSArray arr = new JSArray();
        Map<String, UsbDevice> all = usb.getDeviceList();
        for (UsbDevice d : all.values()) {
            JSObject o = new JSObject();
            o.put("deviceName", d.getDeviceName());
            o.put("vendorId", d.getVendorId());
            o.put("productId", d.getProductId());
            o.put("vendorIdHex", "0x" + Integer.toHexString(d.getVendorId()));
            o.put("productIdHex", "0x" + Integer.toHexString(d.getProductId()));
            o.put("productName", d.getProductName() != null ? d.getProductName() : "");
            o.put("manufacturerName",
                d.getManufacturerName() != null ? d.getManufacturerName() : "");
            o.put("serial",
                tryGetSerial(d));
            o.put("isElgato", DeckRegistry.isElgato(d.getVendorId()));
            o.put("knownStreamDeck", DeckRegistry.lookup(d.getProductId()) != null
                && DeckRegistry.isElgato(d.getVendorId()));
            o.put("hasPermission", usb.hasPermission(d));
            // True if the plugin currently has an open DeckSession for this
            // USB device path — i.e. the deck would also appear in listDecks.
            boolean inSession;
            String lastErr;
            inSession = registry.hasSession(d.getDeviceName());
            synchronized (lastAttachError) { lastErr = lastAttachError.get(d.getDeviceName()); }
            o.put("inSession", inSession);
            o.put("lastAttachError", lastErr != null ? lastErr : "");
            arr.put(o);
        }
        JSObject r = new JSObject();
        r.put("devices", arr);
        call.resolve(r);
    }

    /**
     * Toggle the per-session reader-thread raw input dump. When on, every
     * successful interrupt-IN transfer emits a `rawInputReport` event with
     * the first 32 bytes hex — used by the diagnostic UI to verify the
     * deck is actually sending data when buttons are pressed.
     */
    @PluginMethod
    public void setDebugLogging(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled"));
        DeckSession.setDebugLogging(enabled);
        JSObject r = new JSObject();
        r.put("enabled", enabled);
        call.resolve(r);
    }

    /**
     * Switch the reader thread strategy. "userequest" / "bulk" both
     * use the interrupt-IN endpoint; "polled" uses GET_REPORT on the
     * control endpoint as a last-resort path for kernels that shadow-
     * consume the interrupt path entirely. Takes effect on next
     * session open — caller should follow with restartSessions.
     */
    @PluginMethod
    public void setReaderMode(PluginCall call) {
        String mode = call.getString("mode");
        if (mode == null) { call.reject("missing:mode"); return; }
        DeckSession.setReaderMode(mode);
        JSObject r = new JSObject();
        r.put("mode", DeckSession.getReaderMode());
        call.resolve(r);
    }

    @PluginMethod
    public void getReaderMode(PluginCall call) {
        JSObject r = new JSObject();
        r.put("mode", DeckSession.getReaderMode());
        call.resolve(r);
    }

    // Back-compat with older JS bridges still expecting the boolean form.
    @PluginMethod
    public void setReaderUseBulk(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled"));
        DeckSession.setReaderUseBulk(enabled);
        JSObject r = new JSObject();
        r.put("enabled", enabled);
        call.resolve(r);
    }

    @PluginMethod
    public void getReaderUseBulk(PluginCall call) {
        JSObject r = new JSObject();
        r.put("enabled", DeckSession.getReaderUseBulk());
        call.resolve(r);
    }

    /**
     * Close every open session, then open every idle deck again (see
     * ReattachPlan): the ones just closed, and any whose session closed
     * itself earlier while the deck stayed plugged in. Lets the user apply
     * setReaderMode without unplugging the deck. With {deviceNames}, only
     * those USB devices are closed, reopened and get their retries back;
     * the other decks are not touched. Resolves {restarted}, the number of
     * decks re-attached. Runs on its own thread, off the plugin thread
     * every plugin shares: the closes wait for the sessions' workers. A
     * close that outlasts CLOSE_WAIT_MS keeps its session registered, which
     * the reopen here would skip: that deck is reopened when its close
     * ends instead (see RestartReopen), and counts in {restarted}, once
     * even when its close ends in time for the reopen here as well.
     */
    @PluginMethod
    public void restartSessions(PluginCall call) {
        Set<String> only = deviceNamesOf(call);
        ParallelClose.run(Collections.singletonList(() -> {
            List<DeckSession> targets = new ArrayList<>();
            for (DeckSession s : registry.sessions()) {
                if (only == null || only.contains(s.device().getDeviceName())) targets.add(s);
            }
            Log.i(TAG, "restartSessions: " + (only == null ? "every deck" : only)
                + ", closing " + targets.size() + " session(s)");
            List<String> closing = new ArrayList<>();
            for (DeckSession s : targets) closing.add(s.device().getDeviceName());
            restartReopen.begin(closing);
            // Each close unregisters its session through onSessionClosed.
            closeSessions(targets, "restart_requested", DeckSession.CLOSE_WAIT_MS);
            if (only == null) forgetAllReattach();
            else for (String name : only) forgetReattach(name);
            Set<String> late = restartReopen.endWait(closing);
            if (!late.isEmpty()) {
                Log.w(TAG, "restartSessions: " + late + " still closing, reopened once closed");
            }
            JSObject r = new JSObject();
            r.put("restarted", RestartReopen.restarted(attachIdleDeckNames(only), late));
            call.resolve(r);
        }), "deck-restart", 0);
    }

    /** The deviceNames option of {@code call}; null when absent, which
     *  means every device. */
    private static Set<String> deviceNamesOf(PluginCall call) {
        JSArray arr = call.getArray("deviceNames");
        if (arr == null) return null;
        Set<String> out = new HashSet<>();
        for (int i = 0; i < arr.length(); i++) {
            String n = arr.optString(i, "");
            if (!n.isEmpty()) out.add(n);
        }
        return out;
    }

    /**
     * For each attached known Stream Deck, the signals SessionHealth reads
     * and its verdict: {decks: [{deviceName, deckId, hasPermission, open,
     * reopening, readerAlive, writerAlive, writeFailuresInARow,
     * controlFailuresInARow, controlPipeOk, msSinceReport, lastCloseReason,
     * sick, sickReason}]}. deckId is the session's serial, else the USB
     * serial once readable, else "". With {quietForMs} above 0, an open
     * session that heard no input report for that long is sick, QUIET (see
     * SessionHealth). Makes no USB transfer, so it costs a deck nothing.
     */
    @PluginMethod
    public void getSessionHealth(PluginCall call) {
        Double quiet = call.getDouble("quietForMs");
        long quietForMs = quiet != null && quiet > 0 ? quiet.longValue() : 0;
        JSArray arr = new JSArray();
        for (UsbDevice d : usb.getDeviceList().values()) {
            if (!DeckRegistry.isElgato(d.getVendorId())
                || DeckRegistry.lookup(d.getProductId()) == null) continue;
            String name = d.getDeviceName();
            boolean permitted = usb.hasPermission(d);
            DeckSession s = registry.byDevice(name);
            boolean open = s != null && s.isOpen();
            SessionHealth.Signals sig = new SessionHealth.Signals(
                permitted, registry.isBusy(name), open, reattach.reopening(name),
                open && s.readerAlive(), open && s.writerAlive(),
                open ? s.writeFailuresInARow() : 0, open ? s.controlFailuresInARow() : 0,
                !open || s.controlPipeOk())
                .heardMsAgo(open ? s.msSinceReport() : 0);
            String sickness = SessionHealth.sickness(sig, quietForMs);
            String closeReason;
            synchronized (lastCloseReason) { closeReason = lastCloseReason.get(name); }
            JSObject o = new JSObject();
            o.put("deviceName", name);
            o.put("deckId", s != null ? s.serial() : permitted ? readableSerial(d) : "");
            o.put("hasPermission", permitted);
            o.put("open", open);
            o.put("reopening", sig.reopening);
            o.put("readerAlive", sig.readerAlive);
            o.put("writerAlive", sig.writerAlive);
            o.put("writeFailuresInARow", sig.writeFailuresInARow);
            o.put("controlFailuresInARow", sig.controlFailuresInARow);
            o.put("controlPipeOk", sig.controlPipeOk);
            o.put("msSinceReport", sig.msSinceReport);
            o.put("lastCloseReason", closeReason != null ? closeReason : "");
            o.put("sick", !sickness.isEmpty());
            o.put("sickReason", sickness);
            arr.put(o);
        }
        JSObject r = new JSObject();
        r.put("decks", arr);
        call.resolve(r);
    }

    /**
     * Run attach for every known Stream Deck that already has
     * permission but is neither open nor opening. Useful when the
     * diagnostic UI subscribes after the boot-time attach already failed
     * silently, or after a session closed itself.
     */
    @PluginMethod
    public void retryAttach(PluginCall call) {
        forgetAllReattach();
        JSObject r = new JSObject();
        r.put("retried", attachIdleDecks());
        call.resolve(r);
    }

    /** The owner reopens every deck by hand — restartSessions without
     *  deviceNames, retryAttach: pending retries are dropped and every deck
     *  gets its three retries back, a deck given up for a missing
     *  permission included. */
    private void forgetAllReattach() {
        reattach.forgetAll();
        reattachTimers.cancelAll();
        updateWakeLock();
    }

    /** attach on each of ReattachPlan.idleDecks; returns how many. */
    private int attachIdleDecks() { return attachIdleDecks(null); }

    /** attachIdleDecks limited to the device names in {@code only}, null
     *  for every device. */
    private int attachIdleDecks(Set<String> only) {
        return attachIdleDeckNames(only).size();
    }

    /** attachIdleDecks(only), returning the device names it attached. */
    private List<String> attachIdleDeckNames(Set<String> only) {
        Map<String, UsbDevice> attached = usb.getDeviceList();
        return attachEach(attached,
            ReattachPlan.idleDecks(seenOf(attached), registry::isBusy, only));
    }

    /** attach on each of ReattachPlan.returnDecks, limited to the device
     *  names in {@code only}, null for every device; returns their names. */
    private List<String> attachReturnDeckNames(Set<String> only) {
        Map<String, UsbDevice> attached = usb.getDeviceList();
        return attachEach(attached, ReattachPlan.returnDecks(seenOf(attached),
            registry::isBusy, reattach::gaveUpReason, this::lastAttachErrorOf, only));
    }

    private List<PermissionRequestPlan.Device> seenOf(Map<String, UsbDevice> attached) {
        List<PermissionRequestPlan.Device> seen = new ArrayList<>();
        for (UsbDevice d : attached.values()) {
            seen.add(new PermissionRequestPlan.Device(d.getDeviceName(), d.getVendorId(),
                d.getProductId(), "", usb.hasPermission(d)));
        }
        return seen;
    }

    private List<String> attachEach(Map<String, UsbDevice> attached,
                                    List<PermissionRequestPlan.Device> picked) {
        List<String> names = new ArrayList<>();
        for (PermissionRequestPlan.Device t : picked) {
            attach(attached.get(t.deviceName), true);
            names.add(t.deviceName);
        }
        return names;
    }

    private String tryGetSerial(UsbDevice d) {
        try {
            // getSerialNumber requires permission on Android 10+; may return null
            String s = d.getSerialNumber();
            return s != null ? s : "";
        } catch (SecurityException e) {
            return "(no permission)";
        } catch (Exception e) {
            return "";
        }
    }

    @PluginMethod
    public void getDeckInfo(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        call.resolve(infoOf(s));
    }

    /**
     * Ask the OS for USB permission on one deck ({deckId}) or, without it,
     * on every attached Stream Deck; PermissionRequestPlan picks the
     * targets. A device already permitted resolves already_granted without
     * a dialog; the others go through UsbPermissionRequester, which shows
     * the dialog once per device and shares its outcome with an attach
     * waiting on the same device, a hotplug one included. Resolves once every
     * target has its outcome, the 30 s timeout included, with
     * {granted, results[]}: granted is true only when every target is.
     * A granted device that is neither open nor opening goes through
     * attach, whose reservation refuses a second session.
     * Rejects "no_stream_deck" / "no_such_deck:<id>".
     */
    @PluginMethod
    public void requestPermission(PluginCall call) {
        String deckId = call.getString("deckId");
        DeckSession open = deckId != null && !deckId.isEmpty() ? registry.bySerial(deckId) : null;
        Map<String, UsbDevice> attached = usb.getDeviceList();
        List<PermissionRequestPlan.Device> seen = new ArrayList<>();
        for (UsbDevice d : attached.values()) {
            seen.add(new PermissionRequestPlan.Device(d.getDeviceName(), d.getVendorId(),
                d.getProductId(), readableSerial(d), usb.hasPermission(d)));
        }
        PermissionRequestPlan.Selection sel = PermissionRequestPlan.select(
            seen, deckId, open != null ? open.device().getDeviceName() : null);
        if (sel.error != null) { call.reject(sel.error); return; }

        List<CompletableFuture<JSObject>> rows = new ArrayList<>();
        List<PermissionRequestPlan.Outcome> outcomes =
            Collections.synchronizedList(new ArrayList<>());
        for (PermissionRequestPlan.Device t : sel.targets) {
            UsbDevice dev = attached.get(t.deviceName);
            CompletableFuture<Boolean> asked = t.permitted
                ? CompletableFuture.completedFuture(true)
                : permissions.request(dev);
            rows.add(asked.handle((granted, err) -> {
                PermissionRequestPlan.Outcome o =
                    PermissionRequestPlan.outcomeOf(t.permitted, granted, err);
                outcomes.add(o);
                if (o.granted() && !registry.isBusy(t.deviceName)) {
                    try { attach(dev, true); }
                    catch (Throwable e) { Log.w(TAG, "attach after permission failed: " + e.getMessage()); }
                }
                return permissionResultOf(dev, o, err);
            }));
        }
        CompletableFuture.allOf(rows.toArray(new CompletableFuture[0])).whenComplete((v, e) -> {
            if (e != null) { call.reject("permission_result_failed:" + e.getMessage()); return; }
            JSArray arr = new JSArray();
            for (CompletableFuture<JSObject> row : rows) arr.put(row.join());
            JSObject r = new JSObject();
            r.put("granted", PermissionRequestPlan.allGranted(outcomes));
            r.put("results", arr);
            call.resolve(r);
        });
    }

    /** One entry of requestPermission's results. deckId is the open
     *  session's, else the USB serial once readable, else "". */
    private JSObject permissionResultOf(UsbDevice dev, PermissionRequestPlan.Outcome o, Throwable err) {
        DeckSession s = registry.byDevice(dev.getDeviceName());
        JSObject r = new JSObject();
        r.put("deviceName", dev.getDeviceName());
        r.put("deckId", s != null ? s.serial() : o.granted() ? readableSerial(dev) : "");
        r.put("outcome", o.wire);
        r.put("granted", o.granted());
        if (err != null) {
            Throwable cause = err instanceof CompletionException
                && err.getCause() != null ? err.getCause() : err;
            r.put("error", cause.getMessage());
        }
        return r;
    }

    /** USB descriptor serial, "" when absent or hidden for lack of permission. */
    private static String readableSerial(UsbDevice d) {
        try {
            String s = d.getSerialNumber();
            return s != null ? s : "";
        } catch (Exception e) {
            return "";
        }
    }

    /**
     * Ask the OS for permission on a USB device that hasn't been opened
     * yet (so it's not in sessions/listDecks). Used by the diagnostic UI
     * when an Elgato device shows up under listAllUsbDevices but
     * permission was denied or never asked.
     */
    @PluginMethod
    public void requestPermissionForUsb(PluginCall call) {
        String deviceName = call.getString("deviceName");
        if (deviceName == null) { call.reject("missing:deviceName"); return; }
        UsbDevice dev = usb.getDeviceList().get(deviceName);
        if (dev == null) { call.reject("no_such_device:" + deviceName); return; }
        permissions.request(dev).whenComplete((granted, err) -> {
            JSObject r = new JSObject();
            r.put("granted", granted != null && granted);
            if (err != null) r.put("error", err.getMessage());
            call.resolve(r);
            // If granted, kick off the same flow the hotplug receiver uses
            // so the deck enters listDecks.
            if (granted != null && granted && DeckRegistry.isElgato(dev.getVendorId())) {
                attach(dev, true);
            }
        });
    }

    @PluginMethod
    public void reset(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        try { s.reset(); call.resolve(); }
        catch (DeckSession.DeckIoException e) { call.reject(e.getMessage()); }
    }

    /** Drop every queued image-write for a deck without disturbing the
     *  reader. Called by the camera streamer right after it stops, so
     *  the writer thread doesn't spend the next ~300 ms draining stale
     *  frames — that bulk-OUT pressure makes the deck firmware miss
     *  Note-key presses long after the user expects the home tile back. */
    @PluginMethod
    public void clearPendingWrites(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        int dropped = s.queue().dropPending();
        JSObject ret = new JSObject();
        ret.put("dropped", dropped);
        call.resolve(ret);
    }

    @PluginMethod
    public void setBrightness(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        int pct = call.getInt("percent", 50);
        try { s.setBrightness(pct); call.resolve(); }
        catch (DeckSession.DeckIoException e) { call.reject(e.getMessage()); }
    }

    /**
     * What the Neo touch point LEDs show, applied to every open Neo and to
     * each one connected later (NeoLedDriver): shown (false keeps both
     * black), idle and flash ([left, right] as 0xRRGGBB, the colour at
     * rest and during a flash), flashMs, brightness (0 to 100, scaling
     * every colour but a flash), music ("off", "spectrum", "split", "pulse", "level":
     * how the playing music colours them), sensitivity (0 to 100) and
     * colours (each LED's full colour, which "level" scales), glow and
     * glowWhenUsable (each LED's colour while it glows, shown only on a
     * usable side, read from the queue while the media keys run natively:
     * pushNativeUsable), offsetMs (0 to 400: how long after the player
     * hands its audio over the music's colours show, PlaybackLevels'
     * default when absent). Any other absent field reads as off. Resolves at once;
     * the writes follow on the LED thread, at most one per Neo every 50 ms.
     */
    @PluginMethod
    public void setNeoLeds(PluginCall call) {
        NeoLedConfig cfg = new NeoLedConfig(
            Boolean.TRUE.equals(call.getBoolean("shown")),
            colours(call.getArray("idle")),
            colours(call.getArray("flash")),
            call.getInt("flashMs", 0),
            call.getInt("brightness", 0),
            NeoLedConfig.musicOf(call.getString("music")),
            call.getInt("sensitivity", 50),
            colours(call.getArray("colours")),
            colours(call.getArray("glow")),
            Boolean.TRUE.equals(call.getBoolean("glowWhenUsable")),
            call.getInt("offsetMs", (int) PlaybackLevels.DEFAULT_OFFSET_MS));
        NeoLedThread leds = neoLeds;
        if (leds != null) leds.driver.setConfig(cfg);
        call.resolve();
    }

    /** Flashes the LED of touch point index (0 left, 1 right) for the
     *  flashMs of the last setNeoLeds. Resolves at once. */
    @PluginMethod
    public void flashNeoLed(PluginCall call) {
        NeoLedThread leds = neoLeds;
        if (leds != null) leds.driver.flash(call.getInt("index", -1));
        call.resolve();
    }

    /** The first two entries of a as colours, 0 for a missing or non-numeric one. */
    private static int[] colours(JSArray a) {
        int[] out = new int[2];
        if (a == null) return out;
        for (int i = 0; i < out.length && i < a.length(); i++) {
            out[i] = a.optInt(i, 0);
        }
        return out;
    }

    /**
     * Arm or disarm the wake-on-keypress path. When armed, a key press
     * while the host activity is paused re-launches MainActivity, over a
     * lit screen too, so the user lands back where the deck press would
     * normally take them. With the screen off, a press does so, armed or
     * not, only with showOverLockScreen on, and then acquires a
     * screen-bright wake lock first; without that option the screen stays
     * off and the press reaches the app only as keyChanged. screenOff
     * false (absent is true) disarms that screen-off wake too, so a press
     * never turns the screen on: the deck then plays music with the phone
     * asleep. screenOff is stored in DeckPowerOptions, where MainActivity
     * reads it before the WebView starts: disarmed, a USB attach shows
     * nothing over the lock screen either. mode ("off", "lit" or "media";
     * absent, the mode enabled and screenOff stand for, see
     * NativeMediaRoute.modeOf) is what the deck does while the phone
     * sleeps: kept lit, its media keys run natively with the screen off
     * (routeKey). Resolves {enabled, screenOff, mode}.
     */
    @PluginMethod
    public void setWakeOnKeyPress(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled"));
        boolean screenOff = !Boolean.FALSE.equals(call.getBoolean("screenOff", true));
        wakeOnKeyPress = enabled;
        wakeWhenScreenOff = screenOff;
        power.setScreenOffWakeArmed(screenOff);
        deckSleep = NativeMediaRoute.modeOf(call.getString("mode"), enabled, screenOff);
        mainHandler.post(this::nativeMediaChanged);
        JSObject r = new JSObject();
        r.put("enabled", enabled);
        r.put("screenOff", screenOff);
        r.put("mode", deckSleep);
        call.resolve(r);
    }

    /**
     * Every page of the layout deckId shows, pushed by the page whenever a
     * face changes: {deckId, pages: [{keys: [{key, action, faces: {state:
     * base64}, page?, now?, tag?}]}], page, blank?, strings?: {trackOf},
     * touch?}, the faces in the format setKeyImage takes, one per state a
     * media key can show (NativeMediaKeys.faceState), "default" for the
     * others; page, a page_go key's page; now, the state the page drew a
     * shuffle or repeat key in; tag, an album key's media tag text, absent
     * for an album the library does not hold; blank, an empty key's image;
     * page, the page the page shows. trackOf, the page's « Track {index}
     * of {count} », is what the Neo strip drawn natively shows; touch true
     * hands the deck's Neo touch points too (routeTouch), ignored on a deck
     * without any. Replaces the deck's layout
     * (NativeKeyMap.parse, put): while the keys run natively the deck
     * keeps the page it shows, else it takes page; an empty pages array
     * forgets it, as unplugging the deck does. While the keys run natively, the keys whose image
     * changed are written. Resolves {keys, pages, page}, the keys and
     * pages kept and the page shown (-1 when forgotten); rejects as
     * setKeyImage does for a deck not open.
     */
    @PluginMethod
    public void setNativeMediaKeys(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        String blank = call.getString("blank");
        NativeKeyMap.Layout layout = NativeKeyMap.parse(call.getArray("pages"), blank, s.spec(), ANDROID_BASE64);
        JSObject strings = call.getObject("strings");
        String trackOf = strings == null ? null : strings.getString("trackOf");
        if (trackOf != null) nativeTrackOf = trackOf;
        Integer asked = call.getInt("page");
        String deckId = s.serial();
        boolean touch = Boolean.TRUE.equals(call.getBoolean("touch", false)) && s.spec().touchPoints > 0;
        int page = pageWrites.put(deckId, s.queue(), layout, asked == null ? 0 : asked);
        nativeKeys.putTouch(deckId, touch);
        mainHandler.post(() -> {
            scheduleNativeKeys();
            pushNativeUsable();
        });
        int keys = 0;
        for (Map<Integer, NativeKeyMap.Key> p : layout.pages) keys += p.size();
        JSObject r = new JSObject();
        r.put("keys", keys);
        r.put("pages", layout.pageCount());
        r.put("page", page);
        call.resolve(r);
    }

    /**
     * The page deckId shows, set by the page when it turns it while it
     * runs: {deckId, page}. While the keys run natively the plugin keeps
     * its own page, which the page adopts (nativeKeys); the check and the
     * turn are one step against the takeover (PageWriteGate.setPage), so
     * the page the takeover reports is the page the deck shows. Resolves {page},
     * the page the deck shows now, -1 for a deck the page pushed no
     * layout for; rejects as setKeyImage does for a deck not open.
     */
    @PluginMethod
    public void setNativePage(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        Integer page = call.getInt("page");
        String deckId = s.serial();
        int now = page == null ? nativeKeys.pageOf(deckId) : pageWrites.setPage(deckId, page);
        call.resolve(new JSObject().put("page", now));
    }

    /**
     * Whether the keys run natively now and the page each deck shows:
     * {active, pages: {deckId: page}}, as the nativeKeys event says it at
     * each change. The page reads it when it starts and when it takes
     * the deck back.
     */
    @PluginMethod
    public void nativeKeysState(PluginCall call) {
        call.resolve(nativeKeysEvent());
    }

    /** {active, pages} of nativeKeysState and the nativeKeys event. */
    private JSObject nativeKeysEvent() {
        JSObject pages = new JSObject();
        for (Map.Entry<String, Integer> e : nativeKeys.pages().entrySet()) pages.put(e.getKey(), e.getValue());
        JSObject ev = new JSObject();
        ev.put("active", pageWrites.active());
        ev.put("pages", pages);
        return ev;
    }

    /**
     * Each keyChanged on its way to the page, on the USB reader: a media,
     * album or page key of the page the deck shows, with the screen off or
     * the phone locked, and the deck kept lit (NativeMediaRoute), is marked
     * handledNatively, so the page never runs it. A media key's press is
     * run on the player (runNativeMedia), an album key's starts its album
     * (runNativeAlbum); a page key's turns the page here,
     * on the reader, so the next press reads the new page, and its keys
     * are written once on the main looper (nativePageTurned). The page,
     * suspended about a minute after the screen goes off, would only run
     * them at the unlock.
     */
    private void routeKey(JSObject ev) {
        String deckId = ev.getString("deckId");
        Integer key = ev.getInteger("key");
        if (deckId == null || key == null) return;
        NativeKeyMap.Key bound = nativeKeys.keyAt(deckId, key);
        String action = bound == null ? null : bound.action;
        if (!NativeMediaRoute.handles(screenOn, locked, deckSleep, action)) return;
        ev.put("handledNatively", true);
        if (!Boolean.TRUE.equals(ev.getBoolean("pressed", false))) return;
        if (NativeMediaRoute.isAlbumKey(action)) {
            String tag = bound.tag;
            mainHandler.post(() -> runNativeAlbum(tag));
            return;
        }
        if (NativeMediaRoute.isPageKey(action)) {
            int page = nativeKeys.press(deckId, key);
            mainHandler.post(() -> nativePageTurned(deckId, action, page));
            return;
        }
        mainHandler.post(() -> runNativeMedia(action));
    }

    /** A page key turned deckId to page: logged, the page told
     *  (nativeKeys), the new page's keys written. Main looper. */
    private void nativePageTurned(String deckId, String action, int page) {
        Log.i(TAG, "native page press " + action + ": page " + page);
        emitter.emit("nativeKeys", nativeKeysEvent());
        scheduleNativeKeys();
    }

    /**
     * Each neoTouched on its way to the page, on the USB reader: a tap on a
     * touch point the page handed (setNativeMediaKeys' touch), with the
     * screen off or the phone locked and the deck kept lit
     * (NativeMediaRoute.handlesTouch), is marked handledNatively and its
     * track change run on the player here, as a media key's press is.
     */
    private void routeTouch(JSObject ev) {
        String deckId = ev.getString("deckId");
        Integer index = ev.getInteger("index");
        if (deckId == null || index == null) return;
        if (!NativeMediaRoute.handlesTouch(screenOn, locked, deckSleep, nativeKeys.touchHanded(deckId), index)) return;
        ev.put("handledNatively", true);
        if (Boolean.TRUE.equals(ev.getBoolean("pressed", false))) {
            mainHandler.post(() -> runNativeMedia(NativeMediaRoute.touchAction(index)));
        }
    }

    /** The native player, made at first use. Main looper. */
    private DeckPlayerBridge nativePlayer() {
        if (nativePlayer == null) {
            nativePlayer = new DeckPlayerBridge(getContext(), this::nativePlayerChanged);
        }
        return nativePlayer;
    }

    /** Runs the press of a media key on the native player once its state
     *  is known, one log line per press: a running service is joined
     *  first, so the press reads the player, not the empty state of no
     *  controller. A track change run flashes the Neo LED of its side, as
     *  the page's own press does. Main looper. */
    private void runNativeMedia(String action) {
        DeckPlayerBridge p = nativePlayer();
        p.join();
        p.whenReady(() -> {
            String result = NativeMediaKeys.run(action, p);
            Log.i(TAG, "native media press " + action + ": " + result);
            int side = NativeMediaRoute.sideOf(action);
            NeoLedThread leds = neoLeds;
            if (NativeMediaKeys.DONE.equals(result) && side >= 0 && leds != null) leds.driver.flash(side);
        });
    }

    /** Starts the album of an album key's tag on the native player once
     *  its state is known, one log line per press (NativeMediaKeys.runAlbum),
     *  a running service joined first. Main looper. */
    private void runNativeAlbum(String tag) {
        DeckPlayerBridge p = nativePlayer();
        p.join();
        p.whenReady(() -> Log.i(TAG, "native album press: " + NativeMediaKeys.runAlbum(tag, p)));
    }

    /**
     * The screen, the lock, the sleep mode or the open decks changed:
     * entering the state where the keys run natively
     * (NativeMediaRoute.active, with at least one deck open), the native
     * player follows the service, joined now when it runs and at its next
     * start otherwise, and the page each deck shows is written whole from
     * the layout the page pushed; leaving it, the player is released and
     * the page takes the keys back, on the page the deck shows. Either
     * way the page is told (nativeKeys {active, pages}). Main looper.
     */
    private void nativeMediaChanged() {
        boolean now = NativeMediaRoute.active(screenOn, locked, deckSleep) && !registry.isEmpty();
        Map<String, WriterQueue> open = new HashMap<>();
        for (DeckSession s : registry.sessions()) open.put(s.serial(), s.queue());
        long before = pageWrites.dropped();
        if (!pageWrites.setActive(now, open)) return;
        long purged = pageWrites.dropped() - before;
        if (purged > 0) Log.d(TAG, "native takeover dropped " + purged + " queued page writes");
        nativeKeys.forgetPainted();
        stripFrames.clear();
        mainHandler.removeCallbacks(stripTick);
        mainHandler.removeCallbacks(pageProbe);
        if (now) {
            nativePlayer().follow();
            nativePlayerChanged();
            keepRendererImportant();
        } else {
            if (nativePlayer != null) nativePlayer.release();
            pushNativeUsable();
        }
        emitter.emit("nativeKeys", nativeKeysEvent());
    }

    /**
     * A try, not relied on: asks the WebView to keep its renderer at
     * RENDERER_PRIORITY_IMPORTANT, hidden too (API 26+; logged with the
     * policy it had), then schedules probePage, which logs whether the
     * page still runs PAGE_PROBE_MS later. The native media path works
     * whatever the answer. Main looper.
     */
    private void keepRendererImportant() {
        WebView wv = getBridge() == null ? null : getBridge().getWebView();
        if (wv == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                int was = wv.getRendererRequestedPriority();
                boolean waived = wv.getRendererPriorityWaivedWhenNotVisible();
                wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
                Log.i(TAG, "renderer priority important for the sleep (was " + was
                    + (waived ? ", waived when hidden)" : ")"));
            } catch (RuntimeException e) {
                Log.w(TAG, "renderer priority: " + e.getMessage());
            }
        }
        mainHandler.postDelayed(pageProbe, PAGE_PROBE_MS);
    }

    /**
     * Logs once per stretch off whether the page answers a script within
     * PAGE_ANSWER_MS: « page alive », or « page suspended », and « page
     * answered at resume » should its answer come later. Main looper.
     */
    private void probePage() {
        if (!pageWrites.active()) return;
        WebView wv = getBridge() == null ? null : getBridge().getWebView();
        if (wv == null) return;
        final long after = PAGE_PROBE_MS / 1000;
        final boolean[] timedOut = { false };
        Runnable silent = () -> {
            timedOut[0] = true;
            Log.i(TAG, "page suspended " + after + " s after the screen went off");
        };
        mainHandler.postDelayed(silent, PAGE_ANSWER_MS);
        try {
            wv.evaluateJavascript("1", v -> {
                mainHandler.removeCallbacks(silent);
                Log.i(TAG, timedOut[0] ? "page answered at resume"
                    : "page alive " + after + " s after the screen went off");
            });
        } catch (RuntimeException e) {
            mainHandler.removeCallbacks(silent);
            Log.w(TAG, "page probe: " + e.getMessage());
        }
    }

    /** The native player changed, or its connection: its keys, the Neo
     *  strips and the glow of the Neo LEDs follow. Main looper. */
    private void nativePlayerChanged() {
        scheduleNativeKeys();
        paintNativeStrip();
        pushNativeUsable();
    }

    /**
     * Gives the Neo LEDs the sides of the queue a track change leads to
     * (NeoLedUsable), read from the native player while the media keys and
     * a deck's touch points run natively, the page being unable to send
     * them; outside that state, or the touch points kept by the page, the
     * LEDs go back to the page's glow. Nothing while the player's state is
     * not known yet. Main looper.
     */
    private void pushNativeUsable() {
        NeoLedThread leds = neoLeds;
        if (leds == null) return;
        if (!pageWrites.active() || !nativeKeys.anyTouchHanded()) {
            leds.driver.setUsable(null);
            return;
        }
        if (nativePlayer == null || !nativePlayer.settled()) return;
        NeoStripView.Now now = nativePlayer.now();
        NativeMediaKeys.State state = nativePlayer.state();
        leds.driver.setUsable(now == null ? new boolean[] {false, false}
            : NeoLedUsable.of(now.active, now.index, now.count, state.shuffle, state.repeat));
    }

    /**
     * While the media keys run natively, draws the strip of each Neo from
     * the player (NeoStripView, NeoStripRenderer on an Android canvas) when
     * its frame differs from the one last written there, then again each
     * second while the music plays, the time counting down. Nothing
     * playing any more, a strip that showed music goes black; one that
     * showed none is left as it is. Nothing while the player's state is
     * not known yet; no tick without a deck that has a strip. Main looper.
     */
    private void paintNativeStrip() {
        mainHandler.removeCallbacks(stripTick);
        if (!pageWrites.active() || nativePlayer == null || !nativePlayer.settled()) return;
        NeoStripView v = NeoStripView.of(nativePlayer.now(), nativeTrackOf);
        String frame = v == null ? "" : v.frame();
        boolean strips = false;
        for (DeckSession s : registry.sessions()) {
            DeckSpec spec = s.spec();
            if (spec.infoBarCount <= 0) continue;
            strips = true;
            String last = stripFrames.get(s.serial());
            if (frame.equals(last) || (v == null && last == null)) continue;
            byte[] jpeg;
            try {
                jpeg = NeoStripRenderer.render(spec.infoBarW, spec.infoBarH, v, AndroidStripCanvas.FACTORY);
            } catch (RuntimeException e) {
                Log.w(TAG, "native strip: " + e.getMessage());
                continue;
            }
            s.queue().offerCoalesce(new NeoInfoBarWriteJob(s, 0, jpeg, null));
            stripFrames.put(s.serial(), frame);
        }
        if (strips && v != null && nativePlayer.state().playing) mainHandler.postDelayed(stripTick, STRIP_TICK_MS);
    }

    /** Posts writeNativeKeys once for the changes made before it runs:
     *  presses faster than the writes leave one write list. Main looper. */
    private void scheduleNativeKeys() {
        if (nativeKeysPosted) return;
        nativeKeysPosted = true;
        mainHandler.post(nativeKeysWrite);
    }

    /**
     * While the keys run natively, writes on each open deck the keys of
     * the page it shows whose image differs from the one last written
     * there (NativeKeyMap.writes), through the session's writer queue,
     * which keeps the last write per key: a media key's face follows the
     * player's state, or with no player connected the state the page drew
     * (a stored queue's shuffle and repeat among them). A connection under
     * way does not hold the writes back: the page shown is written at once
     * with the faces the page drew, so nothing the page left on the deck
     * stays shown meanwhile, and the write is posted again once the
     * connection ends, for the keys whose face follows the player.
     * Main looper.
     */
    private void writeNativeKeys() {
        if (!pageWrites.active() || nativePlayer == null) return;
        boolean settled = nativePlayer.settled();
        NativeMediaKeys.State state = settled && nativePlayer.connected() ? nativePlayer.state() : null;
        for (String deckId : nativeKeys.deckIds()) {
            DeckSession s = registry.bySerial(deckId);
            if (s == null) continue;
            for (NativeKeyMap.Write w : nativeKeys.writes(deckId, s.spec().keyCount, state)) {
                s.queue().offerCoalesce(new ImageWriteJob(s, w.key, w.image, null));
            }
        }
        if (!settled) nativePlayer.whenReady(this::scheduleNativeKeys);
    }

    /**
     * The two power options, both false until the user turns them on:
     * showOverLockScreen (read by MainActivity on a deck launch) and
     * keepAwake (partial wake lock and per-session heartbeat).
     */
    @PluginMethod
    public void getPowerOptions(PluginCall call) {
        call.resolve(powerOptionsJson());
    }

    /**
     * Change either option or both; an absent field is left as it is.
     * keepAwake applies at once to the open sessions and the wake lock.
     * Resolves with both values as stored.
     */
    @PluginMethod
    public void setPowerOptions(PluginCall call) {
        Boolean show = call.getBoolean("showOverLockScreen");
        Boolean keep = call.getBoolean("keepAwake");
        if (show != null) power.setShowOverLockScreen(show);
        if (keep != null) {
            power.setKeepAwake(keep);
            for (DeckSession s : registry.sessions()) s.setHeartbeat(power.heartbeat());
            updateWakeLock();
        }
        call.resolve(powerOptionsJson());
    }

    /**
     * Whether Android exempts the app from battery optimization, without
     * which deep Doze ignores keepAwake's wake lock once no foreground
     * service of the app runs: the deck kept lit stays lit, its keys
     * dead. Resolves {exempt}.
     */
    @PluginMethod
    public void batteryExempt(PluginCall call) {
        JSObject r = new JSObject();
        r.put("exempt", BatteryExemption.ignoringBatteryOptimizations(getContext()));
        call.resolve(r);
    }

    /**
     * Opens the system list of battery optimization exemptions, where the
     * user picks the app (BatteryExemption.openBatterySettings), not the
     * direct request dialog, which Google Play keeps for a few kinds of
     * app. Resolves {alreadyExempt: true} without opening anything when
     * the app already is exempt, {alreadyExempt: false, opened: true}
     * once the list opens; rejects when the phone has no such list.
     */
    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        JSObject r = new JSObject();
        if (BatteryExemption.ignoringBatteryOptimizations(getContext())) {
            r.put("alreadyExempt", true);
            call.resolve(r);
            return;
        }
        try {
            BatteryExemption.openBatterySettings(getContext());
            r.put("alreadyExempt", false);
            r.put("opened", true);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("battery settings not found: " + e.getMessage());
        }
    }

    private JSObject powerOptionsJson() {
        JSObject r = new JSObject();
        r.put("showOverLockScreen", power.showOverLockScreen());
        r.put("keepAwake", power.keepAwake());
        return r;
    }

    /**
     * keyPressHook from DeckSession, posted to the main thread. Fires on
     * every accepted key down (release events are filtered upstream),
     * after keyChanged has been emitted. Returns at once unless DeckPowerOptions
     * .bringAppForwardOnKeyPress holds: the activity paused, and either the
     * screen off with showOverLockScreen on and wakeWhenScreenOff armed, or
     * wakeOnKeyPress armed with the screen lit already or
     * showOverLockScreen on. The activity is
     * never relaunched while the user is in it, and the screen is turned
     * on only under wakeScreenOnKeyPress, which needs showOverLockScreen.
     */
    @SuppressWarnings("deprecation")
    private void onDeckKeyPressed() {
        DeckPowerOptions p = power;
        if (p == null) return;
        Context ctx = getContext();
        if (ctx == null) return;
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            boolean interactive = pm != null && pm.isInteractive();
            if (!p.bringAppForwardOnKeyPress(wakeOnKeyPress, wakeWhenScreenOff, activityPaused, interactive)) return;
            // SCREEN_BRIGHT_WAKE_LOCK + ACQUIRE_CAUSES_WAKEUP +
            // ON_AFTER_RELEASE is the smallest API surface that
            // actually wakes the display from off — modern guidance
            // is FLAG_TURN_SCREEN_ON on the activity, but that only
            // works if the activity is *being launched* into the
            // foreground. We need the wake to happen even when the
            // OS is throttling activity launches, so the deprecated
            // wake lock combo is the right tool here.
            if (pm != null && p.wakeScreenOnKeyPress(wakeOnKeyPress, wakeWhenScreenOff, activityPaused, interactive)) {
                int flags = PowerManager.SCREEN_BRIGHT_WAKE_LOCK
                          | PowerManager.ACQUIRE_CAUSES_WAKEUP
                          | PowerManager.ON_AFTER_RELEASE;
                PowerManager.WakeLock wl = pm.newWakeLock(flags, "ErpLibre:DeckWake");
                wl.acquire(3000L);  // 3 s — plenty for the activity to pull focus
            }
            // Bring MainActivity back to the front so the press lands
            // on a live UI. SINGLE_TOP avoids a duplicate instance,
            // REORDER_TO_FRONT covers the case where the activity is
            // still in the back stack but not on top. EXTRA_DECK_WAKE
            // marks the launch as the deck's: MainActivity shows over the
            // keyguard only for such a launch, and only with the
            // showOverLockScreen option; without it, a launch over a lit
            // lock screen stays behind the keyguard. The launch may cover
            // the USB confirmation of another deck, unanswered: focusSpan
            // ignores the screen it takes until the next pause.
            Intent i = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
            if (i != null) {
                i.putExtra(DeckPowerOptions.EXTRA_DECK_WAKE, true);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                         | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                         | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                ctx.startActivity(i);
                focusSpan.raisedByApp();
            }
        } catch (Throwable t) {
            Log.w(TAG, "wake-on-press failed: " + t.getMessage());
        }
    }

    /**
     * Whether unlocking the phone needs its PIN, pattern or password now
     * (KeyguardManager.isDeviceLocked). A keyguard that cannot be read
     * counts as locked, so a private surface stays dark rather than shown.
     */
    private boolean deviceLocked() {
        try {
            KeyguardManager km = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null) return km.isDeviceLocked();
        } catch (Throwable t) {
            Log.w(TAG, "deviceLocked: " + t.getMessage());
        }
        return true;
    }

    /** Whether the screen is on now (PowerManager.isInteractive); on
     *  when it cannot be read. */
    private boolean screenOnNow() {
        try {
            PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            if (pm != null) return pm.isInteractive();
        } catch (Throwable t) {
            Log.w(TAG, "screenState: " + t.getMessage());
        }
        return true;
    }

    /** Resolves {on, locked}: whether the screen is on now (screenOnNow)
     *  and the phone locked (deviceLocked). */
    @PluginMethod
    public void screenState(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("on", screenOnNow());
        ret.put("locked", deviceLocked());
        call.resolve(ret);
    }

    /** {on}: starts or stops the lock poll (LockPoll), which runs while
     *  the screen is on and sends the first reading, then each change
     *  and each locked reading, as lockChanged {locked}. No broadcast tells a lock with the
     *  screen on. Resolves with nothing. */
    @PluginMethod
    public void watchLock(PluginCall call) {
        lockPoll.watch(Boolean.TRUE.equals(call.getBoolean("on", false)));
        call.resolve();
    }

    @PluginMethod
    public void setKeyImage(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        Integer key = call.getInt("key");
        String err = KeyImages.checkKey(key, s.spec());
        if (err != null) { call.reject(err); return; }
        byte[] raw = decodeBytes(call); if (raw == null) return;
        err = KeyImages.checkSize(raw, s.spec());
        if (err != null) { call.reject(err); return; }

        // Settled once, by the writer or by the queue as dropped. Not kept
        // alive: the Bridge would hold a kept-alive call and its bytes
        // until releaseCall, for every frame.
        if (!pageWrites.offerKey(s.serial(), s.queue(), new ImageWriteJob(s, key, raw, call))) {
            logPageWriteDropped("key", 1);
        }
    }

    /**
     * Streaming-friendly batch: queues N key writes through a single JNI
     * crossing. Each entry is fire-and-forget on the WriterQueue (no
     * per-key resolve), so the call returns the moment everything is
     * decoded and offered. The queue's coalescing keeps backpressure
     * bounded — only the latest job per key actually hits USB. An entry
     * with a bad key, bad base64 or an oversized image counts as dropped,
     * and so does every entry while the plugin owns the deck's keys
     * (PageWriteGate).
     */
    @PluginMethod
    public void setKeyImagesBatch(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        JSArray entries = call.getArray("entries");
        if (entries == null) { call.reject("missing:entries"); return; }
        List<KeyImages.BatchEntry> batch = new ArrayList<>();
        for (int i = 0; i < entries.length(); i++) {
            try {
                org.json.JSONObject o = entries.getJSONObject(i);
                int key = o.getInt("key");
                Base64Arg.Decoded d = Base64Arg.decode(o.getString("bytes"), ANDROID_BASE64);
                batch.add(d.error != null ? KeyImages.BatchEntry.failed(d.error)
                                          : KeyImages.BatchEntry.of(key, d.bytes));
            } catch (Throwable t) {
                batch.add(KeyImages.BatchEntry.failed("bad_entry"));
            }
        }
        KeyImages.BatchPlan plan = KeyImages.planBatch(batch, s.spec());
        List<ImageWriteJob> jobs = new ArrayList<>();
        for (KeyImages.BatchEntry e : plan.accepted) jobs.add(new ImageWriteJob(s, e.key, e.raw, null));
        int queued = pageWrites.offerKeys(s.serial(), s.queue(), jobs);
        if (queued < jobs.size()) logPageWriteDropped("key", jobs.size() - queued);
        JSObject r = new JSObject();
        r.put("queued", queued);
        r.put("dropped", plan.dropped + jobs.size() - queued);
        call.resolve(r);
    }

    @PluginMethod
    public void clearKey(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        Integer key = call.getInt("key");
        String err = KeyImages.checkKey(key, s.spec());
        if (err != null) { call.reject(err); return; }
        // Black at the key's native size, already in the wire format: the
        // deck does not scale what it receives to fill the key.
        byte[] black;
        try { black = s.encoder().blank(s.spec().keyImageW, s.spec().keyImageH); }
        catch (ImageEncoder.ImageEncodeException e) { call.reject(e.getMessage()); return; }
        if (!pageWrites.offerKey(s.serial(), s.queue(), ImageWriteJob.preEncoded(s, key, black, call))) {
            logPageWriteDropped("key", 1);
        }
    }

    @PluginMethod
    public void clearAllKeys(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        try { s.reset(); call.resolve(); }
        catch (DeckSession.DeckIoException e) { call.reject(e.getMessage()); }
    }

    @PluginMethod
    public void setLcdImage(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        String err = DeckArgs.lcd(s.spec());
        if (err != null) { call.reject(err); return; }
        byte[] raw = decodeBytes(call); if (raw == null) return;
        err = LcdImageSize.full(s.spec(), raw);
        if (err != null) { call.reject(err); return; }
        s.queue().offerCoalesce(new LcdWriteJob(
            s, 0, 0, s.spec().lcdW, s.spec().lcdH, raw, call, LcdWriteJob.fullSlot()));
    }

    @PluginMethod
    public void setLcdRegion(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        Integer x = call.getInt("x"); Integer y = call.getInt("y");
        Integer w = call.getInt("w"); Integer h = call.getInt("h");
        String err = DeckArgs.lcdRegion(s.spec(), x, y, w, h);
        if (err != null) { call.reject(err); return; }
        byte[] raw = decodeBytes(call); if (raw == null) return;
        err = LcdImageSize.region(w, h, raw);
        if (err != null) { call.reject(err); return; }
        s.queue().offerCoalesce(new LcdWriteJob(
            s, x, y, w, h, raw, call, LcdWriteJob.regionSlot(x, y, w, h)));
    }

    @PluginMethod
    public void setInfoBar(PluginCall call) {
        DeckSession s = requireSession(call); if (s == null) return;
        Integer index = call.getInt("index");
        String err = DeckArgs.infoBar(s.spec(), index);
        if (err != null) { call.reject(err); return; }
        byte[] raw = decodeBytes(call); if (raw == null) return;
        err = LcdImageSize.infoBar(s.spec(), raw);
        if (err != null) { call.reject(err); return; }
        if (!pageWrites.offerStrip(s.queue(), new NeoInfoBarWriteJob(s, index, raw, call))) {
            logPageWriteDropped("strip", 1);
        }
    }

    /** One debug line for page writes dropped while the plugin owns the
     *  deck (PageWriteGate), with the count dropped so far. */
    private void logPageWriteDropped(String what, int n) {
        Log.d(TAG, "page " + what + " write dropped x" + n + " while the keys run natively ("
            + pageWrites.dropped() + " dropped so far)");
    }

    private static final Base64Arg.Decoder ANDROID_BASE64 = s -> Base64.decode(s, Base64.NO_WRAP);

    /** The call's "bytes" decoded, or null once the call is rejected. */
    private byte[] decodeBytes(PluginCall call) {
        Base64Arg.Decoded d = Base64Arg.decode(call.getString("bytes"), ANDROID_BASE64);
        if (d.error != null) { call.reject(d.error); return null; }
        return d.bytes;
    }

    // ──────────────────────────────── Helpers ────────────────────────────────

    /** The session the call's deckId names, or null once the call is
     *  rejected (see SessionLookup). */
    private DeckSession requireSession(PluginCall call) {
        SessionLookup.Found<DeckSession> f = SessionLookup.find(call.getString("deckId"), registry);
        if (f.error != null) { call.reject(f.error); return null; }
        return f.session;
    }

    private static JSObject infoOf(DeckSession s) {
        return DeckInfo.of(s.spec(), s.serial(), s.firmware(), s.controlPipeOk());
    }
}
