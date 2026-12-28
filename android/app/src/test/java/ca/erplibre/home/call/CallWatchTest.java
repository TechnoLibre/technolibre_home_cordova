package ca.erplibre.home.call;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import ca.erplibre.home.chatpush.CallWatchRpc;
import ca.erplibre.home.chatpush.NativeSession;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class CallWatchTest {

    private static final String FIXTURES = "../../src/__tests__/fixtures/call/";
    private static final String A = "https://odoo.example.com|alice|db1";
    private static final String B = "https://odoo.example.com|bruno|db1";
    private static final long SELF = 9;
    private static final long T0 = 1_773_144_000_000L;

    private static String read(String name) {
        try {
            return new String(Files.readAllBytes(Paths.get(FIXTURES + name + ".json")), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new AssertionError(e);
        }
    }

    /** A frame of the captured bus records in order, ids from first. */
    private static String frame(long first, String... fixtures) {
        try {
            JSONArray f = new JSONArray();
            for (int i = 0; i < fixtures.length; i++) {
                JSONObject rec = new JSONObject(read(fixtures[i]));
                f.put(new JSONObject().put("id", first + i).put("message",
                    new JSONObject().put("type", rec.getString("type")).put("payload", rec.get("payload"))));
            }
            return f.toString();
        } catch (JSONException e) {
            throw new AssertionError(e);
        }
    }

    /** A frame of id n adding a session of the own partner (another device of the user) to conversation 3. */
    private static String ownSession(long n) {
        return "[{\"id\":" + n + ",\"message\":{\"type\":\"mail.record/insert\",\"payload\":{"
            + "\"discuss.channel\":[{\"id\":3,\"rtcSessions\":[[\"ADD\",[50]]]}],"
            + "\"discuss.channel.member\":[{\"id\":21,\"persona\":{\"id\":" + SELF + ",\"type\":\"partner\"},"
            + "\"thread\":{\"id\":3,\"model\":\"discuss.channel\"}}],"
            + "\"discuss.channel.rtc.session\":[{\"channelMember\":21,\"id\":50}]}}}]";
    }

    /** A /mail/data answer with no conversation, as of bus id counter. */
    private static String emptyMailData(long counter) {
        return "{\"Store\":{\"inbox\":{\"counter_bus_id\":" + counter + "}}}";
    }

    // ─── Fakes ───────────────────────────────────────────────────────────

    static final class FakeSocket implements CallWatch.Socket {
        final String url;
        final Map<String, String> headers;
        final CallWatch.Listener l;
        final List<String> sent = new ArrayList<>();
        boolean closed;

        FakeSocket(String url, Map<String, String> headers, CallWatch.Listener l) {
            this.url = url;
            this.headers = headers;
            this.l = l;
        }

        @Override public void send(String text) { sent.add(text); }
        @Override public void close() { closed = true; }

        long lastSubscribe() {
            try {
                JSONObject o = new JSONObject(sent.get(sent.size() - 1));
                assertEquals("subscribe", o.getString("event_name"));
                assertEquals(0, o.getJSONObject("data").getJSONArray("channels").length());
                return o.getJSONObject("data").getLong("last");
            } catch (JSONException e) {
                throw new AssertionError(e);
            }
        }
    }

    static final class FakeRinger implements CallWatch.Ringer {
        final List<String> log = new ArrayList<>();
        String current;
        boolean refuse;
        boolean pageLoaded;

        @Override public String current() { return current; }
        @Override public boolean pageLoaded() { return pageLoaded; }
        @Override public boolean ring(String callId, String name, CallLabels labels, boolean silent, String odooUrl,
                String db, String sid) {
            log.add("ring " + callId + " " + name + (silent ? " silent" : ""));
            if (refuse || current != null) return false;
            current = callId;
            return true;
        }
        @Override public void end(String callId, String cause) {
            log.add("end " + callId + " " + cause);
            if (callId.equals(current)) current = null;
        }
    }

    /** The clock, the state thread and the io thread of the tests: run() drains what is due. */
    static final class FakeDeps implements CallWatch.Deps {
        long now = T0;
        double rand;
        int minute = 600;
        final List<Object[]> tasks = new ArrayList<>();
        final List<String> logs = new ArrayList<>();
        final List<FakeSocket> sockets = new ArrayList<>();
        final FakeRinger ringer = new FakeRinger();
        final List<String> calls = new ArrayList<>();
        final Map<String, String> mailData = new HashMap<>();
        final Map<Long, String> channelInfo = new HashMap<>();
        boolean expired;
        boolean unreachable;
        Runnable network;
        int networkWatches;
        /** Held io reads, run by releaseIo(); null runs them at once. */
        List<Runnable> heldIo;
        /** Each cancel_call_invitation asked: account, channel, member, which session, allowHttp. */
        final List<String> cancels = new ArrayList<>();
        NativeSession live;

        @Override public void cancelInvitation(String configId, long channelId, long memberId, NativeSession s,
                boolean allowHttp) {
            String which = s == null ? "none" : s == live ? "live" : "config";
            cancels.add(configId + " " + channelId + " " + memberId + " " + which + (allowHttp ? " http" : ""));
        }

        @Override public long now() { return now; }
        @Override public int minuteOfDay(long nowMs) { return minute; }
        @Override public double random() { return rand; }
        @Override public void post(Runnable r, long ms) { tasks.add(new Object[] {now + ms, tasks.size(), r}); }
        @Override public void io(Runnable r) {
            if (heldIo != null) heldIo.add(r);
            else r.run();
        }

        @Override public CallWatch.Server server() {
            return new CallWatch.Server() {
                @Override public long alive(CallWatchConfig.Account a) throws CallWatchRpc.Expired, IOException {
                    calls.add("alive " + a.configId);
                    check();
                    return SELF;
                }
                @Override public String mailData(CallWatchConfig.Account a) throws CallWatchRpc.Expired, IOException {
                    calls.add("mailData " + a.configId);
                    check();
                    String d = mailData.get(a.configId);
                    return d == null ? emptyMailData(120) : d;
                }
                @Override public String channelInfo(CallWatchConfig.Account a, long channelId) throws IOException {
                    calls.add("channelInfo " + channelId);
                    String info = channelInfo.get(channelId);
                    if (info == null) throw new IOException("UNREACHABLE");
                    return info;
                }
            };
        }

        private void check() throws CallWatchRpc.Expired, IOException {
            if (expired) throw newExpired();
            if (unreachable) throw new IOException("UNREACHABLE");
        }

        @Override public CallWatch.Sockets sockets() {
            return (url, headers, l) -> {
                FakeSocket s = new FakeSocket(url, headers, l);
                sockets.add(s);
                return s;
            };
        }

        @Override public CallWatch.Ringer ringer() { return ringer; }
        @Override public Object watchNetwork(Runnable onAvailable) {
            network = onAvailable;
            networkWatches++;
            return "handle";
        }
        @Override public void unwatchNetwork(Object handle) { network = null; }
        @Override public void log(String line) { logs.add(line); }

        /** Runs every task due now, the ones they post included. */
        void run() {
            for (;;) {
                Object[] next = null;
                for (Object[] t : tasks) {
                    if ((long) t[0] > now) continue;
                    if (next == null || (long) t[0] < (long) next[0]
                        || ((long) t[0] == (long) next[0] && (int) t[1] < (int) next[1])) next = t;
                }
                if (next == null) return;
                tasks.remove(next);
                ((Runnable) next[2]).run();
            }
        }

        void advance(long ms) {
            now += ms;
            run();
        }

        void releaseIo() {
            List<Runnable> held = heldIo;
            heldIo = null;
            for (Runnable r : held) r.run();
            run();
        }

        FakeSocket last() {
            return sockets.get(sockets.size() - 1);
        }
    }

    private static CallWatchRpc.Expired newExpired() {
        try {
            java.lang.reflect.Constructor<CallWatchRpc.Expired> c = CallWatchRpc.Expired.class.getDeclaredConstructor();
            c.setAccessible(true);
            return c.newInstance();
        } catch (ReflectiveOperationException e) {
            throw new AssertionError(e);
        }
    }

    private static JSONObject account(String configId) throws JSONException {
        return new JSONObject().put("configId", configId).put("odooUrl", "https://odoo.example.com:8443/")
            .put("database", "db1").put("sessionId", "sid-" + configId.hashCode()).put("wsVersion", "18.0-7")
            .put("selfPartnerId", SELF).put("quiet", new JSONObject().put("on", false))
            .put("channels", new JSONArray()
                .put(new JSONObject().put("id", 3).put("type", "chat").put("name", "Conversation 3").put("memberId", 21))
                .put(new JSONObject().put("id", 12).put("type", "channel").put("name", "")));
    }

    private static CallWatchConfig config(String... ids) {
        try {
            JSONArray accounts = new JSONArray();
            for (String id : ids) accounts.put(account(id));
            return CallWatchConfig.from(new JSONObject().put("accounts", accounts)
                .put("labels", new JSONObject().put("incoming", "Appel entrant")));
        } catch (JSONException e) {
            throw new AssertionError(e);
        }
    }

    private FakeDeps d;
    private CallInvitations ledger;
    private CallWatch watch;
    private final Object page = new Object();

    @Before
    public void setUp() {
        d = new FakeDeps();
        ledger = new CallInvitations();
        watch = new CallWatch(d, ledger);
    }

    /** The page opened A and is gone: native code owns A, its socket open and subscribed. */
    private FakeSocket handOver() {
        watch.configure(config(A));
        watch.pageOpens(A, page);
        d.run();
        watch.pageGone(page);
        d.run();
        FakeSocket s = d.last();
        s.l.opened();
        d.run();
        return s;
    }

    private void deliver(FakeSocket s, String text) {
        s.l.message(text);
        d.run();
    }

    // ─── Ownership ───────────────────────────────────────────────────────

    @Test
    public void pageGoneOpensOneSocketPerWatchedAccountWithLastAtTheColdReadsBusId() {
        d.mailData.put(B, emptyMailData(300));
        watch.configure(config(A, B));
        watch.pageOpens(A, page);
        watch.pageOpens(B, page);
        d.run();
        assertTrue(d.sockets.isEmpty());
        watch.pageGone(page);
        d.run();
        assertEquals(2, d.sockets.size());
        assertEquals("[alive " + A + ", mailData " + A + ", alive " + B + ", mailData " + B + "]", d.calls.toString());
        for (FakeSocket s : d.sockets) s.l.opened();
        d.run();
        assertEquals(120, d.sockets.get(0).lastSubscribe());
        assertEquals(300, d.sockets.get(1).lastSubscribe());
        assertEquals(2, watch.nativeCount());
        assertTrue(d.logs.toString(), d.logs.get(0).startsWith("[call] {\"kind\":\"watch\",\"state\":\"native\",\"accounts\":2,"));
        assertEquals(1, countLogs("\"kind\":\"watch\""));
        assertEquals(2, countLogs("\"event\":\"open\""));
    }

    @Test
    public void noAccountIsTakenBeforeAPageIsGone() {
        watch.configure(config(A));
        d.run();
        assertTrue(d.sockets.isEmpty());
        assertTrue(d.calls.isEmpty());
        // From the first destroy on, a config the page hands later starts what no page owns
        watch.pageGone(new Object());
        d.run();
        watch.configure(config(A, B));
        d.run();
        assertEquals(2, d.sockets.size());
    }

    @Test
    public void pageOpensClosesTheNativeSocketBeforeReturning() {
        FakeSocket s = handOver();
        watch.pageOpens(A, new Object());
        assertTrue(s.closed);
        d.run();
        assertEquals(0, watch.nativeCount());
        // Its late events change nothing
        s.l.message(frame(130, "record_insert_inviting"));
        s.l.closed(1006, "");
        d.advance(200_000);
        assertEquals(1, d.sockets.size());
        assertTrue(d.ringer.log.isEmpty());
        assertTrue(d.logs.toString(), d.logs.get(d.logs.size() - 1).contains("\"state\":\"page\""));
    }

    @Test
    public void aPageOpeningDuringTheColdReadLeavesNoNativeSocket() {
        watch.configure(config(A));
        d.heldIo = new ArrayList<>();
        watch.pageGone(page);
        d.run();
        watch.pageOpens(A, new Object());
        d.releaseIo();
        assertTrue(d.sockets.isEmpty());
    }

    @Test
    public void anOlderPageGoneAfterANewerOneOpenedTheAccountLeavesItToTheNewer() {
        Object older = new Object();
        Object newer = new Object();
        watch.configure(config(A, B));
        watch.pageOpens(A, older);
        watch.pageOpens(B, older);
        watch.pageOpens(A, newer);
        watch.pageGone(older);
        d.run();
        assertEquals(1, d.sockets.size());
        assertEquals("[alive " + B + ", mailData " + B + "]", d.calls.toString());
    }

    @Test
    public void anAccountTheConfigNoLongerListsStops() {
        FakeSocket s = handOver();
        watch.configure(config());
        d.run();
        assertTrue(s.closed);
        assertEquals(0, watch.nativeCount());
        assertNull(d.network);
        assertTrue(d.logs.get(d.logs.size() - 1).contains("\"state\":\"off\""));
    }

    @Test
    public void aNewSessionStartsTheAccountOver() throws Exception {
        FakeSocket s = handOver();
        JSONObject a = account(A).put("sessionId", "sid-renewed");
        watch.configure(CallWatchConfig.from(new JSONObject().put("accounts", new JSONArray().put(a))));
        d.run();
        assertTrue(s.closed);
        assertEquals(2, d.sockets.size());
        assertEquals("session_id=sid-renewed", d.last().headers.get("Cookie"));
    }

    // ─── Ringing ─────────────────────────────────────────────────────────

    @Test
    public void noFloorColdReadsThenAnInvitationTheDatabaseHoldsRings() throws Exception {
        d.mailData.put(A, read("mail_data_ringing"));
        FakeSocket s = handOver();
        assertEquals(120, s.lastSubscribe());
        // Conversation 5 is not in the page's list: the cold state names it
        // A chat rings under the caller's name
        assertEquals("[ring " + A + "/5 Bench peer]", d.ringer.log.toString());
        assertEquals(CallInvitations.Owner.NATIVE, ledger.entry(CallInvitations.Key.of(A + "/5", 6)).owner);
        // Read as of the cold state's bus id (a page's later load compares with it)
        assertEquals(120, ledger.entry(CallInvitations.Key.of(A + "/5", 6)).busId);
    }

    @Test
    public void theSameInvitationTwiceRingsOnce() {
        FakeSocket s = handOver();
        deliver(s, frame(130, "record_insert_inviting"));
        assertEquals("[ring " + A + "/3 Bench peer]", d.ringer.log.toString());
        assertEquals(130, ledger.entry(CallInvitations.Key.of(A + "/3", 4)).busId);
        // A replay after a reconnect, and a newer frame touching the same invitation
        s.l.closed(4002, "");
        d.run();
        d.last().l.opened();
        d.run();
        deliver(d.last(), frame(131, "record_insert_inviting"));
        assertEquals(1, d.ringer.log.size());
    }

    @Test
    public void aMutedConversationRingsSilent() throws Exception {
        JSONObject a = account(A);
        a.getJSONArray("channels").getJSONObject(0).put("muteUntilDt", "2099-01-01 00:00:00");
        watch.configure(CallWatchConfig.from(new JSONObject().put("accounts", new JSONArray().put(a))));
        watch.pageGone(page);
        d.run();
        d.last().l.opened();
        d.run();
        deliver(d.last(), frame(130, "record_insert_inviting"));
        assertEquals("[ring " + A + "/3 Bench peer silent]", d.ringer.log.toString());
    }

    @Test
    public void anInviteAfterTheAnswerIsIgnoredAndSoIsItsClear() {
        FakeSocket s = handOver();
        deliver(s, frame(130, "record_insert_inviting"));
        ledger.answered(A + "/3");
        // Our own join clears the invitation and adds our session
        deliver(s, frame(131, "record_insert_inviting_cleared"));
        deliver(s, ownSession(132));
        d.advance(CallWatch.ELSEWHERE_MS);
        deliver(s, frame(133, "record_insert_inviting"));
        assertEquals("[ring " + A + "/3 Bench peer]", d.ringer.log.toString());
        assertEquals(A + "/3", d.ringer.current);
    }

    @Test
    public void clearedThenOwnSessionWithinTwoSecondsIsAnsweredElsewhere() {
        FakeSocket s = handOver();
        deliver(s, frame(130, "record_insert_inviting"));
        deliver(s, frame(131, "record_insert_inviting_cleared"));
        d.advance(CallWatch.ELSEWHERE_MS - 1);
        deliver(s, ownSession(132));
        assertEquals("end " + A + "/3 answered_elsewhere", d.ringer.log.get(1));
        assertTrue(ledger.endedKey(CallInvitations.Key.of(A + "/3", 4)));
        d.advance(10);
        assertEquals(2, d.ringer.log.size());
    }

    @Test
    public void clearedWithoutOwnSessionIsCancelledAfterTwoSeconds() {
        FakeSocket s = handOver();
        deliver(s, frame(130, "record_insert_inviting"));
        deliver(s, frame(131, "record_insert_inviting_cleared"));
        d.advance(CallWatch.ELSEWHERE_MS - 1);
        assertEquals(1, d.ringer.log.size());
        d.advance(1);
        assertEquals("end " + A + "/3 cancelled", d.ringer.log.get(1));
    }

    @Test
    public void theInvitingSessionDeletedIsCancelled() {
        FakeSocket s = handOver();
        deliver(s, frame(130, "record_insert_inviting"));
        deliver(s, frame(131, "record_insert_rtc_delete"));
        assertEquals("end " + A + "/3 cancelled", d.ringer.log.get(1));
    }

    @Test
    public void aPublicChannelNeverRings() {
        FakeSocket s = handOver();
        deliver(s, frame(130, "record_insert_inviting").replace("\"id\":3", "\"id\":12"));
        assertTrue(d.ringer.log.isEmpty());
    }

    @Test
    public void anUnknownConversationIsReadBeforeItRingsAndAFailedReadRingsNot() {
        FakeSocket s = handOver();
        String inviting = frame(130, "record_insert_inviting").replace("\"id\":3", "\"id\":40");
        deliver(s, inviting);
        assertTrue(d.calls.contains("channelInfo 40"));
        assertTrue(d.ringer.log.isEmpty());
        d.channelInfo.put(40L, "{\"discuss.channel\":[{\"id\":41,\"channel_type\":\"group\",\"name\":\"Équipe\"}]}");
        d.channelInfo.put(41L, "{\"discuss.channel\":[{\"id\":41,\"channel_type\":\"group\",\"name\":\"Équipe\"}]}");
        deliver(s, frame(131, "record_insert_inviting").replace("\"id\":3", "\"id\":41"));
        assertEquals("[ring " + A + "/41 Équipe]", d.ringer.log.toString());
        // A new invitation in a conversation the subscribe did not know subscribes again
        assertEquals(3, s.sent.size());
    }

    @Test
    public void aBusyLineRingsNotAndEndsTheInvitationAsBusy() {
        FakeSocket s = handOver();
        d.ringer.current = "other/1";
        deliver(s, frame(130, "record_insert_inviting"));
        assertTrue(d.ringer.log.isEmpty());
        CallInvitations.Entry e = ledger.entry(CallInvitations.Key.of(A + "/3", 4));
        assertEquals(CallInvitations.State.ENDED, e.state);
        assertEquals("busy", e.cause);
        // As the page does: the caller stops ringing for us, on our own member only
        assertEquals("[" + A + " 3 21 config]", d.cancels.toString());
    }

    /** A /discuss/channel/info answer: public channel id with the own member memberId. */
    private static String publicChannel(long id, long memberId) {
        return "{\"discuss.channel\":[{\"id\":" + id + ",\"channel_type\":\"channel\",\"name\":\"\"}],"
            + "\"discuss.channel.member\":[{\"id\":" + memberId + ",\"persona\":{\"id\":" + SELF
            + ",\"type\":\"partner\"},\"thread\":{\"id\":" + id + ",\"model\":\"discuss.channel\"}}]}";
    }

    @Test
    public void aPublicChannelInviteOnABusyLineCancelsNothing() {
        FakeSocket s = handOver();
        d.ringer.current = "other/1";
        d.channelInfo.put(12L, publicChannel(12, 30));
        d.channelInfo.put(40L, publicChannel(40, 31));
        // Listed as public by the page
        deliver(s, frame(130, "record_insert_inviting").replace("\"id\":3", "\"id\":12"));
        // Public as the server reads it
        deliver(s, frame(131, "record_insert_inviting").replace("\"id\":3", "\"id\":40"));
        assertTrue(d.calls.contains("channelInfo 40"));
        assertTrue(d.cancels.toString(), d.cancels.isEmpty());
        assertNull(ledger.entry(CallInvitations.Key.of(A + "/12", 4)));
        assertNull(ledger.entry(CallInvitations.Key.of(A + "/40", 4)));
        assertTrue(d.ringer.log.isEmpty());
    }

    @Test
    public void aRingThePlatformRefusesEndsTheInvitationAsBusyAndRingsNotAgain() {
        FakeSocket s = handOver();
        d.ringer.refuse = true;
        deliver(s, frame(130, "record_insert_inviting"));
        d.ringer.refuse = false;
        deliver(s, frame(131, "record_insert_inviting"));
        assertEquals(1, d.ringer.log.size());
        assertEquals("busy", ledger.entry(CallInvitations.Key.of(A + "/3", 4)).cause);
        assertEquals("[" + A + " 3 21 config]", d.cancels.toString());
    }

    // ─── Decline and missed ──────────────────────────────────────────────

    @Test
    public void aNativeDeclineCancelsTheOwnInvitationOnTheLiveSession() {
        FakeSocket s = handOver();
        deliver(s, frame(130, "record_insert_inviting"));
        d.live = NativeSession.forCall(A, "https://odoo.example.com", "db1", "sid-live");
        watch.ended(A + "/3", "rejected", d.live);
        d.ringer.current = null;
        d.run();
        assertEquals("[" + A + " 3 21 live]", d.cancels.toString());
        assertEquals("rejected", ledger.entry(CallInvitations.Key.of(A + "/3", 4)).cause);
        // Our cancel's clear on the bus ends nothing more
        deliver(s, frame(131, "record_insert_inviting_cleared"));
        d.advance(CallWatch.ELSEWHERE_MS);
        assertEquals(1, d.ringer.log.size());
        assertEquals(1, d.cancels.size());
    }

    @Test
    public void aNativeRingMissedCancelsWithTheMemberTheColdStateGave() {
        d.mailData.put(A, read("mail_data_ringing"));
        handOver();
        assertEquals("[ring " + A + "/5 Bench peer]", d.ringer.log.toString());
        watch.ended(A + "/5", "missed", null);
        d.run();
        assertEquals("[" + A + " 5 11 config]", d.cancels.toString());
        assertTrue(ledger.endedKey(CallInvitations.Key.of(A + "/5", 6)));
    }

    @Test
    public void aMemberNoOneListedIsReadFromTheServerAndAnUnknownOneSendsNothing() throws Exception {
        JSONObject a = account(A);
        a.getJSONArray("channels").getJSONObject(0).remove("memberId");
        watch.configure(CallWatchConfig.from(new JSONObject().put("accounts", new JSONArray().put(a))));
        watch.pageGone(page);
        d.run();
        d.last().l.opened();
        d.run();
        deliver(d.last(), frame(130, "record_insert_inviting"));
        watch.ended(A + "/3", "rejected", null);
        d.run();
        assertTrue(d.calls.contains("channelInfo 3"));
        // An empty member_ids would cancel every member's invitation
        assertTrue(d.cancels.isEmpty());
        assertTrue(ledger.endedKey(CallInvitations.Key.of(A + "/3", 4)));

        d.ringer.current = null;
        d.channelInfo.put(3L, "{\"discuss.channel\":[{\"id\":3,\"channel_type\":\"chat\"}],"
            + "\"discuss.channel.member\":[{\"id\":25,\"persona\":{\"id\":" + SELF + ",\"type\":\"partner\"},"
            + "\"thread\":{\"id\":3,\"model\":\"discuss.channel\"}}]}");
        deliver(d.last(), frame(131, "record_insert_inviting").replace("\"rtcInvitingSession\":4", "\"rtcInvitingSession\":5")
            .replaceAll("\"id\":4([,}])", "\"id\":5$1"));
        assertEquals(2, d.ringer.log.size());
        watch.ended(A + "/3", "missed", null);
        d.run();
        assertEquals("[" + A + " 3 25 config]", d.cancels.toString());
    }

    @Test
    public void aPageOwnedDeclineAndACancelledRingSendNothingNatively() {
        FakeSocket s = handOver();
        deliver(s, frame(130, "record_insert_inviting"));
        watch.ended(A + "/3", "cancelled", null);
        d.run();
        assertTrue(d.cancels.isEmpty());
        // The page reported its own invitation: its machine cancels it
        ledger.ringing(CallInvitations.Key.of(A + "/7", 8), CallInvitations.Owner.PAGE);
        watch.ended(A + "/7", "rejected", null);
        d.run();
        assertTrue(d.cancels.isEmpty());
        assertTrue(ledger.endedKey(CallInvitations.Key.of(A + "/7", 8)));
        // A call with no invitation (an outgoing one) only ends
        watch.ended(A + "/9", "missed", null);
        d.run();
        assertTrue(d.cancels.isEmpty());
    }

    @Test
    public void theGonePagesRingEndsWhenTheServerNoLongerHoldsIt() {
        watch.configure(config(A));
        watch.pageOpens(A, page);
        d.run();
        // The page rang conversation 3 then went away; the cold read holds no invitation
        d.ringer.current = A + "/3";
        ledger.ringing(CallInvitations.Key.of(A + "/3", 4), CallInvitations.Owner.PAGE);
        watch.pageGone(page);
        d.run();
        assertEquals("[end " + A + "/3 cancelled]", d.ringer.log.toString());
    }

    @Test
    public void theGonePagesRingTheServerStillHoldsGoesOnAndStopsAtTheHangUp() throws Exception {
        d.mailData.put(A, read("mail_data_ringing"));
        watch.configure(config(A));
        watch.pageOpens(A, page);
        d.run();
        d.ringer.current = A + "/5";
        ledger.ringing(CallInvitations.Key.of(A + "/5", 6), CallInvitations.Owner.PAGE);
        watch.pageGone(page);
        d.run();
        assertTrue(d.ringer.log.isEmpty());
        d.last().l.opened();
        d.run();
        String gone = "[{\"id\":130,\"message\":{\"type\":\"mail.record/insert\",\"payload\":"
            + "{\"discuss.channel\":[{\"id\":5,\"rtcSessions\":[[\"DELETE\",[6]]]}]}}}]";
        deliver(d.last(), gone);
        assertEquals("[end " + A + "/5 cancelled]", d.ringer.log.toString());
    }

    @Test
    public void aCallerWhoHangsUpWhileTheConversationIsReadRingsNot() {
        FakeSocket s = handOver();
        d.heldIo = new ArrayList<>();
        deliver(s, frame(130, "record_insert_inviting").replace("\"id\":3", "\"id\":41"));
        assertEquals(1, d.heldIo.size());
        // The clear reaches the partner channel while the read runs: nothing rings yet to stop
        deliver(s, frame(131, "record_insert_inviting_cleared").replace("\"id\":3", "\"id\":41"));
        d.channelInfo.put(41L, "{\"discuss.channel\":[{\"id\":41,\"channel_type\":\"group\",\"name\":\"Équipe\"}]}");
        d.releaseIo();
        assertTrue(d.calls.contains("channelInfo 41"));
        assertTrue(d.ringer.log.toString(), d.ringer.log.isEmpty());
        assertNull(ledger.entry(CallInvitations.Key.of(A + "/41", 4)));
    }

    @Test
    public void aConversationReadNamingAnotherInvitationRingsNot() {
        FakeSocket s = handOver();
        d.channelInfo.put(41L, "{\"discuss.channel\":[{\"id\":41,\"channel_type\":\"group\",\"name\":\"Équipe\","
            + "\"rtcInvitingSession\":99}]}");
        deliver(s, frame(130, "record_insert_inviting").replace("\"id\":3", "\"id\":41"));
        assertTrue(d.ringer.log.isEmpty());
    }

    @Test
    public void aRingThePageBeganAsItWentAwayIsNativeCodesAndStopsAtTheHangUp() throws Exception {
        d.mailData.put(A, read("mail_data_ringing"));
        watch.configure(config(A));
        watch.pageOpens(A, page);
        d.run();
        watch.pageGone(page);
        d.heldIo = new ArrayList<>();
        d.run();
        // A report the page sent before Back runs once the takeover started, its plugin still loaded then
        d.ringer.current = A + "/5";
        ledger.ringing(CallInvitations.Key.of(A + "/5", 6), CallInvitations.Owner.PAGE);
        d.releaseIo();
        assertTrue(d.ringer.log.isEmpty());
        assertEquals(CallInvitations.Owner.NATIVE, ledger.entry(CallInvitations.Key.of(A + "/5", 6)).owner);
        d.last().l.opened();
        d.run();
        deliver(d.last(), "[{\"id\":130,\"message\":{\"type\":\"mail.record/insert\",\"payload\":"
            + "{\"discuss.channel\":[{\"id\":5,\"rtcSessions\":[[\"DELETE\",[6]]]}]}}}]");
        assertEquals("[end " + A + "/5 cancelled]", d.ringer.log.toString());
    }

    @Test
    public void aRingThePageBeganAsItWentAwayEndsWhenTheColdReadNoLongerHoldsIt() {
        watch.configure(config(A));
        watch.pageOpens(A, page);
        d.run();
        watch.pageGone(page);
        d.heldIo = new ArrayList<>();
        d.run();
        // The same report reaching a plugin already destroyed: native code's from the start
        d.ringer.current = A + "/3";
        ledger.ringing(CallInvitations.Key.of(A + "/3", 4), CallInvitations.Owner.NATIVE);
        d.releaseIo();
        assertEquals("[end " + A + "/3 cancelled]", d.ringer.log.toString());
    }

    @Test
    public void aRingOfALoadedPageStaysThePages() throws Exception {
        d.mailData.put(A, read("mail_data_ringing"));
        watch.configure(config(A));
        watch.pageOpens(A, page);
        d.run();
        watch.pageGone(page);
        d.heldIo = new ArrayList<>();
        d.run();
        // A newer page is up and has not opened the account yet: its own report stays its own
        d.ringer.pageLoaded = true;
        d.ringer.current = A + "/5";
        ledger.ringing(CallInvitations.Key.of(A + "/5", 6), CallInvitations.Owner.PAGE);
        d.releaseIo();
        assertEquals(CallInvitations.Owner.PAGE, ledger.entry(CallInvitations.Key.of(A + "/5", 6)).owner);
        d.last().l.opened();
        d.run();
        deliver(d.last(), "[{\"id\":130,\"message\":{\"type\":\"mail.record/insert\",\"payload\":"
            + "{\"discuss.channel\":[{\"id\":5,\"rtcSessions\":[[\"DELETE\",[6]]]}]}}}]");
        assertTrue(d.ringer.log.isEmpty());
    }

    @Test
    public void aStaleInvitationOfTheCallEndsNothingOfTheNewerOne() {
        FakeSocket s = handOver();
        deliver(s, frame(130, "record_insert_inviting"));
        // The page re-reports a newer invitation of the same call (the caller dialled again)
        ledger.ringing(CallInvitations.Key.of(A + "/3", 5), CallInvitations.Owner.PAGE);
        deliver(s, frame(131, "record_insert_rtc_delete"));
        assertEquals("[ring " + A + "/3 Bench peer]", d.ringer.log.toString());
        assertEquals(A + "/3", d.ringer.current);
    }

    @Test
    public void aTakeoverEndsNoAnsweredCallOverAStaleInvitation() {
        FakeSocket s = handOver();
        deliver(s, frame(130, "record_insert_inviting"));
        ledger.ringing(CallInvitations.Key.of(A + "/3", 5), CallInvitations.Owner.PAGE);
        ledger.answered(A + "/3");
        // A page took the account, then Android destroyed it during the call
        Object again = new Object();
        watch.pageOpens(A, again);
        d.run();
        watch.pageGone(again);
        d.run();
        assertEquals("[ring " + A + "/3 Bench peer]", d.ringer.log.toString());
        assertEquals(A + "/3", d.ringer.current);
    }

    @Test
    public void aJoinedConversationSubscribesAgain() {
        FakeSocket s = handOver();
        String joined = "[{\"id\":130,\"message\":{\"type\":\"discuss.channel/joined\",\"payload\":{}}}]";
        deliver(s, joined);
        assertEquals(2, s.sent.size());
        assertEquals(130, s.lastSubscribe());
    }

    // ─── Reconnects ──────────────────────────────────────────────────────

    @Test
    public void closeFourThousandOneDropsTheSessionAndStops() {
        FakeSocket s = handOver();
        s.l.closed(4001, "");
        d.advance(200_000);
        assertEquals(1, d.sockets.size());
        assertEquals(0, watch.nativeCount());
        // The same session handed again stays dropped; a new one starts
        watch.configure(config(A));
        d.run();
        assertEquals(1, d.sockets.size());
    }

    @Test
    public void aDeadSessionAtGetSessionInfoStops() {
        d.expired = true;
        watch.configure(config(A));
        watch.pageGone(page);
        d.run();
        d.advance(200_000);
        assertTrue(d.sockets.isEmpty());
        assertEquals("[alive " + A + "]", d.calls.toString());
    }

    @Test
    public void outdatedVersionStops() {
        FakeSocket s = handOver();
        s.l.closed(1000, "OUTDATED_VERSION");
        d.advance(200_000);
        assertEquals(1, d.sockets.size());
        assertEquals(0, watch.nativeCount());
    }

    @Test
    public void fourThousandTwoReconnectsAtOnceWithoutAColdRead() {
        FakeSocket s = handOver();
        deliver(s, frame(130, "record_insert_inviting_cleared"));
        s.l.closed(4002, "");
        d.run();
        assertEquals(2, d.sockets.size());
        assertEquals("[alive " + A + ", mailData " + A + ", alive " + A + "]", d.calls.toString());
        d.last().l.opened();
        d.run();
        assertEquals(130, d.last().lastSubscribe());
    }

    @Test
    public void anOtherCloseWaitsTheBackoffAndTheNetworkComingUpReconnectsAtOnce() {
        FakeSocket s = handOver();
        s.l.closed(1006, "");
        d.run();
        assertEquals(1, d.sockets.size());
        d.advance(999);
        assertEquals(1, d.sockets.size());
        d.advance(1);
        assertEquals(2, d.sockets.size());
        d.last().l.closed(1006, "");
        d.run();
        d.advance(1999);
        assertEquals(2, d.sockets.size());
        d.network.run();
        d.run();
        assertEquals(3, d.sockets.size());
        // The backoff in flight does not open a fourth
        d.advance(5000);
        assertEquals(3, d.sockets.size());
        assertEquals(1, d.networkWatches);
    }

    @Test
    public void aFirstConnectWithoutNetworkReconnectsWhenTheNetworkComesUp() {
        d.unreachable = true;
        watch.configure(config(A));
        watch.pageGone(page);
        d.run();
        assertTrue(d.sockets.isEmpty());
        assertNotNull(d.network);
        d.unreachable = false;
        // Before the backoff's first second
        d.network.run();
        d.run();
        assertEquals(1, d.sockets.size());
        assertEquals(1, d.networkWatches);
    }

    @Test
    public void anUnreachableServerRetriesWithTheBackoff() {
        d.unreachable = true;
        watch.configure(config(A));
        watch.pageGone(page);
        d.run();
        d.unreachable = false;
        d.advance(1000);
        assertEquals(1, d.sockets.size());
        // The cold read is still owed after a failed one
        assertEquals("[alive " + A + ", alive " + A + ", mailData " + A + "]", d.calls.toString());
    }

    @Test
    public void backoffBounds() {
        assertEquals(1000, CallWatch.backoffMs(0, 0));
        assertEquals(2000, CallWatch.backoffMs(1, 0));
        assertEquals(64_000, CallWatch.backoffMs(6, 0));
        assertEquals(120_000, CallWatch.backoffMs(7, 0));
        assertEquals(120_000, CallWatch.backoffMs(40, 0));
        assertEquals(150_000, CallWatch.backoffMs(40, 1));
        assertEquals(16_000, CallWatch.backoffMs(0, 0.5));
    }

    // ─── Wire and logs ───────────────────────────────────────────────────

    @Test
    public void headersCarryOriginAndCookieLogsCarryNeither() {
        FakeSocket s = handOver();
        assertEquals("wss://odoo.example.com:8443/websocket?version=18.0-7", s.url);
        assertEquals("https://odoo.example.com:8443", s.headers.get("Origin"));
        assertEquals("session_id=sid-" + A.hashCode(), s.headers.get("Cookie"));
        deliver(s, frame(130, "record_insert_inviting"));
        s.l.closed(1006, "boom");
        d.run();
        String logs = d.logs.toString();
        for (String secret : new String[] {"sid-", "odoo.example.com", "db1", "alice", "Bench", "8443"}) {
            assertFalse(secret, logs.contains(secret));
        }
        String label = watch.label(A);
        assertEquals(8, label.length());
        assertTrue(logs.contains("\"acct\":\"" + label + "\",\"event\":\"close\",\"code\":1006"));
        assertFalse(label.equals(new CallWatch(d, ledger).label(A)));
    }

    @Test
    public void urlsOfAServerBase() {
        assertEquals("ws://192.0.2.10:8069/websocket?version=18.0-7", CallWatch.wsUrl("http://192.0.2.10:8069/", null));
        assertEquals("wss://example.com/websocket?version=18.0-9", CallWatch.wsUrl("https://example.com", "18.0-9"));
        assertEquals("http://192.0.2.10:8069", CallWatch.origin("http://192.0.2.10:8069/odoo/"));
        assertEquals("https://example.com", CallWatch.origin("https://example.com"));
    }

    @Test
    public void httpIsNotWatchedUnlessAllowed() throws Exception {
        JSONObject a = account(A).put("odooUrl", "http://192.0.2.10:8069");
        watch.configure(CallWatchConfig.from(new JSONObject().put("accounts", new JSONArray().put(a))));
        watch.pageGone(page);
        d.run();
        assertTrue(d.calls.isEmpty());
        a.put("allowHttp", true);
        watch.configure(CallWatchConfig.from(new JSONObject().put("accounts", new JSONArray().put(a))));
        d.run();
        assertNotNull(d.last());
        assertEquals("ws://192.0.2.10:8069/websocket?version=18.0-7", d.last().url);
    }

    // ─── Status ──────────────────────────────────────────────────────────

    private JSONObject status() {
        JSONObject[] got = new JSONObject[1];
        watch.status(s -> got[0] = s);
        d.run();
        assertNotNull(got[0]);
        return got[0];
    }

    private static JSONObject accountOf(JSONObject status, String configId) throws JSONException {
        JSONArray all = status.getJSONArray("accounts");
        for (int i = 0; i < all.length(); i++) {
            if (all.getJSONObject(i).getString("configId").equals(configId)) return all.getJSONObject(i);
        }
        throw new AssertionError(configId);
    }

    @Test
    public void statusNamesEachAccountsOwnerSocketBusIdAndRings() throws Exception {
        watch.configure(config(A, B));
        watch.pageOpens(A, page);
        d.run();
        JSONObject before = status();
        assertFalse(before.getBoolean("handedOver"));
        assertEquals("page", accountOf(before, A).getString("state"));
        assertEquals("waiting", accountOf(before, B).getString("state"));
        assertEquals("none", accountOf(before, B).getString("socket"));

        watch.pageGone(page);
        d.run();
        assertEquals("opening", accountOf(status(), A).getString("socket"));
        d.sockets.get(0).l.opened();
        d.run();
        deliver(d.sockets.get(0), frame(130, "record_insert_inviting"));
        JSONObject a = accountOf(status(), A);
        assertEquals("native", a.getString("state"));
        assertEquals("open", a.getString("socket"));
        assertEquals(130, a.getLong("floor"));
        assertEquals(1, a.getInt("ringing"));
        assertTrue(status().getBoolean("handedOver"));

        d.sockets.get(0).l.closed(4001, "");
        d.run();
        assertEquals("stopped", accountOf(status(), A).getString("state"));
        // Only the page's configId names the server: no session, no configured url, no caller name
        String text = status().toString();
        for (String secret : new String[] {"sid-", "Bench", "8443"}) assertFalse(secret, text.contains(secret));
    }

    private int countLogs(String part) {
        int n = 0;
        for (String l : d.logs) if (l.contains(part)) n++;
        return n;
    }
}
