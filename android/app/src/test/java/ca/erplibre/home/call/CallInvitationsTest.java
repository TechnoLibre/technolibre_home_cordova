package ca.erplibre.home.call;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class CallInvitationsTest {

    private static final String CALL = "acct/7";

    @Test
    public void aKeyIsTheAccountTheChannelAndTheInvitingSession() {
        CallInvitations.Key k = CallInvitations.Key.of(CALL, 4);
        assertEquals("acct", k.configId);
        assertEquals(7, k.channelId);
        assertEquals(4, k.sessionId);
        assertEquals(CALL, k.callId());
        assertEquals(k, CallInvitations.Key.of(CALL, 4));
        assertEquals(k.hashCode(), CallInvitations.Key.of(CALL, 4).hashCode());
        assertNotEquals(k, CallInvitations.Key.of(CALL, 5));
        assertNotEquals(k, CallInvitations.Key.of("acct/8", 4));
        assertNull(CallInvitations.Key.of(null, 4));
        assertNull(CallInvitations.Key.of("acct/x", 4));
    }

    @Test
    public void aKeyNamesItsChannelAndSessionOnly() {
        assertEquals("Key{7/4}", CallInvitations.Key.of(CALL, 4).toString());
    }

    @Test
    public void theSameInvitationRingsOnceAndAReportMovesItsOwner() {
        CallInvitations l = new CallInvitations();
        CallInvitations.Key k = CallInvitations.Key.of(CALL, 4);
        assertTrue(l.ringing(k, CallInvitations.Owner.NATIVE));
        assertTrue(l.known(k));
        assertTrue(l.ringing(k, CallInvitations.Owner.PAGE));
        CallInvitations.Entry e = l.entry(k);
        assertSame(CallInvitations.State.RINGING, e.state);
        assertSame(CallInvitations.Owner.PAGE, e.owner);
        assertEquals(k, l.keyOf(CALL));
    }

    @Test
    public void anEndedInvitationStaysEndedWithItsCause() {
        CallInvitations l = new CallInvitations();
        CallInvitations.Key k = CallInvitations.Key.of(CALL, 4);
        l.ringing(k, CallInvitations.Owner.NATIVE);
        CallInvitations.Entry before = l.ended(CALL, "rejected");
        assertSame(CallInvitations.State.RINGING, before.state);
        assertSame(CallInvitations.Owner.NATIVE, before.owner);
        assertTrue(l.endedKey(k));
        assertEquals("rejected", l.entry(k).cause);
        assertFalse(l.ringing(k, CallInvitations.Owner.PAGE));
        assertTrue(l.endedKey(k));
        assertNull(l.keyOf(CALL));
    }

    @Test
    public void anAnsweredInvitationIsNeitherRungAgainNorEnded() {
        CallInvitations l = new CallInvitations();
        CallInvitations.Key k = CallInvitations.Key.of(CALL, 4);
        l.ringing(k, CallInvitations.Owner.NATIVE);
        l.answered(CALL);
        assertSame(CallInvitations.State.ANSWERED, l.entry(k).state);
        assertFalse(l.ringing(k, CallInvitations.Owner.PAGE));
        assertSame(CallInvitations.State.ANSWERED, l.entry(k).state);
        assertFalse(l.endedKey(k));
    }

    @Test
    public void theEndOfACallWithoutAnInvitationChangesNothing() {
        CallInvitations l = new CallInvitations();
        assertNull(l.ended(CALL, "local"));
        l.answered(CALL);
        assertNull(l.keyOf(CALL));
        assertNull(l.ended(null, "local"));
    }

    @Test
    public void aNewInvitationOfTheSameCallIsTheOneItsEndFinds() {
        CallInvitations l = new CallInvitations();
        CallInvitations.Key old = CallInvitations.Key.of(CALL, 4);
        CallInvitations.Key fresh = CallInvitations.Key.of(CALL, 9);
        l.ringing(old, CallInvitations.Owner.NATIVE);
        l.ringing(fresh, CallInvitations.Owner.PAGE);
        // The invitation it replaces on the same call is over: nothing rings it or ends by it later
        assertEquals(fresh, l.keyOf(CALL));
        assertTrue(l.endedKey(old));
        assertEquals("cancelled", l.entry(old).cause);
        assertEquals(CallInvitations.Owner.NATIVE, l.entry(old).owner);
        l.ended(CALL, "missed");
        assertTrue(l.endedKey(fresh));
        assertEquals("missed", l.entry(fresh).cause);
        assertEquals("cancelled", l.entry(old).cause);
    }

    @Test
    public void theLedgerKeepsTheLastSixtyFourInvitations() {
        CallInvitations l = new CallInvitations();
        CallInvitations.Key first = CallInvitations.Key.of("acct/1", 1);
        l.ringing(first, CallInvitations.Owner.NATIVE);
        l.ended("acct/1", "missed");
        for (int i = 2; i <= CallInvitations.MAX; i++) {
            l.ringing(CallInvitations.Key.of("acct/" + i, i), CallInvitations.Owner.NATIVE);
        }
        assertEquals(CallInvitations.MAX, l.size());
        // Read last-used first: the oldest untouched entry goes, not the one just read
        assertTrue(l.endedKey(first));
        l.ringing(CallInvitations.Key.of("acct/99", 99), CallInvitations.Owner.NATIVE);
        assertEquals(CallInvitations.MAX, l.size());
        assertTrue(l.endedKey(first));
        assertFalse(l.known(CallInvitations.Key.of("acct/2", 2)));
        assertNull(l.keyOf("acct/2"));
    }

    @Test
    public void anInvitationRefusedBeforeItRangIsEndedForNativeCode() {
        CallInvitations l = new CallInvitations();
        CallInvitations.Key k = CallInvitations.Key.of(CALL, 4);
        assertTrue(l.refused(k, "busy"));
        assertTrue(l.endedKey(k));
        assertEquals(CallInvitations.Owner.NATIVE, l.entry(k).owner);
        assertEquals("busy", l.entry(k).cause);
        // Not the call's invitation: the call that holds the line is another one
        assertNull(l.keyOf(CALL));
        assertFalse(l.ringing(k, CallInvitations.Owner.PAGE));
        CallInvitations.Key rings = CallInvitations.Key.of(CALL, 5);
        l.ringing(rings, CallInvitations.Owner.PAGE);
        assertFalse(l.refused(rings, "busy"));
        assertEquals(CallInvitations.State.RINGING, l.entry(rings).state);
        assertFalse(l.refused(null, "busy"));
    }

    @Test
    public void theGonePagesRingsOfItsAccountsBecomeNativeCodes() {
        CallInvitations l = new CallInvitations();
        CallInvitations.Key page = CallInvitations.Key.of("a/7", 4);
        CallInvitations.Key other = CallInvitations.Key.of("b/7", 4);
        CallInvitations.Key nat = CallInvitations.Key.of("a/8", 5);
        CallInvitations.Key answered = CallInvitations.Key.of("a/9", 6);
        l.ringing(page, CallInvitations.Owner.PAGE);
        l.ringing(other, CallInvitations.Owner.PAGE);
        l.ringing(nat, CallInvitations.Owner.NATIVE);
        l.ringing(answered, CallInvitations.Owner.PAGE);
        l.answered("a/9");
        l.handToNative(java.util.Collections.singleton("a"));
        assertEquals(CallInvitations.Owner.NATIVE, l.entry(page).owner);
        assertEquals(CallInvitations.Owner.PAGE, l.entry(other).owner);
        assertEquals(CallInvitations.State.ANSWERED, l.entry(answered).state);
        assertEquals(CallInvitations.Owner.PAGE, l.entry(answered).owner);
        assertEquals("a/7", l.keyOf("a/7").callId());
        assertEquals(new java.util.HashSet<>(java.util.Arrays.asList(page, nat)), new java.util.HashSet<>(l.ringingNative("a")));
        assertTrue(l.ringingNative("b").isEmpty());
    }

    @Test
    public void theProcessHasOneLedger() {
        assertSame(CallInvitations.get(), CallInvitations.get());
    }

    @Test
    public void aNativeRingKeepsTheBusIdItWasReadAtWhateverItsOwner() {
        CallInvitations l = new CallInvitations();
        CallInvitations.Key k = CallInvitations.Key.of(CALL, 4);
        assertTrue(l.ringing(k, CallInvitations.Owner.NATIVE, 130));
        assertEquals(130, l.entry(k).busId);
        // The page reporting it again keeps when native code read it
        assertTrue(l.ringing(k, CallInvitations.Owner.PAGE));
        assertEquals(130, l.entry(k).busId);
        l.handToNative(java.util.List.of("acct"));
        assertEquals(130, l.entry(k).busId);
        // A page's own invitation has none
        CallInvitations.Key p = CallInvitations.Key.of("acct/8", 2);
        l.ringing(p, CallInvitations.Owner.PAGE);
        assertEquals(-1, l.entry(p).busId);
    }
}
