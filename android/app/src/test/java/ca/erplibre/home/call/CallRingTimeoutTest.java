package ca.erplibre.home.call;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class CallRingTimeoutTest {

    /** Two plugin instances: the page that reported the call, and one that loaded later. */
    private final Object page = new Object();
    private final Object laterPage = new Object();

    @Test
    public void ringsAsLongAsTheJsRingTimerAndWaitsAsLongAsWaiting() {
        assertEquals(30_000L, CallRingTimeout.RING_MS);
        assertEquals(60_000L, CallRingTimeout.FOLLOW_MS);
    }

    @Test
    public void anUnansweredRingNoPageFollowsExpiresMissedOnce() {
        CallRingTimeout t = new CallRingTimeout();
        long ring = t.ring("a/7", page);
        assertTrue(t.expire(ring, "a/7", null));
        assertFalse(t.expire(ring, "a/7", null));
    }

    @Test
    public void aStateThePageSetsStopsTheRing() {
        CallRingTimeout t = new CallRingTimeout();
        long ring = t.ring("a/7", page);
        t.stop("a/7");
        assertFalse(t.expire(ring, "a/7", null));
    }

    @Test
    public void aStopOfAnotherCallLeavesTheRing() {
        CallRingTimeout t = new CallRingTimeout();
        long ring = t.ring("a/7", page);
        t.stop("b/8");
        t.stop(null);
        assertTrue(t.expire(ring, "a/7", null));
    }

    @Test
    public void aRingItsPageStillListensToIsLeftToThePage() {
        CallRingTimeout t = new CallRingTimeout();
        long ring = t.ring("a/7", page);
        assertFalse(t.expire(ring, "a/7", page));
    }

    @Test
    public void aRingALaterPageNeverReportedStillExpires() {
        CallRingTimeout t = new CallRingTimeout();
        long ring = t.ring("a/7", page);
        assertTrue(t.expire(ring, "a/7", laterPage));
    }

    @Test
    public void aPageThatReportsTheRingAgainOwnsIt() {
        CallRingTimeout t = new CallRingTimeout();
        long first = t.ring("a/7", page);
        long again = t.ringAgain("a/7", laterPage);
        assertNotEquals(0, again);
        assertFalse(t.expire(first, "a/7", null));
        assertFalse(t.expire(again, "a/7", laterPage));
    }

    @Test
    public void reportingACallThatDoesNotRingArmsNothing() {
        CallRingTimeout t = new CallRingTimeout();
        assertEquals(0, t.ringAgain("a/7", page));
        t.ring("a/7", page);
        t.answer("a/7", page);
        assertEquals(0, t.ringAgain("a/7", page));
    }

    @Test
    public void aRingOfACallNoLongerHeldDoesNotExpire() {
        CallRingTimeout t = new CallRingTimeout();
        long ring = t.ring("a/7", page);
        assertFalse(t.expire(ring, null, null));
    }

    @Test
    public void anOlderRingsTimerDoesNothingToTheNextRing() {
        CallRingTimeout t = new CallRingTimeout();
        long first = t.ring("a/7", page);
        t.stop("a/7");
        long second = t.ring("a/7", page);
        assertFalse(t.expire(first, "a/7", null));
        assertTrue(t.expire(second, "a/7", null));
    }

    @Test
    public void anAnswerNoPageFollowsEndsAfterTheFollowUpDeadline() {
        CallRingTimeout t = new CallRingTimeout();
        long ring = t.ring("a/7", page);
        // A Telecom answer with no plugin loaded
        long wait = t.answer("a/7", null);
        assertNotEquals(0, wait);
        assertFalse(t.expire(ring, "a/7", null));
        assertTrue(t.expire(wait, "a/7", null));
    }

    @Test
    public void anAnswerWhoseBootStoppedEndsEvenWithItsPluginLoaded() {
        CallRingTimeout t = new CallRingTimeout();
        t.ring("a/7", page);
        // The answer reached a plugin whose page never listened (the unlock was refused)
        long wait = t.answer("a/7", laterPage);
        assertTrue(t.expire(wait, "a/7", null));
    }

    @Test
    public void aLaunchAnswerTakenByThePageStopsTheTimer() {
        CallRingTimeout t = new CallRingTimeout();
        t.ring("a/7", page);
        long wait = t.answer("a/7", null);
        // takeLaunchAnswer gives a/7 to the boot
        t.stop("a/7");
        assertFalse(t.expire(wait, "a/7", null));
    }

    @Test
    public void aKeptAnswerHandedToAPageIsLeftToItWhileItListens() {
        CallRingTimeout t = new CallRingTimeout();
        t.ring("a/7", page);
        long wait = t.answer("a/7", null);
        t.handTo("a/7", laterPage);
        assertFalse(t.expire(wait, "a/7", laterPage));
    }

    @Test
    public void anAnswerOfACallThatNeitherRingsNorWaitsArmsNothing() {
        CallRingTimeout t = new CallRingTimeout();
        assertEquals(0, t.answer("a/7", page));
        t.ring("a/7", page);
        assertEquals(0, t.answer("b/8", page));
        t.stop("a/7");
        // An answer after the page set a state leaves the call to the page
        assertEquals(0, t.answer("a/7", page));
    }
}
