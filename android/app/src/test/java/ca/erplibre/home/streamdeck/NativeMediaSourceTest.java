package ca.erplibre.home.streamdeck;

import static org.junit.Assert.*;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

/**
 * A source check on the native media path of StreamDeckPlugin and of
 * DeckPlayerBridge, which need a Capacitor bridge, a USB deck and a media
 * session to run: a keyChanged is routed on its way to the page by
 * NativeMediaRoute, marked handledNatively and run on the player with one
 * log line; the screen and the sleep mode switch the path; each player
 * command is the one MediaPlayerPlugin sends for the page; the Neo strip
 * is drawn from the native player and written without a call to settle;
 * kept lit, the WebView's renderer is asked to stay important and the
 * page probed once per stretch off, a try the path does not rely on.
 */
public class NativeMediaSourceTest {

    private static String read(String path) throws IOException {
        return new String(Files.readAllBytes(Paths.get("src/main/java/ca/erplibre/home/" + path)),
            StandardCharsets.UTF_8);
    }

    /** The method at signature, up to the brace that closes it at the signature's own indent. */
    private static String body(String src, String signature) {
        int at = src.indexOf(signature);
        assertTrue(signature + " exists", at >= 0);
        int line = src.lastIndexOf('\n', at) + 1;
        String indent = src.substring(line, at).replaceAll("[^ ].*", "");
        return src.substring(at, src.indexOf("\n" + indent + "}", at));
    }

    @Test
    public void every_key_event_is_routed_before_the_page_gets_it() throws IOException {
        String src = read("streamdeck/StreamDeckPlugin.java");
        String emitter = src.substring(src.indexOf("private final EventEmitter emitter"));
        emitter = emitter.substring(0, emitter.indexOf("};"));
        assertTrue(emitter.indexOf("routeKey(data)") >= 0);
        assertTrue(emitter.indexOf("routeKey(data)") < emitter.indexOf("keyGate.submit"));
    }

    @Test
    public void a_routed_press_is_marked_and_run_natively_once() throws IOException {
        String route = body(read("streamdeck/StreamDeckPlugin.java"), "private void routeKey(JSObject ev)");
        assertTrue(route.contains("NativeMediaRoute.handles(screenOn, locked, deckSleep, action)"));
        assertTrue(route.contains("ev.put(\"handledNatively\", true)"));
        assertTrue(route.contains("runNativeMedia(action)"));
        String run = body(read("streamdeck/StreamDeckPlugin.java"), "private void runNativeMedia(String action)");
        assertTrue(run.contains("\"native media press \" + action"));
        assertTrue(run.contains("NativeMediaKeys.run(action, p)"));
        assertTrue("a running service is joined before the press reads it",
            run.indexOf("p.join();") >= 0 && run.indexOf("p.join();") < run.indexOf("p.whenReady("));
    }

    @Test
    public void the_screen_and_the_sleep_mode_switch_the_path() throws IOException {
        String src = read("streamdeck/StreamDeckPlugin.java");
        assertTrue(body(src, "public void screen(boolean on)").contains("nativeMediaChanged()"));
        String wake = body(src, "public void setWakeOnKeyPress(PluginCall call)");
        assertTrue(wake.contains("NativeMediaRoute.modeOf(call.getString(\"mode\"), enabled, screenOff)"));
        assertTrue(wake.contains("nativeMediaChanged"));
        String changed = body(src, "private void nativeMediaChanged()");
        assertTrue(changed.contains("NativeMediaRoute.active(screenOn, locked, deckSleep) && !registry.isEmpty()"));
        assertTrue(changed.contains("nativePlayer().follow()"));
        assertTrue(changed.contains("nativePlayer.release()"));
    }

    @Test
    public void the_lock_and_the_open_decks_switch_the_path_too() throws IOException {
        String src = read("streamdeck/StreamDeckPlugin.java");
        for (String sig : new String[] { "public void screen(boolean on)", "public void userPresent()" }) {
            String b = body(src, sig);
            assertTrue(sig, b.contains("StreamDeckPlugin.this.locked = locked;"));
            assertTrue(sig, b.indexOf("locked = locked;") < b.indexOf("nativeMediaChanged()"));
        }
        String poll = src.substring(src.indexOf("private final LockPoll lockPoll"));
        poll = poll.substring(0, poll.indexOf("});"));
        assertTrue(poll.contains("this.locked = locked;"));
        assertTrue(poll.contains("nativeMediaChanged();"));
        assertTrue(body(src, "public void load()").contains("locked = deviceLocked();"));
        assertTrue(body(src, "@Override public void connected(DeckSession s)")
            .contains("mainHandler.post(StreamDeckPlugin.this::nativeMediaChanged)"));
        assertTrue(body(src, "@Override public void disconnected(DeckSession s, String reason)")
            .contains("mainHandler.post(StreamDeckPlugin.this::nativeMediaChanged)"));
    }

