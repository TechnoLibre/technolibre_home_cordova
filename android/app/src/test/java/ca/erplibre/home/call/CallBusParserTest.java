package ca.erplibre.home.call;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.List;
import java.util.Set;

public class CallBusParserTest {

    private static final String FIXTURES = "../../src/__tests__/fixtures/call/";
    private static final long NOW = 1_773_144_000_000L;

    private static String read(String name) {
        try {
            return new String(Files.readAllBytes(Paths.get(FIXTURES + name + ".json")), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new AssertionError(e);
        }
    }

    /** A bus notification of id n from a captured {"kind":"bus","type","payload"} record. */
    private static JSONObject notification(long n, String fixture) {
        try {
            JSONObject rec = new JSONObject(read(fixture));
            return new JSONObject()
                .put("id", n)
                .put("message", new JSONObject().put("type", rec.getString("type")).put("payload", rec.get("payload")));
        } catch (JSONException e) {
            throw new AssertionError(e);
        }
    }

    /** A frame of the fixtures in order, ids from first. */
    private static String frame(long first, String... fixtures) {
        JSONArray f = new JSONArray();
        for (int i = 0; i < fixtures.length; i++) f.put(notification(first + i, fixtures[i]));
        return f.toString();
    }

    private static String kinds(List<CallBusParser.Signal> signals) {
        StringBuilder sb = new StringBuilder();
        for (CallBusParser.Signal s : signals) sb.append(sb.length() == 0 ? "" : " ").append(s);
        return sb.toString();
    }

    @Test
    public void anInvitationRingsNamedAfterTheCaller() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        List<CallBusParser.Signal> s = CallBusParser.apply(a, frame(10, "record_insert_inviting"), NOW);
        assertEquals(1, s.size());
        CallBusParser.Signal inv = s.get(0);
        assertEquals(CallBusParser.Signal.Kind.INVITE, inv.kind);
        assertEquals(3, inv.channelId);
        assertEquals(4, inv.sessionId);
        assertEquals("Bench peer", inv.callerName);
        assertEquals(8, inv.callerPartnerId);
        assertEquals(10, inv.busId);
        assertEquals(4, a.channel(3).inviting);
        assertTrue(a.channel(3).sessions.contains(4L));
    }

