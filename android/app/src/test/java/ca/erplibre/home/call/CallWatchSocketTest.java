package ca.erplibre.home.call;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** The watch's real socket (CallWatchAndroid.openSocket) against a websocket server. */
public class CallWatchSocketTest {

    private MockWebServer server;
    private final BlockingQueue<String> events = new LinkedBlockingQueue<>();
    private final BlockingQueue<String> received = new LinkedBlockingQueue<>();
    private volatile WebSocket serverSide;

    @Before
    public void setUp() throws Exception {
        server = new MockWebServer();
        server.start();
    }

    @After
    public void tearDown() throws Exception {
        server.shutdown();
    }

    private CallWatch.Listener listener() {
        return new CallWatch.Listener() {
            @Override public void opened() { events.add("open"); }
            @Override public void message(String text) { events.add("message " + text); }
            @Override public void closed(int code, String reason) { events.add("closed " + code + " " + reason); }
        };
    }

    private void upgrade() {
        server.enqueue(new MockResponse().withWebSocketUpgrade(new WebSocketListener() {
            @Override public void onOpen(WebSocket ws, Response r) { serverSide = ws; }
            @Override public void onMessage(WebSocket ws, String text) { received.add(text); }
        }));
    }

    @Test
    public void theUpgradeCarriesOriginAndCookieAndFramesFlowBothWays() throws Exception {
        upgrade();
        String base = server.url("/").toString();
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Origin", CallWatch.origin(base));
        headers.put("Cookie", "session_id=sid_exemple_secret");
        CallWatch.Socket s = CallWatchAndroid.openSocket(CallWatch.wsUrl(base, null), headers, listener());
        assertEquals("open", events.poll(5, TimeUnit.SECONDS));
        RecordedRequest r = server.takeRequest(5, TimeUnit.SECONDS);
        assertEquals("/websocket?version=18.0-7", r.getPath());
        assertEquals(CallWatch.origin(base), r.getHeader("Origin"));
        assertEquals("session_id=sid_exemple_secret", r.getHeader("Cookie"));
        s.send("{\"event_name\":\"subscribe\"}");
        assertEquals("{\"event_name\":\"subscribe\"}", received.poll(5, TimeUnit.SECONDS));
        serverSide.send("[]");
        assertEquals("message []", events.poll(5, TimeUnit.SECONDS));
    }

    @Test
    public void theServersCloseCodeReachesTheWatch() throws Exception {
        upgrade();
        String base = server.url("/").toString();
        CallWatchAndroid.openSocket(CallWatch.wsUrl(base, null), new LinkedHashMap<String, String>(), listener());
        assertEquals("open", events.poll(5, TimeUnit.SECONDS));
        for (int i = 0; i < 50 && serverSide == null; i++) Thread.sleep(20);
        assertNotNull(serverSide);
        serverSide.close(4001, "");
        String closed = events.poll(5, TimeUnit.SECONDS);
        assertTrue(closed, closed.startsWith("closed 4001"));
    }
}
