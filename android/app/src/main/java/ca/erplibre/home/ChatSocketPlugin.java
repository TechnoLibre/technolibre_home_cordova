package ca.erplibre.home;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import ca.erplibre.home.call.CallWatch;

import java.util.Collections;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * Native websocket for the Odoo bus. A WebView WebSocket cannot set the
 * session Cookie or the server's own Origin, which the bus checks; OkHttp
 * sends both from the headers of the call.
 *
 * One socket per id (the account's configId). Events carry the id:
 * chatSocketOpen {id}, chatSocketMessage {id, text},
 * chatSocketClose {id, code, reason}. A socket replaced or closed by the
 * app, or cancelled when the activity is destroyed, emits nothing further:
 * every callback first checks that its socket is still the one registered
 * under its id. status() lists the registered sockets for the developer
 * view of the buses: id, whether OkHttp reported it open, unsent bytes.
 * The native call watch (CallWatch) holds a voice account's bus while no
 * page does: open() takes the account from it before connecting, and the
 * destroy hands the page's accounts back to it, so there is never more
 * than one socket per account.
 */
@CapacitorPlugin(name = "ChatSocket")
public class ChatSocketPlugin extends Plugin {

    private final Map<String, WebSocket> sockets = new ConcurrentHashMap<>();

    /** The registered sockets whose onOpen ran, by identity; a socket leaves it when it leaves sockets. */
    private final Set<WebSocket> opened = Collections.newSetFromMap(new ConcurrentHashMap<WebSocket, Boolean>());

    /**
     * Registration invariant: OkHttp connects on its own thread as soon as
     * newWebSocket returns, so a callback can run before open() has stored
     * the socket. open() holds this lock across newWebSocket and the map
     * put, and every callback takes it before checking the map; a callback
     * therefore always sees its own socket registered, and a replaced or
     * closed socket is told apart by identity.
     */
    private final Object lock = new Object();

    @PluginMethod
    public void open(PluginCall call) {
        final String id = call.getString("id");
        String url = call.getString("url");
        if (id == null || id.isEmpty() || url == null || url.isEmpty()) {
            call.reject("id and url are required");
            return;
        }
        JSObject headers = call.getObject("headers", new JSObject());

        // The account is this page's from here: the native call watch closes its own socket of it first
        CallWatch.get(getContext()).pageOpens(id, this);

        WebSocket previous = sockets.remove(id);
        if (previous != null) {
            opened.remove(previous);
            previous.cancel();
        }

        Request.Builder rb;
        try {
            rb = new Request.Builder().url(url);
            if (headers != null) {
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    if (headers.isNull(key)) continue;
                    String value = headers.optString(key, null);
                    if (value != null) rb.header(key, value);
                }
            }
        } catch (RuntimeException e) {
            call.reject("Invalid request: " + e.getMessage());
            return;
        }

        Request request;
        try {
            request = rb.build();
        } catch (RuntimeException e) {
            call.reject("Invalid request: " + e.getMessage());
            return;
        }

        synchronized (lock) {
        WebSocket ws = ChatSockets.client().newWebSocket(request, new WebSocketListener() {
            @Override
            public void onOpen(WebSocket webSocket, Response response) {
                synchronized (lock) {
                    if (sockets.get(id) == webSocket) {
                        opened.add(webSocket);
                        notifyListeners("chatSocketOpen", idOnly(id));
                    }
                }
            }

            @Override
            public void onMessage(WebSocket webSocket, String text) {
                synchronized (lock) {
                    if (sockets.get(id) != webSocket) return;
                    JSObject data = idOnly(id);
                    data.put("text", text);
                    notifyListeners("chatSocketMessage", data);
                }
            }

            @Override
            public void onClosing(WebSocket webSocket, int code, String reason) {
                webSocket.close(code, reason);
                finish(id, webSocket, code, reason);
            }

            @Override
            public void onFailure(WebSocket webSocket, Throwable t, Response r) {
                String msg = t.getMessage();
                finish(id, webSocket, 1006, msg == null ? "" : msg);
            }
        });
        sockets.put(id, ws);
        }
        call.resolve();
    }

    /** Emits the close of a socket that is still registered, once. */
    private void finish(String id, WebSocket ws, int code, String reason) {
        synchronized (lock) {
            if (!sockets.remove(id, ws)) return;
            opened.remove(ws);
            JSObject data = idOnly(id);
            data.put("code", code);
            data.put("reason", reason);
            notifyListeners("chatSocketClose", data);
        }
    }

    private static JSObject idOnly(String id) {
        JSObject data = new JSObject();
        data.put("id", id);
        return data;
    }

    @PluginMethod
    public void send(PluginCall call) {
        String id = call.getString("id");
        String text = call.getString("text", "");
        WebSocket ws = id == null ? null : sockets.get(id);
        if (ws == null) {
            call.reject("No open socket for this id");
            return;
        }
        if (!ws.send(text)) {
            call.reject("Socket is closing");
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void close(PluginCall call) {
        String id = call.getString("id");
        WebSocket ws = id == null ? null : sockets.remove(id);
        if (ws != null) {
            opened.remove(ws);
            ws.close(1000, "");
        }
        call.resolve();
    }

    /** Resolves {sockets: [{id, open, queueSize}]}, sorted by id (ChatSockets.snapshot). */
    @PluginMethod
    public void status(PluginCall call) {
        JSArray list = new JSArray();
        for (ChatSockets.Entry e : ChatSockets.snapshot(sockets, opened, lock)) {
            JSObject o = idOnly(e.id);
            o.put("open", e.open);
            o.put("queueSize", e.queueSize);
            list.put(o);
        }
        JSObject result = new JSObject();
        result.put("sockets", list);
        call.resolve(result);
    }

    /**
     * The activity goes away while the process may live on (a permanent
     * service keeps it): every socket is cancelled, so none keeps pinging
     * the bus with the session cookie, and the next activity's plugin opens
     * the only connection. The sockets emit nothing more. The native call
     * watch then takes the voice accounts this page opened last, so that
     * their invitations still ring (CallWatch.pageGone).
     */
    @Override
    protected void handleOnDestroy() {
        ChatSockets.cancelAll(sockets, opened, lock);
        CallWatch.get(getContext()).pageGone(this);
        super.handleOnDestroy();
    }
}
