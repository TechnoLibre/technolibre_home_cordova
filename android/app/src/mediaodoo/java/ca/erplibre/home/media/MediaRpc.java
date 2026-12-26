package ca.erplibre.home.media;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.UnknownServiceException;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * One execute_kw call through Odoo's /jsonrpc, authenticated by the pairing
 * key as the password of execute_kw, so the transfer service drives
 * mobile_begin, mobile_finish, mobile_status and mobile_abort while the
 * WebView sleeps. No cookie is sent and no redirect is followed. The call
 * in flight can be cancelled from another thread (cancel), which ends it
 * as UNREACHABLE.
 */
final class MediaRpc {

    static final MediaType JSON = MediaType.parse("application/json; charset=utf-8");
    static final String ACCESS_DENIED = "odoo.exceptions.AccessDenied";

    private final OkHttpClient http;
    private volatile Call current;

    MediaRpc(OkHttpClient http) {
        this.http = http;
    }

    /**
     * The client every transfer request uses: 30 s to connect, 120 s to read
     * or write a chunk, no total bound (a body is streamed), no redirect, and
     * OkHttp's default of no cookie jar.
     */
    static OkHttpClient client() {
        return new OkHttpClient.Builder()
            .connectTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(120, TimeUnit.SECONDS)
            .readTimeout(120, TimeUnit.SECONDS)
            .callTimeout(0, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build();
    }

    void cancel() {
        Call c = current;
        if (c != null) c.cancel();
    }

    /** The result of model.method(*args) as the key's user; a JSON null reads as JSONObject.NULL. */
    Object call(TransferKeys.Key k, String model, String method, JSONArray args) throws MediaRpcException {
        if (!MediaRoutes.allowed(k.url, k.allowHttp)) throw MediaRpcException.of(MediaRpcException.Kind.HTTP_REFUSED);
        String body;
        try {
            JSONArray all = new JSONArray().put(k.db).put(k.uid).put(k.key).put(model).put(method).put(args);
            JSONObject params = new JSONObject().put("service", "object").put("method", "execute_kw").put("args", all);
            body = new JSONObject().put("jsonrpc", "2.0").put("method", "call").put("id", 1).put("params", params)
                .toString();
        } catch (JSONException e) {
            throw MediaRpcException.of(MediaRpcException.Kind.PROTOCOL);
        }
        Request request = new Request.Builder().url(MediaRoutes.jsonrpc(k)).post(RequestBody.create(body, JSON)).build();
        String text;
        Call call = http.newCall(request);
        current = call;
        try (Response r = call.execute()) {
            if (r.code() != 200) throw new MediaRpcException(MediaRpcException.Kind.HTTP, null, null, r.code());
            ResponseBody rb = r.body();
            text = rb == null ? "" : rb.string();
        } catch (UnknownServiceException e) {
            throw MediaRpcException.of(MediaRpcException.Kind.HTTP_REFUSED);
        } catch (IOException e) {
            throw MediaRpcException.of(MediaRpcException.Kind.UNREACHABLE);
        } finally {
            current = null;
        }
        JSONObject json;
        try {
            json = new JSONObject(text);
        } catch (JSONException e) {
            throw MediaRpcException.of(MediaRpcException.Kind.PROTOCOL);
        }
        JSONObject error = json.optJSONObject("error");
        if (error != null) {
            JSONObject data = error.optJSONObject("data");
            String name = data == null ? null : data.optString("name", null);
            if (ACCESS_DENIED.equals(name)) throw MediaRpcException.of(MediaRpcException.Kind.KEY_REFUSED);
            JSONObject context = data == null ? null : data.optJSONObject("context");
            String code = context == null ? null : context.optString("code", null);
            if (code != null && !code.isEmpty()) {
                throw new MediaRpcException(MediaRpcException.Kind.CODE, code, context, 0);
            }
            throw MediaRpcException.of(MediaRpcException.Kind.PROTOCOL);
        }
        if (!json.has("result")) return JSONObject.NULL;
        return json.opt("result");
    }
}
