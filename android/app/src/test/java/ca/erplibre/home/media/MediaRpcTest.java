package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.fail;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;

/** execute_kw over /jsonrpc with the pairing key, and how its failures read. */
public class MediaRpcTest {

    private MockWebServer server;

    @Before
    public void start() throws Exception {
        server = new MockWebServer();
        server.start();
    }

    @After
    public void stop() throws Exception {
        server.shutdown();
    }

    private TransferKeys.Key key() {
        return new TransferKeys.Key("s", server.url("/").toString(), "db1", "k-invented", "dev-1", 7L, true, false);
    }

    private static MockResponse error(JSONObject data) throws Exception {
        return new MockResponse().setHeader("Content-Type", "application/json").setBody(new JSONObject()
            .put("jsonrpc", "2.0").put("id", 1)
            .put("error", new JSONObject().put("code", 200).put("message", "Odoo Server Error").put("data", data))
            .toString());
    }

    private MediaRpcException failing() {
        try {
            new MediaRpc(MediaRpc.client()).call(key(), "erplibre.media.upload", "mobile_begin", new JSONArray());
            fail();
            return null;
        } catch (MediaRpcException e) {
            return e;
        }
    }

    @Test
    public void posts_execute_kw_with_db_uid_and_key() throws Exception {
        server.enqueue(new MockResponse().setBody("{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"state\":\"exists\"}}"));
        Object r = new MediaRpc(MediaRpc.client()).call(key(), "erplibre.media.upload", "mobile_begin",
            new JSONArray().put(3));
        assertEquals("exists", ((JSONObject) r).getString("state"));
        RecordedRequest req = server.takeRequest();
        assertEquals("/jsonrpc", req.getPath());
        assertNull(req.getHeader("Cookie"));
        JSONObject params = new JSONObject(req.getBody().readUtf8()).getJSONObject("params");
        assertEquals("object", params.getString("service"));
        assertEquals("execute_kw", params.getString("method"));
        JSONArray args = params.getJSONArray("args");
        assertEquals("db1", args.getString(0));
        assertEquals(7, args.getInt(1));
        assertEquals("k-invented", args.getString(2));
        assertEquals("erplibre.media.upload", args.getString(3));
        assertEquals("mobile_begin", args.getString(4));
        assertEquals(3, args.getJSONArray(5).getInt(0));
    }

    @Test
    public void access_denied_is_key_refused() throws Exception {
        server.enqueue(error(new JSONObject().put("name", "odoo.exceptions.AccessDenied")));
        assertEquals(MediaRpcException.Kind.KEY_REFUSED, failing().kind);
    }

    @Test
    public void a_contract_code_comes_from_error_data_context() throws Exception {
        server.enqueue(error(new JSONObject().put("name", "odoo.addons.x.MediaError")
            .put("context", new JSONObject().put("code", "quota_exceeded").put("used", 5).put("quota", 10))));
        MediaRpcException e = failing();
        assertEquals(MediaRpcException.Kind.CODE, e.kind);
        assertEquals("quota_exceeded", e.code);
        assertEquals(5L, e.context.getLong("used"));
    }

    @Test
    public void http_is_refused_before_any_request() {
        TransferKeys.Key k = new TransferKeys.Key("s", server.url("/").toString(), "db1", "k-invented", "dev-1", 7L,
            false, false);
        try {
            new MediaRpc(MediaRpc.client()).call(k, "m", "f", new JSONArray());
            fail();
        } catch (MediaRpcException e) {
            assertEquals(MediaRpcException.Kind.HTTP_REFUSED, e.kind);
        }
        assertEquals(0, server.getRequestCount());
    }

    @Test
    public void the_key_never_appears_in_a_message() throws Exception {
        server.enqueue(error(new JSONObject().put("name", "odoo.exceptions.AccessDenied").put("debug", "k-invented")));
        server.enqueue(error(new JSONObject().put("context", new JSONObject().put("code", "busy"))));
        server.enqueue(new MockResponse().setResponseCode(500).setBody("k-invented"));
        server.enqueue(new MockResponse().setBody("k-invented not json"));
        server.enqueue(new MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AT_START));
        for (int i = 0; i < 5; i++) assertFalse(failing().getMessage().contains("k-invented"));
    }

    @Test
    public void a_redirect_is_not_followed() {
        server.enqueue(new MockResponse().setResponseCode(302).setHeader("Location", "/web/login"));
        MediaRpcException e = failing();
        assertEquals(MediaRpcException.Kind.HTTP, e.kind);
        assertEquals(302, e.status);
        assertEquals(1, server.getRequestCount());
    }
}
