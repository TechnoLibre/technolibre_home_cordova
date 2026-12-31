package ca.erplibre.home.streamdeck;

import static org.junit.Assert.*;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

/**
 * A source check on the deck's input events, whose emitters need a USB
 * session and a Capacitor bridge to run: each keyChanged, dialPressed,
 * dialRotated, lcdTouched and neoTouched carries atMs, the wall-clock time
 * the reader saw it, and an event the plugin held until
 * the page listened goes out marked held, so the page tells a press it
 * receives late because it was suspended from one held on purpose.
 */
public class KeyPressTimeSourceTest {

    private static String read(String file) throws IOException {
        return new String(Files.readAllBytes(
            Paths.get("src/main/java/ca/erplibre/home/streamdeck/" + file)), StandardCharsets.UTF_8);
    }

    @Test
    public void a_key_event_carries_the_wall_clock_time_it_was_read() throws IOException {
        String src = read("DeckSession.java");
        int key = src.indexOf("case KEY:");
        assertTrue(key >= 0);
        String block = src.substring(key, src.indexOf("break;", key));
        assertTrue(block, block.contains("ev.put(\"atMs\", atMs)"));
        assertTrue(src.contains("long atMs = System.currentTimeMillis();"));
    }

    @Test
    public void every_input_event_carries_the_wall_clock_time_it_was_read() throws IOException {
        String src = read("DeckSession.java");
        for (String kind : new String[] { "case DIAL_PRESS:", "case DIAL_ROTATE:", "case LCD_TOUCH:", "case NEO_TOUCH:" }) {
            int at = src.indexOf(kind);
            assertTrue(kind, at >= 0);
            String block = src.substring(at, src.indexOf("break;", at));
            assertTrue(kind, block.contains("ev.put(\"atMs\", atMs)"));
        }
        int key = src.indexOf("case KEY:");
        assertTrue(src.substring(key, src.indexOf("break;", key)).contains("ev.put(\"atMs\", atMs)"));
    }

    @Test
    public void an_event_held_before_the_page_listened_goes_out_marked_held() throws IOException {
        String src = read("StreamDeckPlugin.java");
        int at = src.indexOf("public void deliverHeld(JSObject ev)");
        assertTrue(at >= 0);
        String body = src.substring(at, src.indexOf("}", at));
        assertTrue(body, body.contains("ev.put(\"held\", true)"));
    }
}
