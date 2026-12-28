package ca.erplibre.home.call;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

/** The page's reportIncoming (CallPlugin.begin), through CallRinger.report. */
public class CallPluginBeginTest {

    private static final String CALL = "acct/7";

    private static final class FakeBackend implements CallBackend {
        final List<String> log = new ArrayList<>();

        @Override public boolean startOutgoing(String callId) { return true; }
        @Override public boolean reportIncoming(String callId, boolean silent) {
            log.add("incoming " + callId);
            return true;
        }
        @Override public void setState(String callId, String state, boolean micLive) {}
        @Override public void setMuted(String callId, boolean muted) {}
        @Override public boolean requestEndpoint(String callId, String endpointId) { return false; }
        @Override public void end(String callId, String cause) {
            log.add("end " + callId + " " + cause);
            CallSession.drop(callId);
            CallRegistry.get().end(callId);
        }
    }

    private static final class FakePlatform implements CallRinger.Platform {
        final List<Runnable> posted = new ArrayList<>();
        final CallBackend backend;
        Object listener;

        FakePlatform(CallBackend backend) {
            this.backend = backend;
        }

        @Override public void ensureChannels() {}
        @Override public CallBackend backend() { return backend; }
        @Override public void postDelayed(Runnable r, long ms) { posted.add(r); }
        @Override public Object listener() { return listener; }
    }

    private final Object page = new Object();
    private FakeBackend backend;
    private FakePlatform platform;
    private long session;

    @Before
    public void setUp() {
        backend = new FakeBackend();
        platform = new FakePlatform(backend);
        CallRinger.use(platform);
        // A session id of its own per test: the process-wide ledger outlives each test
        session = System.nanoTime();
    }

    @After
    public void tearDown() {
        CallInvitations.get().ended(CALL, "local");
        CallRinger.ringTimeout.stop(CallSession.currentId());
        CallSession.drop(CallSession.currentId());
        CallRegistry.get().end(CallRegistry.get().current());
        CallRinger.use(null);
    }

    private CallRinger.Report report(Long inviting, boolean loaded) {
        return CallRinger.report(CALL, "Ana", CallLabels.from(null), false, null, null, null, inviting, page, loaded);
    }

    @Test
    public void anInvitationRingsAndIsThePagesInTheLedger() {
        CallRinger.Report r = report(session, true);
        assertTrue(r.ok);
        assertFalse(r.ended);
        CallInvitations.Key k = CallInvitations.Key.of(CALL, session);
        assertSame(CallInvitations.Owner.PAGE, CallInvitations.get().entry(k).owner);
        assertEquals(k, CallInvitations.get().keyOf(CALL));
        assertEquals(List.of("incoming " + CALL), backend.log);
    }

    @Test
    public void anEndedKeyIsRefusedAsEndedAndNothingRings() {
        CallInvitations.Key k = CallInvitations.Key.of(CALL, session);
        CallInvitations.get().ringing(k, CallInvitations.Owner.NATIVE);
        CallInvitations.get().ended(CALL, "rejected");
        CallRinger.Report r = report(session, true);
        assertFalse(r.ok);
        assertTrue(r.ended);
        assertTrue(backend.log.isEmpty());
        assertNull(CallRegistry.get().current());
        assertTrue(platform.posted.isEmpty());
    }

    @Test
    public void theSameCallReportedAgainRingsAgainOwnedByThePage() {
        CallInvitations.Key k = CallInvitations.Key.of(CALL, session);
        assertTrue(CallRinger.ring(CALL, "Ana", CallLabels.from(null), false, null, null, null, null));
        CallInvitations.get().ringing(k, CallInvitations.Owner.NATIVE);
        CallRinger.Report r = report(session, true);
        assertTrue(r.ok);
        assertFalse(r.ended);
        assertSame(CallInvitations.Owner.PAGE, CallInvitations.get().entry(k).owner);
        assertEquals(List.of("incoming " + CALL), backend.log);
        // The first ring's timer is replaced; the second one is left to the page while it listens
        assertEquals(2, platform.posted.size());
        platform.listener = page;
        for (Runnable p : platform.posted) p.run();
        assertEquals(CALL, CallSession.currentId());
    }

    @Test
    public void aReportReachingADestroyedInstanceLeavesTheInvitationToNativeCode() {
        assertTrue(report(session, false).ok);
        CallInvitations.Key k = CallInvitations.Key.of(CALL, session);
        assertSame(CallInvitations.Owner.NATIVE, CallInvitations.get().entry(k).owner);
    }

    @Test
    public void aReportWithoutItsInvitingSessionStillRingsOutsideTheLedger() {
        assertTrue(report(null, true).ok);
        assertNull(CallInvitations.get().keyOf(CALL));
        assertEquals(List.of("incoming " + CALL), backend.log);
    }

    @Test
    public void aBusyLineRefusesAnotherCallWithoutEnded() {
        assertTrue(CallRegistry.get().begin("other/3"));
        CallRinger.Report r = report(session, true);
        assertFalse(r.ok);
        assertFalse(r.ended);
        assertFalse(CallInvitations.get().known(CallInvitations.Key.of(CALL, session)));
    }
}
