package ca.erplibre.home.call;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.util.Log;

import ca.erplibre.home.ChatSockets;
import ca.erplibre.home.chatpush.CallWatchRpc;
import ca.erplibre.home.chatpush.ChatPushRuntime;
import ca.erplibre.home.chatpush.NativeSession;

import java.io.IOException;
import java.util.Calendar;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * CallWatch's Android side: one state thread (a scheduled executor whose
 * thread ends when idle), daemon threads for the Odoo reads, the bus
 * sockets on the shared client (ChatSockets.client), the line and the ring
 * through CallRegistry and CallRinger, the default network callback, the
 * cancel of an own invitation through ChatPushRuntime, and logcat under
 * CallPlugin.TAG.
 */
final class CallWatchAndroid implements CallWatch.Deps {

    private final Context app;
    private final ScheduledThreadPoolExecutor state;
    private final ExecutorService io;
    private final CallWatchRpc rpc;
    private final CallWatch.Sockets sockets;
    private final CallWatch.Ringer ringer;

    CallWatchAndroid(Context app) {
        this.app = app;
        state = new ScheduledThreadPoolExecutor(1, daemon("call-watch"));
        state.setKeepAliveTime(30, TimeUnit.SECONDS);
        state.allowCoreThreadTimeOut(true);
        io = Executors.newCachedThreadPool(daemon("call-watch-io"));
        // The socket client's pool, with a read timeout: an HTTP read must not wait forever
        rpc = new CallWatchRpc(ChatSockets.client().newBuilder()
            .readTimeout(30, TimeUnit.SECONDS).callTimeout(40, TimeUnit.SECONDS).build());
        sockets = CallWatchAndroid::openSocket;
        ringer = new AndroidRinger(app);
    }

    private static ThreadFactory daemon(String name) {
        return r -> {
            Thread t = new Thread(r, name);
            t.setDaemon(true);
            return t;
        };
    }

    @Override
    public long now() {
        return System.currentTimeMillis();
    }

    @Override
    public int minuteOfDay(long nowMs) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(nowMs);
        return c.get(Calendar.HOUR_OF_DAY) * 60 + c.get(Calendar.MINUTE);
    }

    @Override
    public double random() {
        return Math.random();
    }

    @Override
    public void post(Runnable r, long ms) {
        state.schedule(r, Math.max(0, ms), TimeUnit.MILLISECONDS);
    }

    @Override
    public void io(Runnable r) {
        io.execute(r);
    }

    @Override
    public CallWatch.Server server() {
        return new CallWatch.Server() {
            @Override
            public long alive(CallWatchConfig.Account a) throws CallWatchRpc.Expired, IOException {
                return rpc.alive(a.configId, a.odooUrl, a.database, a.sessionId, a.allowHttp);
            }

            @Override
            public String mailData(CallWatchConfig.Account a) throws CallWatchRpc.Expired, IOException {
                return rpc.mailData(a.configId, a.odooUrl, a.database, a.sessionId, a.allowHttp);
            }

            @Override
            public String channelInfo(CallWatchConfig.Account a, long channelId)
                    throws CallWatchRpc.Expired, IOException {
                return rpc.channelInfo(a.configId, a.odooUrl, a.database, a.sessionId, a.allowHttp, channelId);
            }
        };
    }

    @Override
    public CallWatch.Sockets sockets() {
        return sockets;
    }

    @Override
    public CallWatch.Ringer ringer() {
        return ringer;
    }

    @Override
    public Object watchNetwork(Runnable onAvailable) {
        ConnectivityManager cm = (ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return null;
        ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                onAvailable.run();
            }
        };
        try {
            cm.registerDefaultNetworkCallback(cb);
        } catch (RuntimeException e) {
            return null;
        }
        return cb;
    }

    @Override
    public void unwatchNetwork(Object handle) {
        ConnectivityManager cm = (ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null || !(handle instanceof ConnectivityManager.NetworkCallback)) return;
        try {
            cm.unregisterNetworkCallback((ConnectivityManager.NetworkCallback) handle);
        } catch (RuntimeException e) {
            // Already given back
        }
    }

    @Override
    public void cancelInvitation(String configId, long channelId, long memberId, NativeSession session,
            boolean allowHttp) {
        ChatPushRuntime.get(app).cancelInvitationAsync(configId, channelId, memberId, session, allowHttp, null);
    }

    @Override
    public void log(String line) {
        Log.i(CallPlugin.TAG, line);
    }

    /** A bus socket on the shared client; onClosing completes the close handshake. */
    static CallWatch.Socket openSocket(String url, Map<String, String> headers, CallWatch.Listener l) {
        Request.Builder rb = new Request.Builder().url(url);
        for (Map.Entry<String, String> h : headers.entrySet()) rb.header(h.getKey(), h.getValue());
        WebSocket ws = ChatSockets.client().newWebSocket(rb.build(), new WebSocketListener() {
            @Override
            public void onOpen(WebSocket webSocket, Response response) {
                l.opened();
            }

            @Override
            public void onMessage(WebSocket webSocket, String text) {
                l.message(text);
            }

            @Override
            public void onClosing(WebSocket webSocket, int code, String reason) {
                webSocket.close(code, reason);
                l.closed(code, reason);
            }

            @Override
            public void onFailure(WebSocket webSocket, Throwable t, Response r) {
                l.closed(1006, "");
            }
        });
        return new CallWatch.Socket() {
            @Override
            public void send(String text) {
                ws.send(text);
            }

            @Override
            public void close() {
                ws.close(1000, null);
            }
        };
    }

    /** The line and the ring of this process. */
    private static final class AndroidRinger implements CallWatch.Ringer {
        private final Context app;

        AndroidRinger(Context app) {
            this.app = app;
        }

        @Override
        public String current() {
            return CallRegistry.get().current();
        }

        @Override
        public boolean ring(String callId, String name, CallLabels labels, boolean silent, String odooUrl,
                String db, String sid) {
            return CallRinger.ringIncoming(app, callId, name, labels, silent, odooUrl, db, sid, null);
        }

        @Override
        public boolean pageLoaded() {
            return CallPlugin.pageLoaded();
        }

        @Override
        public void end(String callId, String cause) {
            CallRinger.ringTimeout.stop(callId);
            CallBackend b = CallBackend.shared(app);
            if (b != null) {
                b.end(callId, cause);
            } else {
                CallSession.drop(callId);
                CallRegistry.get().end(callId);
            }
        }
    }
}
