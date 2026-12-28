package ca.erplibre.home.chatpush;

import java.io.IOException;
import okhttp3.OkHttpClient;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The three Odoo routes the native call watch reads, through OdooJson (no
 * redirect, the session in a Cookie header): get_session_info to know the
 * session alive before each subscribe, /mail/data for an account's cold
 * call state, /discuss/channel/info for a conversation the page did not
 * list. All read-only. Public for ca.erplibre.home.call.CallWatch; the
 * session goes in as plain values and is kept nowhere. An exception message
 * carries a kind and at most an HTTP status: never the session, a URL or a
 * body.
 */
public final class CallWatchRpc {

    /** The session is dead: get_session_info names no user, or Odoo answers session expired. */
    public static final class Expired extends Exception {
        Expired() {
            super("session expired");
        }
    }

    private final OdooJson json;

    public CallWatchRpc(OkHttpClient base) {
        this.json = new OdooJson(base);
    }

    /** Whether the server URL may be called: https always, http only with allowHttp (HttpPolicy). */
    public static boolean allowed(String url, boolean allowHttp) {
        return HttpPolicy.allowed(url, allowHttp);
    }

    /** The session's own partner id, -1 when it names none; Expired when the session has no user. */
    public long alive(String configId, String odooUrl, String database, String sessionId, boolean allowHttp)
            throws Expired, IOException {
        Object info = call(configId, odooUrl, database, sessionId, "/web/session/get_session_info",
            new JSONObject(), allowHttp);
        if (!(info instanceof JSONObject)) throw new IOException("PROTOCOL");
        JSONObject o = (JSONObject) info;
        if (!(o.opt("uid") instanceof Number)) throw new Expired();
        return OdooDirect.selfPartnerOf(o);
    }

    /** The /mail/data result {init_messaging, channels_as_member} as JSON text. */
    public String mailData(String configId, String odooUrl, String database, String sessionId, boolean allowHttp)
            throws Expired, IOException {
        JSONObject params = new JSONObject();
        try {
            params.put("init_messaging", new JSONObject()).put("channels_as_member", true);
        } catch (JSONException e) {
            throw new IOException("PROTOCOL");
        }
        Object result = call(configId, odooUrl, database, sessionId, "/mail/data", params, allowHttp);
        if (!(result instanceof JSONObject)) throw new IOException("PROTOCOL");
        return result.toString();
    }

    /** The /discuss/channel/info result of channelId as JSON text, null when the server shows no such channel. */
    public String channelInfo(String configId, String odooUrl, String database, String sessionId, boolean allowHttp,
            long channelId) throws Expired, IOException {
        JSONObject params = new JSONObject();
        try {
            params.put("channel_id", channelId);
        } catch (JSONException e) {
            throw new IOException("PROTOCOL");
        }
        Object result = call(configId, odooUrl, database, sessionId, "/discuss/channel/info", params, allowHttp);
        return result instanceof JSONObject ? result.toString() : null;
    }

    private Object call(String configId, String odooUrl, String database, String sessionId, String path,
            JSONObject params, boolean allowHttp) throws Expired, IOException {
        try {
            return json.call(NativeSession.forCall(configId, odooUrl, database, sessionId), path, params, allowHttp);
        } catch (OdooDirectException e) {
            if (e.kind() == OdooDirectException.Kind.SESSION_EXPIRED) throw new Expired();
            throw new IOException(e.kind().name());
        }
    }
}
