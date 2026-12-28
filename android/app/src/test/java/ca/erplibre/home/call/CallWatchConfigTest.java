package ca.erplibre.home.call;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Test;

public class CallWatchConfigTest {

    private static final String ACCT = "https://odoo.example.com|alice|db1";

    @After
    public void clear() {
        CallWatchConfig.hold(CallWatchConfig.EMPTY);
    }

    /** A watch config as callWatchMirror.ts builds it: one account, a chat and a public channel. */
    private static JSONObject config() throws Exception {
        JSONObject account = new JSONObject()
            .put("configId", ACCT).put("odooUrl", "https://odoo.example.com").put("database", "db1")
            .put("sessionId", "sid-1").put("wsVersion", "18.0-7").put("selfPartnerId", 3)
            .put("globalMuteUntil", "2026-12-29 08:00:00")
            .put("quiet", new JSONObject().put("on", true).put("from", 1320).put("to", 420))
            .put("alwaysRing", true).put("lastBusId", 140).put("busSeenAt", 1798459200000L).put("allowHttp", false)
            .put("channels", new JSONArray()
                .put(new JSONObject().put("id", 7).put("type", "chat").put("name", "Bruno Tremblay")
                    .put("muteUntilDt", JSONObject.NULL).put("memberId", 21))
                .put(new JSONObject().put("id", 12).put("type", "channel").put("name", "")
                    .put("muteUntilDt", "2026-12-30 10:00:00").put("memberId", JSONObject.NULL)));
        return new JSONObject().put("accounts", new JSONArray().put(account))
            .put("labels", new JSONObject().put("incoming", "Appel entrant").put("missed", "Appel manqué"));
    }

    @Test
    public void readsEveryFieldTheMirrorSends() throws Exception {
        CallWatchConfig c = CallWatchConfig.from(config());
        assertEquals(1, c.accounts.size());
        CallWatchConfig.Account a = c.account(ACCT);
        assertSame(a, c.accounts.get(0));
        assertEquals("https://odoo.example.com", a.odooUrl);
        assertEquals("db1", a.database);
        assertEquals("sid-1", a.sessionId);
        assertEquals("18.0-7", a.wsVersion);
        assertEquals(3, a.selfPartnerId);
        assertEquals("2026-12-29 08:00:00", a.globalMuteUntil);
        assertTrue(a.quietOn);
        assertEquals(1320, a.quietFrom);
        assertEquals(420, a.quietTo);
        assertTrue(a.alwaysRing);
        assertEquals(140, a.lastBusId);
        assertEquals(1798459200000L, a.busSeenAt);
        assertFalse(a.allowHttp);
        CallWatchConfig.Channel chat = a.channel(7);
        assertEquals("chat", chat.type);
        assertEquals("Bruno Tremblay", chat.name);
        assertNull(chat.muteUntilDt);
        assertEquals(21, chat.memberId);
        CallWatchConfig.Channel pub = a.channel(12);
        assertEquals("channel", pub.type);
        assertEquals("2026-12-30 10:00:00", pub.muteUntilDt);
        assertEquals(-1, pub.memberId);
        assertNull(a.channel(99));
        assertEquals("Appel entrant", c.labels.incoming);
        assertEquals("Appel manqué", c.labels.missed);
        assertEquals("", c.labels.answer);
    }

    @Test
    public void missingOptionalFieldsReadAsUnknown() throws Exception {
        JSONObject o = config();
        JSONObject a = o.getJSONArray("accounts").getJSONObject(0);
        for (String k : new String[] {"wsVersion", "selfPartnerId", "globalMuteUntil", "quiet", "alwaysRing",
                "lastBusId", "busSeenAt", "allowHttp", "channels"}) {
            a.remove(k);
        }
        CallWatchConfig.Account read = CallWatchConfig.from(o).account(ACCT);
        assertNull(read.wsVersion);
        assertEquals(-1, read.selfPartnerId);
        assertNull(read.globalMuteUntil);
        assertFalse(read.quietOn);
        assertFalse(read.alwaysRing);
        assertEquals(0, read.lastBusId);
        assertEquals(0, read.busSeenAt);
        assertFalse(read.allowHttp);
        assertTrue(read.channels.isEmpty());
    }

    @Test
    public void anAccountWithoutItsSessionOrServerIsLeftOut() throws Exception {
        for (String k : new String[] {"configId", "odooUrl", "database", "sessionId"}) {
            JSONObject o = config();
            o.getJSONArray("accounts").getJSONObject(0).remove(k);
            assertTrue(k, CallWatchConfig.from(o).accounts.isEmpty());
        }
        JSONObject o = config();
        o.getJSONArray("accounts").getJSONObject(0).put("sessionId", "");
        assertTrue(CallWatchConfig.from(o).accounts.isEmpty());
    }

    @Test
    public void aChannelWithoutAnIntegerIdIsLeftOut() throws Exception {
        JSONObject o = config();
        o.getJSONArray("accounts").getJSONObject(0).getJSONArray("channels")
            .put(new JSONObject().put("id", "x").put("type", "chat"))
            .put(new JSONObject().put("id", 7.5).put("type", "chat"));
        assertEquals(2, CallWatchConfig.from(o).account(ACCT).channels.size());
    }

    @Test
    public void noAccountsOrNoObjectIsEmpty() throws Exception {
        assertTrue(CallWatchConfig.from(new JSONObject().put("accounts", new JSONArray())).accounts.isEmpty());
        assertTrue(CallWatchConfig.from(null).accounts.isEmpty());
        assertTrue(CallWatchConfig.EMPTY.accounts.isEmpty());
        assertNull(CallWatchConfig.EMPTY.account(ACCT));
    }

    @Test
    public void textNeverShowsTheSessionTheServerOrAName() throws Exception {
        CallWatchConfig c = CallWatchConfig.from(config());
        String text = c.toString() + c.accounts.get(0) + c.account(ACCT).channel(7);
        for (String secret : new String[] {"sid-1", "odoo.example.com", "db1", "alice", "Bruno"}) {
            assertFalse(secret, text.contains(secret));
        }
    }

    @Test
    public void holdKeepsTheLastConfigForTheProcess() throws Exception {
        assertSame(CallWatchConfig.EMPTY, CallWatchConfig.current());
        CallWatchConfig c = CallWatchConfig.from(config());
        CallWatchConfig.hold(c);
        assertSame(c, CallWatchConfig.current());
        CallWatchConfig.hold(null);
        assertSame(CallWatchConfig.EMPTY, CallWatchConfig.current());
    }
}
