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
 * command is the one MediaPlayerPlugin sends for the page; a page key
 * turns the page on the reader and its keys are written once, the page
 * told of every turn and of the path's switch; the Neo strip
 * is drawn from the native player and written without a call to settle;
 * kept lit, the WebView's renderer is asked to stay important and the
 * page probed once per stretch off, a try the path does not rely on; the
 * page's key and strip writes pass the gate the takeover closes
 * (PageWriteGate).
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
        String connected = body(src, "@Override public void connected(DeckSession s)");
        assertTrue(connected.contains("nativeMediaChanged();"));
        assertTrue("a deck opened again holds no key written before",
            connected.contains("nativeKeys.forgetPainted(deckId);"));
        String disconnected = body(src, "@Override public void disconnected(DeckSession s, String reason)");
        assertTrue(disconnected.contains("mainHandler.post(StreamDeckPlugin.this::nativeMediaChanged)"));
        assertTrue("an unplugged deck's layout is forgotten, as the page forgets it",
            disconnected.contains("pageWrites.forget(s.serial());"));
    }

    @Test
    public void a_page_key_turns_the_page_on_the_reader_and_its_keys_are_written_once() throws IOException {
        String src = read("streamdeck/StreamDeckPlugin.java");
        String route = body(src, "private void routeKey(JSObject ev)");
        assertTrue(route.contains("NativeMediaRoute.isPageKey(action)"));
        assertTrue("turned on the reader, before the next press reads the page",
            route.contains("int page = nativeKeys.press(deckId, key);"));
        assertTrue(route.contains("nativePageTurned(deckId, action, page)"));
        String turned = body(src, "private void nativePageTurned(String deckId, String action, int page)");
        assertTrue(turned.contains("\"native page press \" + action"));
        assertTrue(turned.contains("emitter.emit(\"nativeKeys\", nativeKeysEvent())"));
        assertTrue(turned.contains("scheduleNativeKeys()"));
        String schedule = body(src, "private void scheduleNativeKeys()");
        assertTrue(schedule.contains("if (nativeKeysPosted) return;"));
        String write = body(src, "private void writeNativeKeys()");
        assertTrue(write.contains("nativeKeys.writes(deckId, s.spec().keyCount, state)"));
        assertTrue(write.contains("s.queue().offerCoalesce(new ImageWriteJob(s, w.key, w.image, null))"));
        assertTrue(write.contains("nativePlayer.whenReady(this::scheduleNativeKeys)"));
        assertTrue("the page shown is written at the takeover, before the player connects",
            write.indexOf("nativeKeys.writes(") < write.indexOf("nativePlayer.whenReady(this::scheduleNativeKeys)"));
        assertTrue(write.contains("boolean settled = nativePlayer.settled();"));
        assertTrue("the faces the page drew while the player's state is not known",
            write.contains("settled && nativePlayer.connected() ? nativePlayer.state() : null"));
        String changed = body(src, "private void nativeMediaChanged()");
        assertTrue(changed.contains("nativeKeys.forgetPainted();"));
        assertTrue(changed.contains("emitter.emit(\"nativeKeys\", nativeKeysEvent())"));
        String push = body(src, "public void setNativeMediaKeys(PluginCall call)");
        assertTrue(push.contains("pageWrites.put(deckId, s.queue(), layout, asked == null ? 0 : asked)"));
        String page = body(src, "public void setNativePage(PluginCall call)");
        assertTrue("the plugin keeps its own page while it owns the deck",
            page.contains("page == null ? nativeKeys.pageOf(deckId) : pageWrites.setPage(deckId, page)"));
        assertFalse("checked and set in one step, against the takeover", page.contains("nativeKeys.setPage("));
    }

    @Test
    public void the_page_key_and_strip_writes_go_through_the_gate_the_takeover_closes() throws IOException {
        String src = read("streamdeck/StreamDeckPlugin.java");
        String[] keyWrites = {
            "public void setKeyImage(PluginCall call)",
            "public void setKeyImagesBatch(PluginCall call)",
            "public void clearKey(PluginCall call)",
        };
        for (String sig : keyWrites) {
            String b = body(src, sig);
            assertTrue(sig, b.contains("pageWrites.offerKey") || b.contains("pageWrites.offerKeys"));
            assertFalse(sig + " never queues around the gate", b.contains("offerCoalesce"));
            assertTrue(sig, b.contains("logPageWriteDropped(\"key\""));
        }
        String strip = body(src, "public void setInfoBar(PluginCall call)");
        assertTrue(strip.contains("pageWrites.offerStrip(s.queue(), new NeoInfoBarWriteJob(s, index, raw, call))"));
        assertFalse(strip.contains("offerCoalesce"));
        String changed = body(src, "private void nativeMediaChanged()");
        assertTrue(changed.contains("if (!pageWrites.setActive(now, open)) return;"));
        assertTrue("every open deck's queue is handed to the takeover",
            changed.contains("for (DeckSession s : registry.sessions()) open.put(s.serial(), s.queue());"));
        assertFalse("one flag, the gate's", src.contains("nativeActive"));
    }

    @Test
    public void an_album_key_starts_its_album_as_the_page_does() throws IOException {
        String src = read("streamdeck/StreamDeckPlugin.java");
        String route = body(src, "private void routeKey(JSObject ev)");
        assertTrue(route.contains("NativeMediaRoute.isAlbumKey(action)"));
        assertTrue(route.contains("runNativeAlbum(tag)"));
        String run = body(src, "private void runNativeAlbum(String tag)");
        assertTrue(run.contains("\"native album press: \""));
        assertTrue(run.contains("NativeMediaKeys.runAlbum(tag, p)"));
        assertTrue(run.indexOf("p.join();") >= 0 && run.indexOf("p.join();") < run.indexOf("p.whenReady("));
        String bridge = read("media/DeckPlayerBridge.java");
        String bound = body(bridge, "public void albumBound(String tag)");
        assertTrue("the TAG the page's tagAction sends, its text as it is",
            bound.contains("new SessionCommand(PlayerCommands.TAG, Bundle.EMPTY)"));
        assertTrue(bound.contains("new JSONObject().put(\"text\", tag).toString()"));
        String activity = body(bridge, "public void albumInActivity(String tag)");
        assertTrue(activity.contains("new Intent(context, MediaKeyActivity.class)"));
        assertTrue(activity.contains("MediaKeyActivity.EXTRA_TAG, tag"));
        assertTrue(activity.contains("MediaKeyActivity.EXTRA_TOKEN, token"));
        assertTrue(activity.contains("StartWait.shared()"));
        assertTrue("not started in time, the album goes bound, once",
            activity.contains("if (wait.expire(token)) albumBound(tag)"));
        assertTrue(activity.contains("MediaPlayerPlugin.START_WAIT_MS"));
        String settle = body(bridge, "private void logFailure(String what, ListenableFuture<SessionResult> r)");
        assertEquals("a command run after release drops its connection once it settles, either way",
            2, settle.split("link\\.dropUnlessFollowing\\(\\);", -1).length - 1);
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
        assertTrue(changed.contains("scheduleNativeKeys()"));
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
        assertTrue(probe.contains("if (!pageWrites.active()) return;"));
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

    @Test
    public void a_neo_touch_is_routed_before_the_page_gets_it_and_run_natively_once() throws IOException {
        String src = read("streamdeck/StreamDeckPlugin.java");
        String emitter = src.substring(src.indexOf("private final EventEmitter emitter"));
        emitter = emitter.substring(0, emitter.indexOf("};"));
        assertTrue(emitter.contains("if (\"neoTouched\".equals(name)) routeTouch(data);"));
        assertTrue(emitter.indexOf("routeTouch(data)") < emitter.indexOf("notifyListeners(name, data)"));
        String route = body(src, "private void routeTouch(JSObject ev)");
        assertTrue(route.contains("NativeMediaRoute.handlesTouch(screenOn, locked, deckSleep, nativeKeys.touchHanded(deckId), index)"));
        assertTrue(route.contains("ev.put(\"handledNatively\", true)"));
        assertTrue(route.contains("runNativeMedia(NativeMediaRoute.touchAction(index))"));
        String set = body(src, "public void setNativeMediaKeys(PluginCall call)");
        assertTrue(set.contains("nativeKeys.putTouch(deckId, touch)"));
        assertTrue(set.contains("s.spec().touchPoints > 0"));
    }

    @Test
    public void the_neo_leds_follow_the_native_player_without_the_page() throws IOException {
        String src = read("streamdeck/StreamDeckPlugin.java");
        String run = body(src, "private void runNativeMedia(String action)");
        assertTrue(run.contains("NativeMediaRoute.sideOf(action)"));
        assertTrue(run.contains("NativeMediaKeys.DONE.equals(result)"));
        assertTrue(run.contains("leds.driver.flash(side)"));
        assertTrue(body(src, "private void nativePlayerChanged()").contains("pushNativeUsable()"));
        String usable = body(src, "private void pushNativeUsable()");
        assertTrue(usable.contains("!pageWrites.active() || !nativeKeys.anyTouchHanded()"));
        assertTrue(usable.contains("leds.driver.setUsable(null)"));
        assertTrue(usable.contains("NeoLedUsable.of("));
        assertFalse("the glow reads the queue, never the page shown",
            usable.contains("pageOf(") || usable.contains("keyAt("));
        String turned = body(src, "private void nativePageTurned(String deckId, String action, int page)");
        assertFalse("a page turn leaves the LEDs alone", turned.contains("leds") || turned.contains("Usable"));
        String changed = body(src, "private void nativeMediaChanged()");
        assertTrue(changed.contains("pushNativeUsable()"));
        String set = body(src, "public void setNativeMediaKeys(PluginCall call)");
        assertTrue(set.contains("pushNativeUsable()"));
        String leds = body(src, "public void setNeoLeds(PluginCall call)");
        assertTrue(leds.contains("colours(call.getArray(\"glow\"))"));
        assertTrue(leds.contains("call.getBoolean(\"glowWhenUsable\")"));
    }

    @Test
    public void the_music_reaches_the_leds_with_no_page_in_the_way() throws IOException {
        // The PCM tee feeds PlaybackLevels on the player's thread, which
        // refreshes the LED thread: nothing on that path waits for the page.
        String thread = read("streamdeck/NeoLedThread.java");
        assertTrue(thread.contains("PlaybackLevels.SHARED.setListener(driver::refresh)"));
        for (String f : new String[] { "streamdeck/NeoLedThread.java", "audio/PlaybackLevels.java",
                "audio/LevelsTee.java", "streamdeck/leds/NeoLedDriver.java" }) {
            String src = read(f);
            assertFalse(f, src.contains("notifyListeners"));
            assertFalse(f, src.contains("WebView"));
            assertFalse(f, src.contains("getBridge"));
        }
    }
}
