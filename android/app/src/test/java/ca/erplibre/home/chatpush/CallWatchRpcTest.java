package ca.erplibre.home.chatpush;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.IOException;
import okhttp3.OkHttpClient;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

public class CallWatchRpcTest {

    private static final String SID = "sid_exemple_secret";

    private MockWebServer server;
    private CallWatchRpc rpc;
    private String url;

    @Before
    public void setUp() throws Exception {
        server = new MockWebServer();
        server.start();
        rpc = new CallWatchRpc(new OkHttpClient());
        url = server.url("/").toString();
    }

    @After
    public void tearDown() throws Exception {
        server.shutdown();
    }

    private void result(String json) {
        server.enqueue(new MockResponse().setBody("{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":" + json + "}"));
    }

    private static JSONObject paramsOf(RecordedRequest r) throws Exception {
        return new JSONObject(r.getBody().readUtf8()).getJSONObject("params");
    }

    @Test
    public void aLiveSessionGivesItsPartnerWithTheCookie() throws Exception {
        result("{\"uid\":2,\"partner_id\":3}");
        assertEquals(3, rpc.alive("cfg", url, "db", SID, true));
        RecordedRequest r = server.takeRequest();
        assertEquals("/web/session/get_session_info", r.getPath());
        assertEquals("session_id=" + SID, r.getHeader("Cookie"));
    }

    @Test
    public void aSessionWithoutUserOrWithErrorOneHundredIsExpired() throws Exception {
        result("{\"uid\":false,\"partner_id\":4}");
        server.enqueue(new MockResponse().setBody(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"error\":{\"code\":100,\"message\":\"Odoo Session Expired\"}}"));
        for (int i = 0; i < 2; i++) {
            try {
                rpc.alive("cfg", url, "db", SID, true);
                fail("expired");
            } catch (CallWatchRpc.Expired expected) {
                assertFalse(expected.getMessage() != null && expected.getMessage().contains(SID));
            }
        }
    }

    @Test
    public void aServerErrorIsAnIoErrorWithoutTheSessionOrTheUrl() throws Exception {
        server.enqueue(new MockResponse().setResponseCode(502));
        try {
            rpc.alive("cfg", url, "db", SID, true);
            fail("unreachable");
        } catch (IOException expected) {
            assertFalse(expected.getMessage().contains(SID));
            assertFalse(expected.getMessage().contains(url));
        }
    }

    @Test
    public void mailDataAsksTheMemberChannelsAndGivesTheResultAsText() throws Exception {
        result("{\"Store\":{\"inbox\":{\"counter_bus_id\":120}}}");
        String text = rpc.mailData("cfg", url, "db", SID, true);
        assertEquals(120, new JSONObject(text).getJSONObject("Store").getJSONObject("inbox").getInt("counter_bus_id"));
        RecordedRequest r = server.takeRequest();
        assertEquals("/mail/data", r.getPath());
        JSONObject p = paramsOf(r);
        assertTrue(p.getBoolean("channels_as_member"));
        assertTrue(p.has("init_messaging"));
    }

    @Test
    public void channelInfoAsksTheChannelAndIsNullForOneTheServerDoesNotShow() throws Exception {
        result("{\"discuss.channel\":[{\"id\":9,\"channel_type\":\"group\"}]}");
        server.enqueue(new MockResponse().setBody("{\"jsonrpc\":\"2.0\",\"id\":1}"));
        String text = rpc.channelInfo("cfg", url, "db", SID, true, 9);
        assertEquals(9, new JSONObject(text).getJSONArray("discuss.channel").getJSONObject(0).getInt("id"));
        RecordedRequest r = server.takeRequest();
        assertEquals("/discuss/channel/info", r.getPath());
        assertEquals(9, paramsOf(r).getLong("channel_id"));
        assertNull(rpc.channelInfo("cfg", url, "db", SID, true, 10));
    }

    @Test
    public void httpIsRefusedUnlessAllowed() throws Exception {
        assertFalse(CallWatchRpc.allowed(url, false));
        assertTrue(CallWatchRpc.allowed(url, true));
        assertTrue(CallWatchRpc.allowed("https://odoo.example.com", false));
        try {
            rpc.alive("cfg", url, "db", SID, false);
            fail("refused");
        } catch (IOException expected) {
            assertEquals(0, server.getRequestCount());
        }
    }
}
