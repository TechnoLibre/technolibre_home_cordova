package ca.erplibre.home.call;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Reads the call state of an Odoo 18 account for native code: the frames
 * of its bus websocket ({@link #apply}) and its cold state from
 * /mail/data ({@link #parseColdState}, {@link #applyCold}). The rows are
 * read as callProtocol.ts parseRtcStore reads them: each
 * `discuss.channel` row (a list or one record) with `rtcSessions`,
 * `invitedMembers` or `rtcInvitingSession`, a session's name resolved
 * through `discuss.channel.rtc.session` → `discuss.channel.member` →
 * `res.partner` or `mail.guest`.
 *
 * A frame is applied whole before any signal: the signals come from the
 * net state of each channel it touched, so a replay holding an invitation
 * and its clear never rings. An invitation rings (INVITE) only when its
 * session is in the channel's sessions or in the session rows of the same
 * frame, which always carry the inviting one; such a session joins the
 * channel's sessions, so that its later DELETE is seen. Pure: org.json
 * only, no Android, no clock (the caller passes now).
 */
public final class CallBusParser {

    private CallBusParser() {}

    /** The call state of one channel: its sessions, its inviting session and the own member. */
    public static final class ChannelRtc {
        public final Set<Long> sessions = new LinkedHashSet<>();
        /** The inviting session, -1 for none. */
        public long inviting = -1;
        /** The own `discuss.channel.member` id, -1 while unknown. */
        public long selfMemberId = -1;
    }

    /**
     * What native code knows of one account's calls: the replay floor (the
     * highest bus id seen, 0 for none), when a frame last reached it, and
     * the call state per channel. Used from one thread.
     */
    public static final class Account {
        public final long selfPartnerId;
        long floor;
        long floorSeenAt;
        final Map<Long, ChannelRtc> channels = new HashMap<>();

        /** selfPartnerId: the account's own `res.partner` id, -1 when unknown. */
        public Account(long selfPartnerId) {
            this.selfPartnerId = selfPartnerId;
        }

        public long floor() {
            return floor;
        }

        /** Epoch milliseconds of the last frame read, 0 for none. */
        public long floorSeenAt() {
            return floorSeenAt;
        }

        /** Raises the floor to busId (never lowers it), seen at seenAt. */
        public void raiseFloor(long busId, long seenAt) {
            if (busId > floor) floor = busId;
            if (seenAt > floorSeenAt) floorSeenAt = seenAt;
        }

        /** The call state of channelId, null when no frame named it. */
        public ChannelRtc channel(long channelId) {
            return channels.get(channelId);
        }
    }

    /** What a frame or a cold state changes for the calls of one channel. */
    public static final class Signal {
        public enum Kind {
            /** An invitation of sessionId rings in the channel; busId is its notification's. */
            INVITE,
            /** The channel's invitation is cleared. */
            CLEARED,
            /** sessionId left the channel's call. */
            SESSION_GONE,
            /** A session of the account's own partner joined the channel's call (answered elsewhere). */
            OWN_SESSION_ADDED,
        }

        public final Kind kind;
        public final long channelId;
        /** The session of INVITE and SESSION_GONE, -1 otherwise. */
        public final long sessionId;
        /** The caller's name for INVITE, "" when the frame gave none. */
        public final String callerName;
        /** The caller's `res.partner` id for INVITE, -1 for a guest or unknown. */
        public final long callerPartnerId;
        /** The bus id of the notification that carried the invitation, -1 otherwise. */
        public final long busId;

        Signal(Kind kind, long channelId, long sessionId, String callerName, long callerPartnerId, long busId) {
            this.kind = kind;
            this.channelId = channelId;
            this.sessionId = sessionId;
            this.callerName = callerName == null ? "" : callerName;
            this.callerPartnerId = callerPartnerId;
            this.busId = busId;
        }

        /** The kind, channel and session only: the caller's name is never logged. */
        @Override
        public String toString() {
            return kind + "{" + channelId + "/" + sessionId + "}";
        }
    }

    /** One conversation of a cold state. */
    public static final class ColdChannel {
        public final long id;
        /** `chat`, `group` or `channel`; "" when absent. */
        public final String type;
        public final String name;
        /** The conversation's mute end, null when not muted. */
        public final String muteUntilDt;
        public final ChannelRtc rtc = new ChannelRtc();

        ColdChannel(long id, String type, String name, String muteUntilDt) {
            this.id = id;
            this.type = type;
            this.name = name;
            this.muteUntilDt = muteUntilDt;
        }
    }

    /** An account's call state as /mail/data gives it. */
    public static final class ColdState {
        /** `Store.inbox.counter_bus_id`: the bus id the state is as of, -1 when absent. */
        public final long counterBusId;
        public final Map<Long, ColdChannel> channels;
        final Rows rows;

        ColdState(long counterBusId, Map<Long, ColdChannel> channels, Rows rows) {
            this.counterBusId = counterBusId;
            this.channels = Collections.unmodifiableMap(channels);
            this.rows = rows;
        }
    }

    /**
     * Applies one bus frame (`[{id, message: {type, payload}}, ...]`) to the
     * account: notifications at or below the floor are skipped, the floor
     * rises to the highest id, and the signals of the net change follow,
     * per channel in the order the frame first named them: CLEARED,
     * SESSION_GONE, OWN_SESSION_ADDED, then INVITE. A frame that is not a
     * list of records with integer ids is dropped whole, as chatBus does.
     */
    public static List<Signal> apply(Account a, String frameText, long nowMs) {
        List<Signal> out = new ArrayList<>();
        JSONArray frame;
        try {
            frame = new JSONArray(frameText);
        } catch (JSONException | NullPointerException e) {
            return out;
        }
        if (frame.length() == 0) return out;
        List<JSONObject> notifications = new ArrayList<>();
        for (int i = 0; i < frame.length(); i++) {
            JSONObject n = frame.optJSONObject(i);
            if (n == null || integer(n.opt("id")) == null) return out;
            notifications.add(n);
        }
        a.floorSeenAt = nowMs;
        Rows rows = new Rows();
        Map<Long, Delta> deltas = new LinkedHashMap<>();
        long top = a.floor;
        for (JSONObject n : notifications) {
            long id = integer(n.opt("id"));
            if (id <= a.floor) continue;
            top = Math.max(top, id);
            JSONObject message = n.optJSONObject("message");
            if (message == null || !"mail.record/insert".equals(message.optString("type"))) continue;
            JSONObject payload = message.optJSONObject("payload");
            if (payload == null) continue;
            rows.add(payload);
            for (JSONObject row : rowsOf(payload.opt("discuss.channel"))) {
                Long channelId = idOf(row);
                if (channelId == null) continue;
                boolean hasSessions = row.has("rtcSessions");
                boolean hasInvited = row.has("invitedMembers");
                boolean hasInviting = row.has("rtcInvitingSession");
                if (!hasSessions && !hasInvited && !hasInviting) continue;
                Delta d = deltas.get(channelId);
                if (d == null) {
                    d = new Delta();
                    deltas.put(channelId, d);
                }
                if (hasSessions) d.sessions.apply(row.opt("rtcSessions"));
                if (hasInvited) d.invited.apply(row.opt("invitedMembers"));
                if (hasInviting) {
                    Long inviting = idOf(row.opt("rtcInvitingSession"));
                    d.inviting = inviting == null ? -1 : inviting;
                    d.invitingTouched = true;
                    d.invitingBusId = id;
                }
            }
        }
        a.floor = top;
        for (Map.Entry<Long, Delta> e : deltas.entrySet()) {
            long channelId = e.getKey();
            Delta d = e.getValue();
            ChannelRtc ch = a.channels.get(channelId);
            if (ch == null) {
                ch = new ChannelRtc();
                a.channels.put(channelId, ch);
            }
            Set<Long> before = new LinkedHashSet<>(ch.sessions);
            long invitingBefore = ch.inviting;
            d.sessions.applyTo(ch.sessions);
            for (long memberId : d.invited.add) {
                if (rows.memberPartner(memberId) == a.selfPartnerId && a.selfPartnerId > 0) ch.selfMemberId = memberId;
            }
            if (d.invitingTouched) ch.inviting = d.inviting;
            emit(out, a, channelId, before, invitingBefore, ch, d.sessions.remove, d.invitingTouched,
                rows, d.invitingBusId);
        }
        return out;
    }

    /**
     * The cold state of a /mail/data result {init_messaging, channels_as_member}:
     * per conversation its type, name, mute, sessions, inviting session and
     * own member (the member row whose persona is selfPartnerId), and the
     * bus id it is as of. Null when the text is no JSON object.
     */
    public static ColdState parseColdState(String mailDataJson, long selfPartnerId) {
        JSONObject data;
        try {
            data = new JSONObject(mailDataJson);
        } catch (JSONException | NullPointerException e) {
            return null;
        }
        Rows rows = new Rows();
        rows.add(data);
        JSONObject store = data.optJSONObject("Store");
        JSONObject inbox = store == null ? null : store.optJSONObject("inbox");
        Long counter = inbox == null ? null : integer(inbox.opt("counter_bus_id"));
        Map<Long, ColdChannel> channels = new LinkedHashMap<>();
        for (JSONObject row : rowsOf(data.opt("discuss.channel"))) {
            Long id = idOf(row);
            if (id == null) continue;
            ColdChannel c = channels.get(id);
            if (c == null) {
                Object mute = row.opt("mute_until_dt");
                c = new ColdChannel(id, row.optString("channel_type", ""), row.optString("name", ""),
                    mute instanceof String && !((String) mute).isEmpty() ? (String) mute : null);
                channels.put(id, c);
            }
            if (row.has("rtcSessions")) {
                Relation r = new Relation();
                r.apply(row.opt("rtcSessions"));
                r.applyTo(c.rtc.sessions);
            }
            if (row.has("rtcInvitingSession")) {
                Long inviting = idOf(row.opt("rtcInvitingSession"));
                c.rtc.inviting = inviting == null ? -1 : inviting;
            }
        }
        if (selfPartnerId > 0) {
            for (JSONObject member : rowsOf(data.opt("discuss.channel.member"))) {
                Long memberId = idOf(member);
                JSONObject thread = member.optJSONObject("thread");
                Long channelId = thread == null ? null : idOf(thread);
                ColdChannel c = channelId == null ? null : channels.get(channelId);
                if (memberId != null && c != null && rows.memberPartner(memberId) == selfPartnerId) {
                    c.rtc.selfMemberId = memberId;
                }
            }
        }
        return new ColdState(counter == null ? -1 : counter, channels, rows);
    }

    /**
     * Replaces the account's call state by a cold state: the floor is set
     * (not raised) to its bus id when it has one, and the signals of the
     * change follow, as for a frame, channel by channel in the cold
     * state's order, then those it no longer names. Every live invitation of the cold
     * state gives INVITE, so that one the server still holds rings after a
     * gap; a channel absent from it is left with no call.
     */
    public static List<Signal> applyCold(Account a, ColdState cold, long nowMs) {
        List<Signal> out = new ArrayList<>();
        if (cold.counterBusId >= 0) {
            a.floor = cold.counterBusId;
            a.floorSeenAt = nowMs;
        }
        Set<Long> ids = new LinkedHashSet<>(cold.channels.keySet());
        ids.addAll(a.channels.keySet());
        Map<Long, ChannelRtc> before = new HashMap<>(a.channels);
        a.channels.clear();
        for (long channelId : ids) {
            ColdChannel c = cold.channels.get(channelId);
            ChannelRtc next = new ChannelRtc();
            if (c != null) {
                next.sessions.addAll(c.rtc.sessions);
                next.inviting = c.rtc.inviting;
                next.selfMemberId = c.rtc.selfMemberId;
            }
            ChannelRtc was = before.get(channelId);
            if (c == null && was != null) next.selfMemberId = was.selfMemberId;
            a.channels.put(channelId, next);
            emit(out, a, channelId, was == null ? new LinkedHashSet<>() : was.sessions,
                was == null ? -1 : was.inviting, next, Collections.emptySet(), true, cold.rows,
                cold.counterBusId);
        }
        return out;
    }

    /** The signals of one channel going from (before, invitingBefore) to ch. */
    private static void emit(List<Signal> out, Account a, long channelId, Set<Long> before, long invitingBefore,
            ChannelRtc ch, Set<Long> deleted, boolean invitingTouched, Rows rows, long busId) {
        if (invitingBefore >= 0 && ch.inviting < 0) {
            out.add(new Signal(Signal.Kind.CLEARED, channelId, -1, null, -1, -1));
        }
        Set<Long> gone = new LinkedHashSet<>();
        for (long id : before) if (!ch.sessions.contains(id)) gone.add(id);
        for (long id : deleted) if (!ch.sessions.contains(id)) gone.add(id);
        for (long id : gone) out.add(new Signal(Signal.Kind.SESSION_GONE, channelId, id, null, -1, -1));
        if (a.selfPartnerId > 0) {
            for (long id : ch.sessions) {
                if (!before.contains(id) && rows.sessionPartner(id) == a.selfPartnerId) {
                    out.add(new Signal(Signal.Kind.OWN_SESSION_ADDED, channelId, -1, null, -1, -1));
                    break;
                }
            }
        }
        if (invitingTouched && ch.inviting >= 0
                && (ch.sessions.contains(ch.inviting) || rows.sessions.containsKey(ch.inviting))) {
            ch.sessions.add(ch.inviting);
            out.add(new Signal(Signal.Kind.INVITE, channelId, ch.inviting, rows.sessionName(ch.inviting),
                rows.sessionPartner(ch.inviting), busId));
        }
    }

    /** What one frame says of one channel. */
    private static final class Delta {
        final Relation sessions = new Relation();
        final Relation invited = new Relation();
        boolean invitingTouched;
        long inviting = -1;
        long invitingBusId = -1;
    }

    /** Ids added and removed by one relation key, applied in order (callProtocol.ts RelationDelta). */
    private static final class Relation {
        final Set<Long> add = new LinkedHashSet<>();
        final Set<Long> remove = new LinkedHashSet<>();
        boolean replace;

        /**
         * A `Store.many` value: a command list (`[["ADD", ids], ["DELETE",
         * ids], ...]`, `.noinv` variants alike, ids as numbers or records,
         * or one id alone), or a plain list, which replaces the whole set.
         */
        void apply(Object value) {
            if (!(value instanceof JSONArray)) return;
            JSONArray list = (JSONArray) value;
            boolean commands = list.length() > 0;
            for (int i = 0; i < list.length() && commands; i++) {
                JSONArray c = list.optJSONArray(i);
                commands = c != null && c.opt(0) instanceof String;
            }
            if (!commands) {
                replace = true;
                add.clear();
                remove.clear();
                for (int i = 0; i < list.length(); i++) {
                    Long id = idOf(list.opt(i));
                    if (id != null) add.add(id);
                }
                return;
            }
            for (int i = 0; i < list.length(); i++) {
                JSONArray c = list.optJSONArray(i);
                String op = c.optString(0).split("\\.", 2)[0];
                if (!"ADD".equals(op) && !"DELETE".equals(op)) continue;
                Object refs = c.opt(1);
                List<Object> ids = new ArrayList<>();
                if (refs instanceof JSONArray) {
                    for (int j = 0; j < ((JSONArray) refs).length(); j++) ids.add(((JSONArray) refs).opt(j));
                } else {
                    ids.add(refs);
                }
                for (Object ref : ids) {
                    Long id = idOf(ref);
                    if (id == null) continue;
                    if ("ADD".equals(op)) {
                        remove.remove(id);
                        add.add(id);
                    } else {
                        add.remove(id);
                        remove.add(id);
                    }
                }
            }
        }

        void applyTo(Set<Long> set) {
            if (replace) set.clear();
            set.removeAll(remove);
            set.addAll(add);
        }
    }

    /** The session, member, partner and guest rows of one frame or result, later ones over earlier ones. */
    private static final class Rows {
        final Map<Long, JSONObject> sessions = new HashMap<>();
        final Map<Long, JSONObject> members = new HashMap<>();
        final Map<Long, JSONObject> partners = new HashMap<>();
        final Map<Long, JSONObject> guests = new HashMap<>();

        void add(JSONObject payload) {
            byId(payload.opt("discuss.channel.rtc.session"), sessions);
            byId(payload.opt("discuss.channel.member"), members);
            byId(payload.opt("res.partner"), partners);
            byId(payload.opt("mail.guest"), guests);
        }

        /** The persona of a session's member: its row, or the member record the session row holds. */
        private JSONObject personaOfSession(long sessionId) {
            JSONObject row = sessions.get(sessionId);
            if (row == null) return null;
            Object ref = row.opt("channelMember");
            Long memberId = idOf(ref);
            JSONObject member = memberId == null ? null : members.get(memberId);
            if (member == null && ref instanceof JSONObject) member = (JSONObject) ref;
            return member == null ? null : member.optJSONObject("persona");
        }

        /** The partner id of a persona, -1 for a guest or none. */
        private static long partnerOf(JSONObject persona) {
            if (persona == null || !"partner".equals(persona.optString("type"))) return -1;
            Long id = idOf(persona);
            return id == null ? -1 : id;
        }

        long sessionPartner(long sessionId) {
            return partnerOf(personaOfSession(sessionId));
        }

        long memberPartner(long memberId) {
            JSONObject member = members.get(memberId);
            return member == null ? -1 : partnerOf(member.optJSONObject("persona"));
        }

        String sessionName(long sessionId) {
            JSONObject persona = personaOfSession(sessionId);
            if (persona == null) return "";
            Long id = idOf(persona);
            String type = persona.optString("type");
            JSONObject person = id == null ? null
                : "partner".equals(type) ? partners.get(id)
                : "guest".equals(type) ? guests.get(id) : null;
            Object name = person != null && person.has("name") ? person.opt("name") : persona.opt("name");
            return name instanceof String ? (String) name : "";
        }
    }

    /** The rows of one Store model: a list, or a single record. */
    private static List<JSONObject> rowsOf(Object value) {
        List<JSONObject> out = new ArrayList<>();
        if (value instanceof JSONArray) {
            JSONArray list = (JSONArray) value;
            for (int i = 0; i < list.length(); i++) {
                JSONObject row = list.optJSONObject(i);
                if (row != null) out.add(row);
            }
        } else if (value instanceof JSONObject) {
            out.add((JSONObject) value);
        }
        return out;
    }

    private static void byId(Object value, Map<Long, JSONObject> into) {
        for (JSONObject row : rowsOf(value)) {
            Long id = idOf(row);
            if (id != null) into.put(id, row);
        }
    }

    /** The id of a Store reference: an integer, or a record holding one; null otherwise. */
    private static Long idOf(Object ref) {
        if (ref instanceof JSONObject) return integer(((JSONObject) ref).opt("id"));
        return integer(ref);
    }

    /** A whole JSON number as a long, null for anything else (JS Number.isInteger). */
    private static Long integer(Object v) {
        if (!(v instanceof Number)) return null;
        double d = ((Number) v).doubleValue();
        if (Double.isNaN(d) || Double.isInfinite(d) || d != Math.rint(d)) return null;
        return ((Number) v).longValue();
    }
}