    @Test
    public void the_bridge_follows_the_service_it_joins_at_each_start() throws IOException {
        String bridge = read("media/DeckPlayerBridge.java");
        assertTrue(bridge.contains("new PlayerLink<>(MediaPlaybackService.RUNNING, this::connect, listener::changed)"));
        assertTrue(body(bridge, "public void follow()").contains("link.follow()"));
        String service = read("media/MediaPlaybackService.java");
        assertTrue(body(service, "public void onCreate()").contains("RUNNING.started();"));
        assertTrue(body(service, "public void onDestroy()").contains("RUNNING.stopped();"));
    }

    @Test
    public void the_neo_strip_follows_the_native_player_each_second() throws IOException {
        String src = read("streamdeck/StreamDeckPlugin.java");
        String changed = body(src, "private void nativePlayerChanged()");
        assertTrue(changed.contains("repaintNativeKeys()"));
        assertTrue(changed.contains("paintNativeStrip()"));
        String strip = body(src, "private void paintNativeStrip()");
        assertTrue(strip.contains("NeoStripView.of(nativePlayer.now(), nativeTrackOf)"));
        assertTrue(strip.contains("NeoStripRenderer.render(spec.infoBarW, spec.infoBarH, v, AndroidStripCanvas.FACTORY)"));
        assertTrue(strip.contains("new NeoInfoBarWriteJob(s, 0, jpeg, null)"));
        assertTrue(strip.contains("if (strips && v != null && nativePlayer.state().playing) mainHandler.postDelayed(stripTick, STRIP_TICK_MS)"));
        assertTrue("no tick without a strip", strip.contains("strips = true;"));
        String job = read("streamdeck/NeoInfoBarWriteJob.java");
        assertTrue(job.contains("if (call == null) return;"));
        assertFalse(job.replace("if (call != null) call.reject(reason);", "").contains("call.reject("));
    }

    @Test
    public void kept_lit_the_renderer_is_asked_to_stay_important_and_the_page_is_probed_once() throws IOException {
        String src = read("streamdeck/StreamDeckPlugin.java");
        assertTrue(body(src, "private void nativeMediaChanged()").contains("keepRendererImportant()"));
        String keep = body(src, "private void keepRendererImportant()");
        assertTrue(keep.contains("Build.VERSION.SDK_INT >= Build.VERSION_CODES.O"));
        assertTrue(keep.contains("setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)"));
        assertTrue(keep.contains("mainHandler.postDelayed(pageProbe, PAGE_PROBE_MS)"));
        String probe = body(src, "private void probePage()");
        assertTrue(probe.contains("if (!nativeActive) return;"));
        assertTrue(probe.contains("evaluateJavascript"));
        assertTrue(probe.contains("page alive"));
        assertTrue(probe.contains("page suspended"));
        assertTrue(body(src, "protected void handleOnDestroy()").contains("mainHandler.removeCallbacks(pageProbe)"));
    }

    @Test
    public void the_bridge_sends_the_commands_the_page_sends() throws IOException {
        String src = read("media/DeckPlayerBridge.java");
        assertTrue(src.contains("withController(\"play\", MediaController::play)"));
        assertTrue(src.contains("withController(\"pause\", MediaController::pause)"));
        assertTrue(src.contains("MediaController::seekToNext"));
        assertTrue(src.contains("MediaController::seekToPrevious"));
        assertTrue(src.contains("c.setShuffleModeEnabled(on)"));
        assertTrue(src.contains("PlayerModes.repeatOf(mode)"));
        assertTrue(src.contains("PlayerCommands.RESUME_LAST"));
        String volume = body(src, "public boolean volume(boolean up)");
        assertTrue(volume.contains("AudioManager.STREAM_MUSIC"));
        assertTrue(volume.contains("AudioManager.FLAG_SHOW_UI"));
        assertTrue(volume.contains("VolumeStep.adjustOf"));
        String state = body(src, "public NativeMediaKeys.State state()");
        assertTrue(state.contains("PlayerModes.isActive(c.getMediaItemCount(), c.getPlaybackState())"));
        assertTrue(state.contains("c.isPlaying()"));
    }
}
