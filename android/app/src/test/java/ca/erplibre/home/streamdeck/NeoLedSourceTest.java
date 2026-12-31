package ca.erplibre.home.streamdeck;

import static org.junit.Assert.*;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

/**
 * Source checks on the Neo LED wiring, which needs a USB connection or a
 * Capacitor bridge to run: a LED write is not counted against the
 * session's health, a deck opened is written in full, stop waits for
 * an update under way, and the LEDs stay out of the page write gate.
 */
public class NeoLedSourceTest {

    /** Gradle runs unit tests from the module directory. */
    private static final String DIR = "src/main/java/ca/erplibre/home/streamdeck/";

    private static String source(String file) throws IOException {
        return new String(Files.readAllBytes(Paths.get(DIR + file)), StandardCharsets.UTF_8);
    }

    /** The body of the method whose signature starts with head. */
    private static String body(String file, String head) throws IOException {
        String src = source(file);
        int at = src.indexOf(head);
        assertTrue(head + " exists", at >= 0);
        return src.substring(at, src.indexOf("\n    }", at));
    }

    @Test
    public void a_failed_led_write_is_not_counted_against_the_session() throws IOException {
        String led = body("DeckSession.java", "public void setTouchPointColor(");
        assertTrue(led.contains("timeoutMs, false)"));
        String brightness = body("DeckSession.java", "public void setBrightness(");
        assertTrue(brightness.contains("sendFeature(FeatureReports.brightness(spec.transport, percent), timeoutMs)"));
    }

    @Test
    public void a_deck_opened_has_its_leds_written_in_full() throws IOException {
        assertTrue(source("StreamDeckPlugin.java").contains("leds.driver.connected(s.serial())"));
    }

    @Test
    public void stop_refuses_writes_and_waits_for_the_update_under_way() throws IOException {
        String stop = body("NeoLedThread.java", "void stop()");
        assertTrue(stop.contains("stopped = true"));
        assertTrue(stop.indexOf("shutdownNow()") < stop.indexOf("awaitTermination("));
        assertTrue(source("NeoLedThread.java").contains("if (stopped) throw"));
    }

    @Test
    public void destroy_stops_the_leds_before_writing_them_black() throws IOException {
        String destroy = body("StreamDeckPlugin.java", "protected void handleOnDestroy()");
        assertTrue(destroy.indexOf("leds.stop()") < destroy.indexOf("resetAllSessions()"));
    }

    @Test
    public void the_leds_are_written_outside_the_page_write_gate() throws IOException {
        String thread = source("NeoLedThread.java");
        assertTrue(thread.contains("s.setTouchPointColor(index, rgb)"));
        assertFalse("a LED write is a control transfer, never a queued page write",
            thread.contains("queue()") || thread.contains("PageWriteGate"));
        String led = body("DeckSession.java", "public void setTouchPointColor(");
        assertFalse(led.contains("queue"));
        for (String sig : new String[] {"public void setNeoLeds(PluginCall call)", "public void flashNeoLed(PluginCall call)"}) {
            String b = body("StreamDeckPlugin.java", sig);
            assertFalse(sig + " passes while the plugin owns the keys", b.contains("pageWrites"));
        }
        assertFalse("the gate knows key and strip writes only", source("PageWriteGate.java").contains("TouchPoint"));
    }
}
