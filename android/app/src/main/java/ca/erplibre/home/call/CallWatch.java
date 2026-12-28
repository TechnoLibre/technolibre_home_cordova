package ca.erplibre.home.call;

import android.content.Context;

import ca.erplibre.home.chatpush.CallWatchRpc;
import ca.erplibre.home.chatpush.NativeSession;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * The process's native call watch: while no page owns the bus socket of a
 * voice account (CallWatchConfig, handed by the page), it opens its own,
 * reads the account's call invitations (CallBusParser) and rings them
 * through CallRinger, owner null; it stops a ring of its own when the
 * caller hangs up or the user answers on another device. No service of its
 * own: it lives as long as Android keeps the process.
 *
 * Ownership moves at the socket API. pageOpens(id, page), at the start of
 * ChatSocketPlugin.open, makes the account the page's: the native socket is
 * closed (code 1000) before it returns, and no native socket opens for it
 * from then on. pageGone(page), at the plugin's destroy, gives native code
 * every watched account that page opened last or that no page opened: an
 * account a newer page already opened stays that page's. From the first
 * pageGone, a config the page hands later starts the accounts no page owns.
 *
 * Each takeover reads /mail/data (the cold state) after get_session_info:
 * the replay floor is set to its counter_bus_id, every invitation the
 * server still holds rings, and an invitation the gone page rang (now
 * native code's, CallInvitations.handToNative) ends as cancelled when the
 * server no longer holds it; so does one a report of that page rang after
 * the handover, once no page is loaded. The socket then subscribes with
 * last = floor and no channel: Odoo adds the partner and member channels
 * itself. A reconnect asks get_session_info again, and /mail/data when the
 * floor is older than RETENTION_MS. A conversation joined later
 * (discuss.channel/joined, or an invitation in a conversation the
 * subscribe did not know) subscribes again on the same socket.
 *
 * An invitation rings once per key (CallInvitations), and only while the
 * bus state still names it: one cleared or replaced while its
 * conversation is read rings not. A ring ends only while its key is still
 * its call's invitation, never through an older one. A conversation the
 * page did not list is read with /discuss/channel/info first; a public
 * channel, or one that cannot be read, is never acted on. Then a busy
 * line, or a ring the platform refuses, ends its key as busy. Once the call is answered (the ledger, marked by CallPlugin) the
 * watch ends nothing of it.
 *
 * An invitation native code owns that ends declined, rung out (missed) or
 * busy is still on the server: the watch sends cancel_call_invitation for
 * the user's own member only, never leave_call. The backends call
 * {@link #callEnded} at the end of the held call, before its session
 * drops. The member comes from the page's list, then from the bus state,
 * then from /discuss/channel/info; an unknown member sends nothing, since
 * an empty member list cancels every member's invitation. The page's own
 * invitations are its machine's to cancel.
 *
 * Reconnects follow chatBus.ts: 4002 at once; 4001, or a session
 * get_session_info finds dead, drops the account's session and stops it
 * until the page hands a new one; 1000 OUTDATED_VERSION stops it; any other
 * close waits {@link #backoffMs}, and a default network coming up
 * reconnects at once, watched from an account's first connect, so that a
 * takeover with no network starts when one comes up. State changes run on one thread (Deps.post); network
 * reads run on another (Deps.io), so pageOpens never waits for them.
 *
 * Log lines (tag ErplibreCall): [call] {"kind":"watch","state","accounts","t"},
 * {"kind":"watch_socket","acct","event","code"} and
 * {"kind":"watch_cancel","acct","cause","member"}, an account named by
 * {@link #label}, a keyed hash whose key lives in this process only. No
 * session, server, database, id, name or payload is ever logged.
 */
public final class CallWatch {

    /** How long a cleared invitation waits for the own partner's session (answered elsewhere). */
    static final long ELSEWHERE_MS = 2_000;
    /** Odoo 18 keeps bus notifications this long (DEFAULT_GC_RETENTION_SECONDS). */
    static final long RETENTION_MS = 24L * 60 * 60 * 1000;
    /** A socket open this long resets the backoff. */
    static final long STABLE_MS = 60_000;
    /** The websocket version asked when the page knows none (chatBus.ts BUS_VERSION_FALLBACK). */
    static final String BUS_VERSION_FALLBACK = "18.0-7";

    /** What the watch reads from Odoo, for one account. */
    interface Server {
        /** The own partner id; Expired when the session has no user. */
        long alive(CallWatchConfig.Account a) throws CallWatchRpc.Expired, IOException;

        /** The /mail/data result as JSON text. */
        String mailData(CallWatchConfig.Account a) throws CallWatchRpc.Expired, IOException;

        /** The /discuss/channel/info result as JSON text, null when the server shows no such channel. */
        String channelInfo(CallWatchConfig.Account a, long channelId) throws CallWatchRpc.Expired, IOException;
    }

    /** The events of one socket, on any thread. */
    interface Listener {
        void opened();

        void message(String text);

        void closed(int code, String reason);
    }

    /** One websocket. */
    interface Socket {
        void send(String text);

        /** Closes with code 1000; no event follows. */
        void close();
    }

    interface Sockets {
        /** Opens url with headers, its events to l; IllegalArgumentException for a URL it cannot read. */
        Socket open(String url, Map<String, String> headers, Listener l);
    }

    /** The line and the ring (CallRegistry, CallRinger, the backend). */
    interface Ringer {
        /** The call holding the line, null when free. */
        String current();

        boolean ring(String callId, String name, CallLabels labels, boolean silent, String odooUrl, String db,
            String sid);

        /** Ends callId with cause through the backend. */
        void end(String callId, String cause);

        /** Whether a page's plugin is loaded now: a ring it reports is its own (CallRinger.report). */
        boolean pageLoaded();
    }

    /** Receives a status (see {@link #status}), on the state thread. */
    public interface StatusListener {
        void status(JSONObject status);
    }

    /** Android, the clock and the threads. */
    interface Deps {
        long now();

        /** Minutes from local midnight at nowMs (quiet hours). */
        int minuteOfDay(long nowMs);

        /** In [0, 1). */
        double random();

        /** Runs r on the state thread after ms (0: next), in post order for equal times. */
        void post(Runnable r, long ms);

        /** Runs r off the state thread. */
        void io(Runnable r);

        Server server();

        Sockets sockets();

        Ringer ringer();

        /** Calls onAvailable each time a default network comes up, until unwatchNetwork(handle). */
        Object watchNetwork(Runnable onAvailable);

        void unwatchNetwork(Object handle);

        /**
         * Sends cancel_call_invitation for memberId in channelId on session,
         * off the state thread; returns at once.
         */
        void cancelInvitation(String configId, long channelId, long memberId, NativeSession session,
            boolean allowHttp);

        void log(String line);
    }

    /** What the watch knows of one conversation it may ring in. */
    private static final class Info {
        final String type;
        final String name;
        final String muteUntilDt;

        Info(String type, String name, String muteUntilDt) {
            this.type = type == null ? "" : type;
            this.name = name == null ? "" : name;
            this.muteUntilDt = muteUntilDt;
        }
    }

    /** One watched account; every field but those the lock guards belongs to the state thread. */
    private final class Watched {
        final String configId;
        CallWatchConfig.Account cfg;
        CallBusParser.Account rtc;
        final Map<Long, Info> info = new HashMap<>();
        /** The conversations the last subscribe knew of. */
        final Set<Long> subscribed = new HashSet<>();
        /** The channel → inviting session of each invitation native code rings. */
        final Map<Long, Long> ringing = new HashMap<>();
        /** The channel → token of each cleared invitation waiting ELSEWHERE_MS. */
        final Map<Long, Integer> elsewhere = new HashMap<>();
        /** Keys whose conversation could not be read: not read again. */
        final Set<CallInvitations.Key> unreadable = new HashSet<>();
        boolean running;
        boolean coldOwed;
        boolean stopped;
        String deadSid;
        int failures;
        long openedAt;
        int retry;
        int seq;
        /** The run token of the connect in flight, -1 for none. */
        int inFlight = -1;
        /** The connection the socket events belong to; guarded by lock. */
        Conn conn;
        /** Bumped by every stop and every page takeover; guarded by lock. */
        int token;

        Watched(String configId) {
            this.configId = configId;
        }

        String callId(long channelId) {
            return configId + "/" + channelId;
        }
    }

    /** One native socket of an account. */
    private final class Conn implements Listener {
        final Watched w;
        Socket socket;
        boolean open;

        Conn(Watched w) {
            this.w = w;
        }

        @Override
        public void opened() {
            d.post(() -> onOpened(this), 0);
        }

        @Override
        public void message(String text) {
            d.post(() -> onMessage(this, text), 0);
        }

        @Override
        public void closed(int code, String reason) {
            d.post(() -> onClosed(this, code, reason), 0);
        }
    }

    private static volatile CallWatch instance;

    private final Deps d;
    private final CallInvitations ledger;
    private final byte[] labelKey = new byte[32];
    private final Object lock = new Object();
    /** configId → the page that opened it last; guarded by lock. */
    private final Map<String, Object> owners = new HashMap<>();
    /** Whether a page was ever destroyed in this process; guarded by lock. */
    private boolean handedOver;
    /** Guarded by lock for its key set; the values' state-thread fields are the state thread's. */
    private final Map<String, Watched> watched = new LinkedHashMap<>();
    private CallWatchConfig config = CallWatchConfig.EMPTY;
    private Object network;
    private int lastNative;

    CallWatch(Deps d, CallInvitations ledger) {
        this.d = d;
        this.ledger = ledger;
        new SecureRandom().nextBytes(labelKey);
    }

    /** The process's watch, made over c's application context on first use. */
    public static CallWatch get(Context c) {
        CallWatch w = instance;
        if (w != null) return w;
        synchronized (CallWatch.class) {
            if (instance == null) instance = new CallWatch(new CallWatchAndroid(c.getApplicationContext()),
                CallInvitations.get());
            return instance;
        }
    }

    // ─── Hooks ───────────────────────────────────────────────────────────

    /** The page's config of now (CallPlugin.watch): accounts gone stop, a new session starts over. */
    public void configure(CallWatchConfig cfg) {
        final CallWatchConfig next = cfg == null ? CallWatchConfig.EMPTY : cfg;
        d.post(() -> applyConfig(next), 0);
    }

    /**
     * The page opens account id's socket: from now the account is page's,
     * and its native socket, if any, is closed before this returns.
     */
    public void pageOpens(String id, Object page) {
        if (id == null) return;
        Conn closing;
        synchronized (lock) {
            owners.put(id, page);
            Watched w = watched.get(id);
            closing = w == null ? null : w.conn;
            if (w != null) {
                w.conn = null;
                w.token++;
            }
        }
        if (closing != null && closing.socket != null) closing.socket.close();
        d.post(() -> pageTook(id, closing), 0);
    }

    /**
     * The page's plugin is destroyed: the accounts it opened last, and those
     * no page opened, are native code's from now; their invitations still
     * ringing for a page too.
     */
    public void pageGone(Object page) {
        List<String> freed = new ArrayList<>();
        synchronized (lock) {
            handedOver = true;
            for (Map.Entry<String, Object> e : new ArrayList<>(owners.entrySet())) {
                if (e.getValue() == page) owners.remove(e.getKey());
            }
            for (String id : watched.keySet()) {
                if (!owners.containsKey(id)) freed.add(id);
            }
        }
        ledger.handToNative(freed);
        d.post(this::takeOver, 0);
    }

    /**
     * The held call callId ended with cause (the backends' end hook): its
     * invitation is ended in the ledger, and one native code owned is
     * cancelled for the user's own member when declined, missed or busy.
     * Any thread; never blocks. Without a watch, the ledger alone: no
     * account was handed over to read a member from.
     */
    public static void callEnded(String callId, String cause, NativeSession live) {
        CallWatch w = instance;
        if (w != null) w.ended(callId, cause, live);
        else CallInvitations.get().ended(callId, cause);
    }

    /** See {@link #callEnded}; live is the session the call held, null for none. */
    void ended(String callId, String cause, NativeSession live) {
        CallInvitations.Entry e = ledger.ended(callId, cause);
        if (e == null || e.owner != CallInvitations.Owner.NATIVE) return;
        final boolean cancel = cancels(e, cause);
        final String configId = CallSession.configOf(callId);
        final long channelId = CallSession.channelOf(callId);
        d.post(() -> {
            Watched w;
            synchronized (lock) {
                w = watched.get(configId);
            }
            if (w == null) return;
            Long sid = w.ringing.get(channelId);
            if (sid != null && ledger.endedKey(CallInvitations.Key.of(callId, sid))) {
                w.ringing.remove(channelId);
                w.elsewhere.remove(channelId);
            }
            if (cancel) cancelOwn(w, channelId, cause, live);
        }, 0);
    }

    /** Whether an end with cause leaves e's invitation standing on the server: declined, rung out, busy. */
    private static boolean cancels(CallInvitations.Entry e, String cause) {
        return e.state != CallInvitations.State.ENDED
            && ("rejected".equals(cause) || "missed".equals(cause) || "busy".equals(cause));
    }

    /**
     * Hands l, on the state thread, what the watch does now for the bus
     * view: {handedOver, accounts: [{configId, state, socket, floor,
     * ringing}]}. state is "page" (a page owns the account's bus),
     * "native" (watched natively), "stopped" (a dead session or a refused
     * version, until the page hands a new session) or "waiting" (no page
     * and no native socket yet: before the first page is gone, or http
     * not allowed); socket "open", "opening" or "none"; floor the highest
     * bus id read; ringing the invitations native code rings there. The
     * account id is the page's own configId, which names the server, the
     * login and the database: never logged, the bus view's copied report
     * masks it. No session, caller name or payload is in the status.
     */
    public void status(StatusListener l) {
        d.post(() -> l.status(statusNow()), 0);
    }

    private JSONObject statusNow() {
        JSONObject out = new JSONObject();
        try {
            org.json.JSONArray accounts = new org.json.JSONArray();
            boolean handed;
            synchronized (lock) {
                handed = handedOver;
                for (Watched w : watched.values()) {
                    String state = owners.containsKey(w.configId) ? "page"
                        : w.running ? "native"
                        : w.stopped || (w.cfg != null && w.cfg.sessionId.equals(w.deadSid)) ? "stopped"
                        : "waiting";
                    String socket = w.conn == null ? "none" : w.conn.open ? "open" : "opening";
                    accounts.put(new JSONObject().put("configId", w.configId).put("state", state)
                        .put("socket", socket).put("floor", w.rtc == null ? -1 : w.rtc.floor())
                        .put("ringing", w.ringing.size()));
                }
            }
            out.put("handedOver", handed).put("accounts", accounts);
        } catch (JSONException e) {
            // A fixed shape: org.json refuses none of it
        }
        return out;
    }

    // ─── State thread ────────────────────────────────────────────────────

    private void applyConfig(CallWatchConfig cfg) {
        config = cfg;
        Set<String> listed = new HashSet<>();
        for (CallWatchConfig.Account a : cfg.accounts) listed.add(a.configId);
        List<Watched> gone = new ArrayList<>();
        synchronized (lock) {
            for (Watched w : watched.values()) if (!listed.contains(w.configId)) gone.add(w);
            for (Watched w : gone) watched.remove(w.configId);
        }
        for (Watched w : gone) stop(w);
        for (CallWatchConfig.Account a : cfg.accounts) {
            Watched w;
            synchronized (lock) {
                w = watched.get(a.configId);
                if (w == null) {
                    w = new Watched(a.configId);
                    watched.put(a.configId, w);
                }
            }
            boolean renewed = w.cfg != null && !sameSession(w.cfg, a);
            if (w.cfg == null || w.cfg.selfPartnerId != a.selfPartnerId) w.rtc = new CallBusParser.Account(a.selfPartnerId);
            w.cfg = a;
            if (renewed) {
                w.stopped = false;
                if (w.running) {
                    stop(w);
                    w.rtc = new CallBusParser.Account(a.selfPartnerId);
                }
            }
        }
        boolean taking;
        synchronized (lock) {
            taking = handedOver;
        }
        if (taking) startFree();
        logState(false);
    }

    private static boolean sameSession(CallWatchConfig.Account a, CallWatchConfig.Account b) {
        return a.sessionId.equals(b.sessionId) && a.odooUrl.equals(b.odooUrl) && a.database.equals(b.database)
            && a.allowHttp == b.allowHttp && eq(a.wsVersion, b.wsVersion);
    }

    private static boolean eq(String a, String b) {
        return a == null ? b == null : a.equals(b);
    }

    private void takeOver() {
        startFree();
        logState(true);
    }

    /** Starts every watched account no page owns and that may run. */
    private void startFree() {
        List<Watched> free = new ArrayList<>();
        synchronized (lock) {
            for (Watched w : watched.values()) if (!owners.containsKey(w.configId)) free.add(w);
        }
        for (Watched w : free) {
            if (w.running || w.stopped || w.cfg == null || w.cfg.sessionId.equals(w.deadSid)) continue;
            if (!CallWatchRpc.allowed(w.cfg.odooUrl, w.cfg.allowHttp)) continue;
            w.running = true;
            w.failures = 0;
            w.coldOwed = true;
            // From the first connect on: one that fails for want of a network retries when one comes up
            if (network == null) network = d.watchNetwork(() -> d.post(this::networkBack, 0));
            connect(w);
        }
    }

    private void pageTook(String id, Conn closed) {
        Watched w;
        synchronized (lock) {
            w = watched.get(id);
        }
        if (w == null) return;
        if (closed != null && closed.open) logSocket(w, "close", 1000);
        w.running = false;
        w.retry++;
        w.elsewhere.clear();
        w.ringing.clear();
        afterSockets();
        logState(false);
    }

    /** Closes w's socket and stops its run; nothing of it runs after. */
    private void stop(Watched w) {
        Conn c;
        synchronized (lock) {
            c = w.conn;
            w.conn = null;
            w.token++;
        }
        if (c != null && c.socket != null) {
            c.socket.close();
            if (c.open) logSocket(w, "close", 1000);
        }
        w.running = false;
        w.retry++;
        w.elsewhere.clear();
        w.ringing.clear();
        afterSockets();
    }

    private int tokenOf(Watched w) {
        synchronized (lock) {
            return w.token;
        }
    }

    /** Whether a run of token is still w's and no page owns w. */
    private boolean current(Watched w, int token) {
        synchronized (lock) {
            return w.token == token && !owners.containsKey(w.configId) && watched.get(w.configId) == w;
        }
    }

    /** Asks get_session_info, and /mail/data when owed, then opens the socket. */
    private void connect(Watched w) {
        final int token = tokenOf(w);
        if (w.inFlight == token) return;
        w.inFlight = token;
        final CallWatchConfig.Account a = w.cfg;
        final boolean cold = w.coldOwed || d.now() - w.rtc.floorSeenAt() >= RETENTION_MS;
        d.io(() -> {
            try {
                d.server().alive(a);
                String data = cold ? d.server().mailData(a) : null;
                CallBusParser.ColdState cs = data == null ? null : CallBusParser.parseColdState(data, a.selfPartnerId);
                if (cold && cs == null) throw new IOException("PROTOCOL");
                d.post(() -> reached(w, token, cs), 0);
            } catch (CallWatchRpc.Expired e) {
                d.post(() -> expired(w, token), 0);
            } catch (IOException | RuntimeException e) {
                d.post(() -> retryLater(w, token), 0);
            }
        });
    }

    private void reached(Watched w, int token, CallBusParser.ColdState cs) {
        if (w.inFlight == token) w.inFlight = -1;
        if (!w.running || !current(w, token)) return;
        if (cs != null) {
            w.coldOwed = false;
            List<CallBusParser.Signal> signals = CallBusParser.applyCold(w.rtc, cs, d.now());
            w.subscribed.clear();
            for (CallBusParser.ColdChannel c : cs.channels.values()) {
                w.info.put(c.id, new Info(c.type, c.name, c.muteUntilDt));
                w.subscribed.add(c.id);
            }
            adoptRings(w);
            // The server is the authority at a takeover: a ring it no longer holds is over
            for (Map.Entry<Long, Long> e : new ArrayList<>(w.ringing.entrySet())) {
                CallBusParser.ChannelRtc ch = w.rtc.channel(e.getKey());
                if (ch == null || ch.inviting != e.getValue()) end(w, e.getKey(), "cancelled");
            }
            handle(w, signals);
        }
        open(w, token);
    }

    private void open(Watched w, int token) {
        CallWatchConfig.Account a = w.cfg;
        Map<String, String> headers = new LinkedHashMap<>();
        String url;
        try {
            url = wsUrl(a.odooUrl, a.wsVersion);
            headers.put("Origin", origin(a.odooUrl));
        } catch (IllegalArgumentException e) {
            w.running = false;
            return;
        }
        headers.put("Cookie", "session_id=" + a.sessionId);
        Conn c = new Conn(w);
        synchronized (lock) {
            if (w.token != token || owners.containsKey(w.configId) || watched.get(w.configId) != w) return;
            try {
                c.socket = d.sockets().open(url, headers, c);
            } catch (IllegalArgumentException e) {
                w.running = false;
                return;
            }
            w.conn = c;
        }
    }

    private boolean live(Conn c) {
        synchronized (lock) {
            return c.w.conn == c;
        }
    }

    private void onOpened(Conn c) {
        if (!live(c)) return;
        Watched w = c.w;
        c.open = true;
        w.openedAt = d.now();
        subscribe(w, c);
        logSocket(w, "open", 0);
    }

    private void subscribe(Watched w, Conn c) {
        try {
            JSONObject data = new JSONObject().put("channels", new org.json.JSONArray()).put("last", w.rtc.floor());
            c.socket.send(new JSONObject().put("event_name", "subscribe").put("data", data).toString());
        } catch (JSONException e) {
            // A fixed shape: org.json refuses none of it
        }
    }

    private void onMessage(Conn c, String text) {
        if (!live(c)) return;
        Watched w = c.w;
        List<CallBusParser.Signal> signals = CallBusParser.apply(w.rtc, text, d.now());
        boolean again = text != null && text.contains("discuss.channel/joined");
        for (CallBusParser.Signal s : signals) {
            if (s.kind == CallBusParser.Signal.Kind.INVITE && w.subscribed.add(s.channelId)) again = true;
        }
        handle(w, signals);
        if (again && live(c)) subscribe(w, c);
    }

    private void onClosed(Conn c, int code, String reason) {
        Watched w = c.w;
        synchronized (lock) {
            if (w.conn != c) return;
            w.conn = null;
        }
        logSocket(w, "close", code);
        if (code == 4001) {
            drop(w);
        } else if (code == 1000 && "OUTDATED_VERSION".equals(reason)) {
            w.stopped = true;
            w.running = false;
            afterSockets();
            logState(false);
        } else if (code == 4002) {
            w.failures = 0;
            connect(w);
        } else {
            int n = c.open && d.now() - w.openedAt >= STABLE_MS ? 0 : w.failures;
            schedule(w, n);
        }
    }

    private void retryLater(Watched w, int token) {
        if (w.inFlight == token) w.inFlight = -1;
        if (!w.running || !current(w, token)) return;
        schedule(w, w.failures);
    }

    private void schedule(Watched w, int n) {
        w.failures = n + 1;
        final int retry = ++w.retry;
        d.post(() -> {
            if (w.running && w.retry == retry) connect(w);
        }, backoffMs(n, d.random()));
    }

    private void networkBack() {
        List<Watched> all;
        synchronized (lock) {
            all = new ArrayList<>(watched.values());
        }
        for (Watched w : all) {
            boolean waiting;
            synchronized (lock) {
                waiting = w.running && w.conn == null && !owners.containsKey(w.configId);
            }
            if (!waiting || w.inFlight == tokenOf(w)) continue;
            w.retry++;
            connect(w);
        }
    }

    private void expired(Watched w, int token) {
        if (w.inFlight == token) w.inFlight = -1;
        if (!current(w, token)) return;
        drop(w);
    }

    /** The account's session is dead: dropped from memory, the account stops until a new one. */
    private void drop(Watched w) {
        w.deadSid = w.cfg == null ? null : w.cfg.sessionId;
        stop(w);
        logState(false);
    }

    /** Gives the network callback back once no native socket may open. */
    private void afterSockets() {
        boolean any = false;
        synchronized (lock) {
            for (Watched w : watched.values()) any |= w.running;
        }
        if (!any && network != null) {
            d.unwatchNetwork(network);
            network = null;
        }
    }

    // ─── Ringing ─────────────────────────────────────────────────────────

    private void handle(Watched w, List<CallBusParser.Signal> signals) {
        for (CallBusParser.Signal s : signals) {
            switch (s.kind) {
                case INVITE:
                    invite(w, s);
                    break;
                case CLEARED:
                    cleared(w, s.channelId);
                    break;
                case SESSION_GONE:
                    Long rung = w.ringing.get(s.channelId);
                    if (rung != null && rung == s.sessionId) end(w, s.channelId, "cancelled");
                    break;
                case OWN_SESSION_ADDED:
                    if (w.elsewhere.remove(s.channelId) != null) end(w, s.channelId, "answered_elsewhere");
                    break;
                default:
                    break;
            }
        }
    }

    /**
     * Takes into w.ringing the rings of w's account that native code owns
     * and that are their call's invitation, after handing it those a page
     * reported when no page is loaded any more: a report the gone page sent
     * just before its destroy rings after the handover, and its caller's
     * hang up must still stop it.
     */
    private void adoptRings(Watched w) {
        if (!d.ringer().pageLoaded()) ledger.handToNative(java.util.Collections.singleton(w.configId));
        for (CallInvitations.Key k : ledger.ringingNative(w.configId)) {
            if (k.equals(ledger.keyOf(k.callId()))) w.ringing.put(k.channelId, k.sessionId);
        }
    }

    private void invite(Watched w, CallBusParser.Signal s) {
        if (!w.running) return;
        String callId = w.callId(s.channelId);
        CallInvitations.Key key = CallInvitations.Key.of(callId, s.sessionId);
        if (key == null || w.unreadable.contains(key)) return;
        // Decided again after a read: the invitation must still be the channel's (no clear, no newer one since)
        CallBusParser.ChannelRtc rtc = w.rtc.channel(s.channelId);
        if (rtc == null || rtc.inviting != s.sessionId) return;
        if (ledger.known(key)) {
            // A page's report that reached the line after the handover rang it: native code follows it
            if (callId.equals(d.ringer().current()) && !w.ringing.containsKey(s.channelId)) adoptRings(w);
            return;
        }
        // The conversation first, as the page: a public or unreadable one is never acted on, busy or not
        Info ci = infoOf(w, s.channelId);
        if (ci == null) {
            readInfo(w, s);
            return;
        }
        if (!"chat".equals(ci.type) && !"group".equals(ci.type)) return;
        String held = d.ringer().current();
        // A new invitation in the conversation native code rings: the old one is over
        if (callId.equals(held) && w.ringing.containsKey(s.channelId)) {
            end(w, s.channelId, "cancelled");
            held = d.ringer().current();
        }
        if (held != null) {
            if (ledger.refused(key, "busy")) cancelOwn(w, s.channelId, "busy", null);
            return;
        }
        String name = "chat".equals(ci.type) && !s.callerName.isEmpty() ? s.callerName : ci.name;
        CallWatchConfig.Account a = w.cfg;
        long now = d.now();
        boolean silent = CallSilence.silenced(ci.muteUntilDt, a.globalMuteUntil, now, a.quietOn, a.quietFrom,
            a.quietTo, d.minuteOfDay(now), a.alwaysRing);
        boolean ok = d.ringer().ring(callId, name, config.labels, silent, a.odooUrl, a.database, a.sessionId);
        if (!ok) {
            if (ledger.refused(key, "busy")) cancelOwn(w, s.channelId, "busy", null);
            return;
        }
        ledger.ringing(key, CallInvitations.Owner.NATIVE, s.busId);
        w.ringing.put(s.channelId, s.sessionId);
    }

    /** The conversation as the page listed it, else as a read of the server gave it; null when unknown. */
    private Info infoOf(Watched w, long channelId) {
        CallWatchConfig.Channel c = w.cfg.channel(channelId);
        if (c != null) return new Info(c.type, c.name, c.muteUntilDt);
        return w.info.get(channelId);
    }

    /** Reads the conversation of s with /discuss/channel/info, then decides s again; a failed read rings not. */
    private void readInfo(Watched w, CallBusParser.Signal s) {
        final int token = tokenOf(w);
        final CallWatchConfig.Account a = w.cfg;
        final CallInvitations.Key key = CallInvitations.Key.of(w.callId(s.channelId), s.sessionId);
        d.io(() -> {
            CallBusParser.ColdChannel found = null;
            try {
                String text = d.server().channelInfo(a, s.channelId);
                CallBusParser.ColdState cs = text == null ? null : CallBusParser.parseColdState(text, a.selfPartnerId);
                found = cs == null ? null : cs.channels.get(s.channelId);
            } catch (CallWatchRpc.Expired | IOException | RuntimeException e) {
                found = null;
            }
            final CallBusParser.ColdChannel c = found;
            d.post(() -> {
                if (!current(w, token)) return;
                if (c == null) {
                    w.unreadable.add(key);
                    return;
                }
                w.info.put(c.id, new Info(c.type, c.name, c.muteUntilDt));
                // The server already names another inviting session: this one is over
                if (c.rtc.inviting >= 0 && c.rtc.inviting != s.sessionId) return;
                invite(w, s);
            }, 0);
        });
    }

    private void cleared(Watched w, long channelId) {
        if (!w.ringing.containsKey(channelId)) return;
        final int token = ++w.seq;
        w.elsewhere.put(channelId, token);
        d.post(() -> {
            Integer t = w.elsewhere.get(channelId);
            if (t != null && t == token) {
                w.elsewhere.remove(channelId);
                end(w, channelId, "cancelled");
            }
        }, ELSEWHERE_MS);
    }

    /**
     * Ends the invitation native code rings in channelId with cause, when it
     * still rings for native code, is still its call's invitation and holds
     * the line; otherwise forgets it. An older invitation of the call ends
     * nothing: the line may carry a newer one, or the call it became.
     */
    private void end(Watched w, long channelId, String cause) {
        Long sid = w.ringing.remove(channelId);
        w.elsewhere.remove(channelId);
        if (sid == null) return;
        String callId = w.callId(channelId);
        CallInvitations.Key key = CallInvitations.Key.of(callId, sid);
        if (key == null || !key.equals(ledger.keyOf(callId))) return;
        CallInvitations.Entry e = ledger.entry(key);
        if (e == null || e.state != CallInvitations.State.RINGING || e.owner != CallInvitations.Owner.NATIVE) return;
        if (!callId.equals(d.ringer().current())) return;
        d.ringer().end(callId, cause);
        ledger.ended(callId, cause);
    }

    /**
     * Cancels the user's own invitation in channelId on live, else on the
     * account's session as the page handed it. The member is read from the
     * server when neither the page's list nor the bus state names it.
     */
    private void cancelOwn(Watched w, long channelId, String cause, NativeSession live) {
        final CallWatchConfig.Account a = w.cfg;
        if (a == null) return;
        final NativeSession session = live != null ? live
            : NativeSession.forCall(a.configId, a.odooUrl, a.database, a.sessionId);
        long member = -1;
        CallWatchConfig.Channel listed = a.channel(channelId);
        if (listed != null) member = listed.memberId;
        CallBusParser.ChannelRtc rtc = w.rtc == null ? null : w.rtc.channel(channelId);
        if (member <= 0 && rtc != null) member = rtc.selfMemberId;
        if (member > 0) {
            sendCancel(w, a, channelId, member, session, cause);
            return;
        }
        d.io(() -> {
            long found = -1;
            try {
                String text = d.server().channelInfo(a, channelId);
                CallBusParser.ColdState cs = text == null ? null : CallBusParser.parseColdState(text, a.selfPartnerId);
                CallBusParser.ColdChannel c = cs == null ? null : cs.channels.get(channelId);
                if (c != null) found = c.rtc.selfMemberId;
            } catch (CallWatchRpc.Expired | IOException | RuntimeException e) {
                found = -1;
            }
            final long m = found;
            d.post(() -> sendCancel(w, a, channelId, m, session, cause), 0);
        });
    }

    /** Sends the cancel of member when known (positive), and logs whether it was. */
    private void sendCancel(Watched w, CallWatchConfig.Account a, long channelId, long member, NativeSession session,
            String cause) {
        boolean known = member > 0;
        if (known) d.cancelInvitation(a.configId, channelId, member, session, a.allowHttp);
        d.log("[call] {\"kind\":\"watch_cancel\",\"acct\":\"" + label(w.configId) + "\",\"cause\":\"" + cause
            + "\",\"member\":" + known + "}");
    }

    // ─── Logs and helpers ────────────────────────────────────────────────

    /** Logs the native state when the number of natively watched accounts changed, or when always. */
    private void logState(boolean always) {
        int n = 0;
        boolean paged;
        synchronized (lock) {
            for (Watched w : watched.values()) if (w.running) n++;
            paged = !owners.isEmpty();
        }
        if (!always && n == lastNative) return;
        if (always && config.accounts.isEmpty() && lastNative == 0) return;
        lastNative = n;
        String state = n > 0 ? "native" : paged ? "page" : "off";
        d.log("[call] {\"kind\":\"watch\",\"state\":\"" + state + "\",\"accounts\":" + n + ",\"t\":" + d.now() + "}");
    }

    private void logSocket(Watched w, String event, int code) {
        d.log("[call] {\"kind\":\"watch_socket\",\"acct\":\"" + label(w.configId) + "\",\"event\":\"" + event
            + "\",\"code\":" + code + "}");
    }

    /** Eight hex chars of HMAC-SHA256(configId) under a key drawn for this process: stable in it, nowhere else. */
    String label(String configId) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(labelKey, "HmacSHA256"));
            byte[] h = mac.doFinal(configId.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 4; i++) sb.append(String.format(Locale.ROOT, "%02x", h[i] & 0xff));
            return sb.toString();
        } catch (java.security.GeneralSecurityException e) {
            return "????????";
        }
    }

    /** The wait before reconnect attempt n+1: min(1000·2^n, 120000) ms plus up to 30 s drawn by rand. */
    static long backoffMs(int failures, double rand) {
        long base = failures >= 7 ? 120_000 : Math.min(1000L << Math.max(failures, 0), 120_000);
        return base + (long) (Math.max(0, Math.min(rand, 1)) * 30_000);
    }

    /** The bus websocket URL of a server base: ws(s)://<base>/websocket?version=<v>. */
    static String wsUrl(String base, String version) {
        String b = trimmed(base);
        String ws;
        String lower = b.toLowerCase(Locale.ROOT);
        if (lower.startsWith("https://")) ws = "wss://" + b.substring(8);
        else if (lower.startsWith("http://")) ws = "ws://" + b.substring(7);
        else throw new IllegalArgumentException("scheme");
        String v = version == null || version.isEmpty() ? BUS_VERSION_FALLBACK : version;
        try {
            return ws + "/websocket?version=" + java.net.URLEncoder.encode(v, "UTF-8");
        } catch (java.io.UnsupportedEncodingException e) {
            throw new IllegalArgumentException("encoding");
        }
    }

    /** The origin of a server base: its scheme, host and port, no path. */
    static String origin(String base) {
        java.net.URI u;
        try {
            u = new java.net.URI(trimmed(base));
        } catch (java.net.URISyntaxException e) {
            throw new IllegalArgumentException("url");
        }
        if (u.getScheme() == null || u.getHost() == null) throw new IllegalArgumentException("url");
        return u.getScheme().toLowerCase(Locale.ROOT) + "://" + u.getHost() + (u.getPort() >= 0 ? ":" + u.getPort() : "");
    }

    private static String trimmed(String base) {
        String b = base == null ? "" : base.trim();
        while (b.endsWith("/")) b = b.substring(0, b.length() - 1);
        return b;
    }

    /** For the tests: the accounts natively watched now. */
    int nativeCount() {
        int n = 0;
        synchronized (lock) {
            for (Watched w : watched.values()) if (w.running) n++;
        }
        return n;
    }
}
