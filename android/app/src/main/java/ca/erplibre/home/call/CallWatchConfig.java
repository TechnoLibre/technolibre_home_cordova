package ca.erplibre.home.call;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * What the page hands native code so that an invitation of a voice
 * account rings while no page listens (ErplibreCall.watch, CallWatchConfig
 * of callPlugin.ts): per account its session, websocket version, silent
 * rules, last bus id and conversations; the notification texts in the
 * page's language. Kept in memory only ({@link #hold}): never written,
 * never put in an Intent; toString() never shows a session, a server, a
 * database or a name. Immutable once read.
 */
public final class CallWatchConfig {

    /** One conversation: its type (`chat`, `group`, `channel`), name, mute end and own member. */
    public static final class Channel {
        public final long id;
        public final String type;
        public final String name;
        /** The conversation's mute end, null when not muted. */
        public final String muteUntilDt;
        /** The own `discuss.channel.member` id, -1 when the page knows none. */
        public final long memberId;

        Channel(long id, String type, String name, String muteUntilDt, long memberId) {
            this.id = id;
            this.type = type;
            this.name = name;
            this.muteUntilDt = muteUntilDt;
            this.memberId = memberId;
        }

        @Override
        public String toString() {
            return "Channel{" + id + "," + type + "}";
        }
    }

    /** One voice account. */
    public static final class Account {
        public final String configId;
        public final String odooUrl;
        public final String database;
        public final String sessionId;
        /** The websocket worker version, null when the page knows none. */
        public final String wsVersion;
        /** The own `res.partner` id, -1 when unknown. */
        public final long selfPartnerId;
        /** The account-wide mute end, null when not muted. */
        public final String globalMuteUntil;
        public final boolean quietOn;
        /** Quiet hours in minutes from local midnight. */
        public final int quietFrom;
        public final int quietTo;
        public final boolean alwaysRing;
        /** The last bus id the page's bus saw, 0 for none. */
        public final long lastBusId;
        /** Epoch ms the page's bus last received a delivery, 0 for none. */
        public final long busSeenAt;
        /** The « Autoriser http » option. */
        public final boolean allowHttp;
        /** The conversations by id, in the page's order. */
        public final Map<Long, Channel> channels;

        private Account(JSONObject o, String configId, String odooUrl, String database, String sessionId) {
            this.configId = configId;
            this.odooUrl = odooUrl;
            this.database = database;
            this.sessionId = sessionId;
            wsVersion = text(o, "wsVersion");
            selfPartnerId = whole(o.opt("selfPartnerId"), -1);
            globalMuteUntil = text(o, "globalMuteUntil");
            JSONObject quiet = o.optJSONObject("quiet");
            quietOn = quiet != null && quiet.optBoolean("on", false);
            quietFrom = quiet == null ? 0 : (int) whole(quiet.opt("from"), 0);
            quietTo = quiet == null ? 0 : (int) whole(quiet.opt("to"), 0);
            alwaysRing = o.optBoolean("alwaysRing", false);
            lastBusId = whole(o.opt("lastBusId"), 0);
            busSeenAt = whole(o.opt("busSeenAt"), 0);
            allowHttp = o.optBoolean("allowHttp", false);
            Map<Long, Channel> list = new LinkedHashMap<>();
            JSONArray rows = o.optJSONArray("channels");
            for (int i = 0; rows != null && i < rows.length(); i++) {
                JSONObject c = rows.optJSONObject(i);
                long id = c == null ? -1 : whole(c.opt("id"), -1);
                if (id < 0) continue;
                String name = text(c, "name");
                list.put(id, new Channel(id, c.optString("type", ""), name == null ? "" : name,
                    text(c, "muteUntilDt"), whole(c.opt("memberId"), -1)));
            }
            channels = Collections.unmodifiableMap(list);
        }

        /** The conversation of id, null when the page did not list it. */
        public Channel channel(long id) {
            return channels.get(id);
        }

        @Override
        public String toString() {
            return "Account{" + channels.size() + " channels}";
        }
    }

    /** No account: nothing is watched. */
    public static final CallWatchConfig EMPTY = new CallWatchConfig(new ArrayList<Account>(), CallLabels.from(null));

    private static volatile CallWatchConfig current = EMPTY;

    public final List<Account> accounts;
    public final CallLabels labels;

    private CallWatchConfig(List<Account> accounts, CallLabels labels) {
        this.accounts = Collections.unmodifiableList(accounts);
        this.labels = labels;
    }

    /**
     * The config of o {accounts, labels}; an account without its configId,
     * server, database or session is left out, and so is a conversation
     * without an integer id. Null or no accounts gives an empty config.
     */
    public static CallWatchConfig from(JSONObject o) {
        List<Account> accounts = new ArrayList<>();
        JSONArray rows = o == null ? null : o.optJSONArray("accounts");
        for (int i = 0; rows != null && i < rows.length(); i++) {
            JSONObject a = rows.optJSONObject(i);
            if (a == null) continue;
            String configId = text(a, "configId");
            String url = text(a, "odooUrl");
            String db = text(a, "database");
            String sid = text(a, "sessionId");
            if (configId == null || url == null || db == null || sid == null) continue;
            accounts.add(new Account(a, configId, url, db, sid));
        }
        return new CallWatchConfig(accounts, CallLabels.from(o == null ? null : o.optJSONObject("labels")));
    }

    /** The account of configId, null when it is not watched. */
    public Account account(String configId) {
        for (Account a : accounts) {
            if (a.configId.equals(configId)) return a;
        }
        return null;
    }

    /** The config the page handed last in this process, EMPTY before any. */
    public static CallWatchConfig current() {
        return current;
    }

    /** Keeps c as the process's config; null holds EMPTY. */
    public static void hold(CallWatchConfig c) {
        current = c == null ? EMPTY : c;
    }

    @Override
    public String toString() {
        return "CallWatchConfig{" + accounts.size() + " accounts}";
    }

    /** A non-empty string of o's key, else null. */
    private static String text(JSONObject o, String key) {
        Object v = o.opt(key);
        return v instanceof String && !((String) v).isEmpty() ? (String) v : null;
    }

    /** v as a whole number, else fallback: a JS number reaches the bridge as an Integer, a Long or a Double. */
    private static long whole(Object v, long fallback) {
        if (!(v instanceof Number)) return fallback;
        double d = ((Number) v).doubleValue();
        if (Double.isNaN(d) || Double.isInfinite(d) || d != Math.rint(d)) return fallback;
        return ((Number) v).longValue();
    }
}