    @Test
    public void aSignalNamesNoCaller() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        List<CallBusParser.Signal> s = CallBusParser.apply(a, frame(10, "record_insert_inviting"), NOW);
        assertEquals("INVITE{3/4}", s.get(0).toString());
    }

    @Test
    public void aClearAfterTheInvitationIsCleared() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        CallBusParser.apply(a, frame(10, "record_insert_inviting"), NOW);
        List<CallBusParser.Signal> s = CallBusParser.apply(a, frame(11, "record_insert_inviting_cleared"), NOW);
        assertEquals("CLEARED{3/-1}", kinds(s));
        assertEquals(-1, a.channel(3).inviting);
    }

    @Test
    public void aDeletedSessionIsGone() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        List<CallBusParser.Signal> s = CallBusParser.apply(a, frame(10, "record_insert_rtc_delete"), NOW);
        assertEquals("SESSION_GONE{3/4}", kinds(s));
    }

    @Test
    public void theInvitingSessionLearntFromItsRowIsGoneAtItsDelete() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        CallBusParser.apply(a, frame(10, "record_insert_inviting"), NOW);
        List<CallBusParser.Signal> s = CallBusParser.apply(a, frame(11, "record_insert_rtc_delete"), NOW);
        assertEquals("SESSION_GONE{3/4}", kinds(s));
        assertTrue(a.channel(3).sessions.isEmpty());
    }

    @Test
    public void anInvitedOwnMemberGivesTheOwnMemberId() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        List<CallBusParser.Signal> s = CallBusParser.apply(a, frame(10, "record_insert_invited_add"), NOW);
        assertTrue(s.isEmpty());
        assertEquals(11, a.channel(5).selfMemberId);
    }

    @Test
    public void anInvitedMemberOfAnotherPartnerIsNotTheOwnOne() {
        CallBusParser.Account a = new CallBusParser.Account(8);
        CallBusParser.apply(a, frame(10, "record_insert_invited_add"), NOW);
        assertEquals(-1, a.channel(5).selfMemberId);
    }

    @Test
    public void anInvitationAndItsClearInOneFrameGiveNoSignal() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        List<CallBusParser.Signal> s = CallBusParser.apply(a,
            frame(10, "record_insert_inviting", "record_insert_inviting_cleared"), NOW);
        assertTrue(kinds(s), s.isEmpty());
        assertEquals(11, a.floor());
    }

    @Test
    public void anInvitationOfASessionNeitherInTheChannelNorInTheFrameDoesNotRing() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        String text = "[{\"id\":10,\"message\":{\"type\":\"mail.record/insert\",\"payload\":"
            + "{\"discuss.channel\":[{\"id\":3,\"rtcInvitingSession\":4}]}}}]";
        assertTrue(CallBusParser.apply(a, text, NOW).isEmpty());
        assertEquals(4, a.channel(3).inviting);
    }

    @Test
    public void anInvitationOfASessionAlreadyInTheChannelRings() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        CallBusParser.apply(a, frame(10, "record_insert_rtc_add"), NOW);
        String text = "[{\"id\":11,\"message\":{\"type\":\"mail.record/insert\",\"payload\":"
            + "{\"discuss.channel\":{\"id\":3,\"rtcInvitingSession\":{\"id\":4}}}}}]";
        assertEquals("INVITE{3/4}", kinds(CallBusParser.apply(a, text, NOW)));
    }

    @Test
    public void idsAtOrBelowTheFloorAreSkippedAndTheFloorRises() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        a.raiseFloor(10, NOW - 1);
        assertTrue(CallBusParser.apply(a, frame(9, "record_insert_inviting", "record_insert_inviting_cleared"), NOW)
            .isEmpty());
        assertNull(a.channel(3));
        assertEquals(10, a.floor());
        assertEquals(NOW, a.floorSeenAt());
        assertEquals("INVITE{3/4}", kinds(CallBusParser.apply(a, frame(11, "record_insert_inviting"), NOW)));
        assertEquals(11, a.floor());
        a.raiseFloor(5, NOW);
        assertEquals(11, a.floor());
    }

    @Test
    public void aFrameWithANonIntegerIdIsDroppedWhole() throws JSONException {
        CallBusParser.Account a = new CallBusParser.Account(9);
        JSONArray f = new JSONArray(frame(10, "record_insert_inviting"));
        f.put(new JSONObject().put("id", 11.5).put("message", new JSONObject()));
        assertTrue(CallBusParser.apply(a, f.toString(), NOW).isEmpty());
        assertNull(a.channel(3));
        assertEquals(0, a.floor());
        assertEquals(0, a.floorSeenAt());
        for (String bad : new String[] {"", "{}", "[]", "[1]", "[{\"id\":\"10\"}]", "not json"}) {
            assertTrue(bad, CallBusParser.apply(a, bad, NOW).isEmpty());
        }
        assertTrue(CallBusParser.apply(a, null, NOW).isEmpty());
        assertEquals(0, a.floor());
    }

    @Test
    public void anOwnSessionAddedIsAnsweredElsewhere() {
        CallBusParser.Account a = new CallBusParser.Account(8);
        List<CallBusParser.Signal> s = CallBusParser.apply(a, frame(10, "record_insert_rtc_add"), NOW);
        assertEquals("OWN_SESSION_ADDED{3/-1}", kinds(s));
        assertTrue(CallBusParser.apply(new CallBusParser.Account(9), frame(10, "record_insert_rtc_add"), NOW)
            .isEmpty());
    }

    @Test
    public void aPlainListReplacesTheSessions() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        CallBusParser.apply(a, frame(10, "record_insert_rtc_add"), NOW);
        String text = "[{\"id\":11,\"message\":{\"type\":\"mail.record/insert\",\"payload\":"
            + "{\"discuss.channel\":[{\"id\":3,\"rtcSessions\":[{\"id\":20},21]}]}}}]";
        assertEquals("SESSION_GONE{3/4}", kinds(CallBusParser.apply(a, text, NOW)));
        assertEquals(Set.of(20L, 21L), a.channel(3).sessions);
    }

    @Test
    public void otherNotificationsAreIgnoredButRaiseTheFloor() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        String text = "[{\"id\":30,\"message\":{\"type\":\"discuss.channel/new_message\",\"payload\":"
            + "{\"discuss.channel\":[{\"id\":3,\"rtcInvitingSession\":4}]}}}]";
        assertTrue(CallBusParser.apply(a, text, NOW).isEmpty());
        assertNull(a.channel(3));
        assertEquals(30, a.floor());
    }

    @Test
    public void theColdStateOfMailDataHoldsTheRingingChat() {
        CallBusParser.ColdState c = CallBusParser.parseColdState(read("mail_data_ringing"), 9);
        assertNotNull(c);
        assertEquals(120, c.counterBusId);
        CallBusParser.ColdChannel chat = c.channels.get(5L);
        assertEquals("chat", chat.type);
        assertEquals("Bench emulator, Bench peer", chat.name);
        assertNull(chat.muteUntilDt);
        assertEquals(6, chat.rtc.inviting);
        assertEquals(Set.of(6L), chat.rtc.sessions);
        assertEquals(11, chat.rtc.selfMemberId);
        assertEquals("channel", c.channels.get(1L).type);
        assertEquals(-1, c.channels.get(3L).rtc.inviting);
        assertEquals(7, c.channels.get(3L).rtc.selfMemberId);
        assertNull(CallBusParser.parseColdState("[]", 9));
        assertEquals(-1, CallBusParser.parseColdState("{}", 9).counterBusId);
    }

    @Test
    public void aColdStateSetsTheFloorAndRingsTheInvitationTheServerHolds() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        a.raiseFloor(500, NOW - 10);
        List<CallBusParser.Signal> s = CallBusParser.applyCold(a,
            CallBusParser.parseColdState(read("mail_data_ringing"), 9), NOW);
        assertEquals("INVITE{5/6}", kinds(s));
        assertEquals("Bench peer", s.get(0).callerName);
        assertEquals(120, s.get(0).busId);
        assertEquals(120, a.floor());
        assertEquals(11, a.channel(5).selfMemberId);
    }

    @Test
    public void aColdStateWithoutTheInvitationClearsTheOneRingingBefore() {
        CallBusParser.Account a = new CallBusParser.Account(9);
        CallBusParser.apply(a, frame(10, "record_insert_inviting"), NOW);
        List<CallBusParser.Signal> s = CallBusParser.applyCold(a,
            CallBusParser.parseColdState(read("mail_data_ringing"), 9), NOW);
        assertEquals("INVITE{5/6} CLEARED{3/-1} SESSION_GONE{3/4}", kinds(s));
    }
}
