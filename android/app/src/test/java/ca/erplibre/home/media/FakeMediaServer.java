package ca.erplibre.home.media;

import org.json.JSONArray;
import org.json.JSONObject;

import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import okhttp3.mockwebserver.Dispatcher;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.RecordedRequest;

/**
 * A MockWebServer dispatcher that plays erplibre_mobile_media's upload side
 * per the contract: /jsonrpc mobile_begin, mobile_finish, mobile_status and
 * mobile_abort, and PUT /erplibre_mobile_media/api/upload/{upload}. Each
 * knob replaces one answer: rpc.get(method) holds rules consumed in order,
 * puts holds rules for the next PUTs. A rule answers null to fall back to
 * the default behaviour.
 */
final class FakeMediaServer extends Dispatcher {

    interface RpcRule {
        /** A JSONObject result, an Err, a MockResponse, or null for the default. */
        Object answer(FakeMediaServer s, JSONArray args) throws Exception;
    }

    interface PutRule {
        MockResponse answer(FakeMediaServer s, long offset, byte[] body) throws Exception;
    }

    static final class Err {
        final JSONObject context;

        Err(String code, Object... kv) throws Exception {
            context = new JSONObject().put("code", code);
            for (int i = 0; i + 1 < kv.length; i += 2) context.put((String) kv[i], kv[i + 1]);
        }
    }

    final Map<String, Deque<RpcRule>> rpc = new HashMap<>();
    final Deque<PutRule> puts = new ArrayDeque<>();
    final List<String> methods = new ArrayList<>();
    final List<JSONArray> argsOf = new ArrayList<>();
    final List<RecordedRequest> putRequests = new ArrayList<>();
    final List<byte[]> putBodies = new ArrayList<>();
    final List<Long> putOffsets = new ArrayList<>();

    long declared;
    long received;
    int chunkSize = 8_388_608;
    String upload = "u1";
    int uploadSeq = 1;
    String state = "open";
    long trackId = 41;
    int openUploads;
    int maxOpenUploads;
    byte[] stored = new byte[0];

    synchronized void onRpc(String method, RpcRule r) {
        rpc.computeIfAbsent(method, m -> new ArrayDeque<>()).add(r);
    }

    synchronized void onPut(PutRule r) {
        puts.add(r);
    }

    synchronized List<JSONArray> calls(String method) {
        List<JSONArray> out = new ArrayList<>();
        for (int i = 0; i < methods.size(); i++) if (methods.get(i).equals(method)) out.add(argsOf.get(i));
        return out;
    }

    static MockResponse json(int status, JSONObject o) {
        return new MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json")
            .setBody(o.toString());
    }

    static MockResponse routeError(int status, String code, Object... kv) throws Exception {
        JSONObject o = new JSONObject().put("error", code);
        for (int i = 0; i + 1 < kv.length; i += 2) o.put((String) kv[i], kv[i + 1]);
        return json(status, o);
    }

    static MockResponse html(int status) {
        return new MockResponse().setResponseCode(status).setHeader("Content-Type", "text/html")
            .setBody("<html><body>" + status + "</body></html>");
    }

    static String sha(byte[] b, int off, int len) throws Exception {
        MessageDigest d = MessageDigest.getInstance("SHA-256");
        d.update(b, off, len);
        return StreamHash.hex(d.digest());
    }

    @Override
    public synchronized MockResponse dispatch(RecordedRequest r) {
        try {
            String path = r.getRequestUrl().encodedPath();
            if ("/jsonrpc".equals(path)) return rpc(r);
            if (path.startsWith("/erplibre_mobile_media/api/upload/") && "PUT".equals(r.getMethod())) return put(r);
            return html(404);
        } catch (Exception e) {
            return html(500);
        }
    }

    private MockResponse rpc(RecordedRequest r) throws Exception {
        JSONObject body = new JSONObject(r.getBody().readUtf8());
        JSONArray all = body.getJSONObject("params").getJSONArray("args");
        String method = all.getString(4);
        JSONArray args = all.getJSONArray(5);
        methods.add(method);
        argsOf.add(args);
        Deque<RpcRule> rules = rpc.get(method);
        Object a = null;
        if (rules != null && !rules.isEmpty()) a = rules.poll().answer(this, args);
        if (a == null) a = defaultRpc(method, args);
        if (a instanceof MockResponse) return (MockResponse) a;
        JSONObject out = new JSONObject().put("jsonrpc", "2.0").put("id", body.opt("id"));
        if (a instanceof Err) {
            JSONObject data = new JSONObject().put("name", "odoo.addons.erplibre_mobile_media.exceptions.MediaError")
                .put("context", ((Err) a).context).put("debug", "Traceback k-invented");
            out.put("error", new JSONObject().put("code", 200).put("message", "Odoo Server Error").put("data", data));
        } else {
            out.put("result", a);
        }
        return json(200, out);
    }

    private Object defaultRpc(String method, JSONArray args) throws Exception {
        switch (method) {
            case "mobile_begin":
                declared = args.getLong(2);
                if ("done".equals(state)) {
                    received = 0;
                    stored = new byte[0];
                    upload = "u" + (++uploadSeq);
                }
                if (!"open".equals(state) && !"verifying".equals(state)) state = "open";
                openUploads++;
                maxOpenUploads = Math.max(maxOpenUploads, openUploads);
                return new JSONObject().put("state", "open").put("upload", upload).put("chunk_size", chunkSize)
                    .put("received", received);
            case "mobile_finish":
            case "mobile_status":
                if (received < declared) {
                    if ("mobile_status".equals(method)) return new JSONObject().put("state", "open").put("received", received);
                    return new Err("incomplete", "received", received);
                }
                state = "done";
                openUploads = Math.max(0, openUploads - 1);
                return new JSONObject().put("state", "done").put("track_id", trackId);
            case "mobile_abort":
                received = 0;
                stored = new byte[0];
                openUploads = Math.max(0, openUploads - 1);
                upload = "u" + (++uploadSeq);
                return new JSONObject().put("state", "aborted");
            default:
                return new Err("bad_request");
        }
    }

    private MockResponse put(RecordedRequest r) throws Exception {
        long offset = Long.parseLong(r.getRequestUrl().queryParameter("offset"));
        byte[] body = r.getBody().readByteArray();
        putRequests.add(r);
        putBodies.add(body);
        putOffsets.add(offset);
        if (!puts.isEmpty()) {
            MockResponse m = puts.poll().answer(this, offset, body);
            if (m != null) return m;
        }
        if (!sha(body, 0, body.length).equals(r.getHeader("X-Chunk-SHA256"))) {
            return routeError(422, "chunk_hash_mismatch");
        }
        if (offset != received) return routeError(409, "offset_mismatch", "received", received);
        if (offset + body.length > declared) return routeError(400, "beyond_size");
        byte[] next = new byte[(int) (offset + body.length)];
        System.arraycopy(stored, 0, next, 0, (int) Math.min(stored.length, offset));
        System.arraycopy(body, 0, next, (int) offset, body.length);
        stored = next;
        received = offset + body.length;
        return json(200, new JSONObject().put("received", received));
    }
}
