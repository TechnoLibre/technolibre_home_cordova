package ca.erplibre.home.call;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

public class CallRingerTest {

    private static final String CALL = "https://example.com|ana|db/7";

    /** The backend of the tests: records each request; end forgets the call as the real backends do. */
    private static final class FakeBackend implements CallBackend {
        final List<String> log = new ArrayList<>();
        boolean refuse;

        @Override public boolean startOutgoing(String callId) { log.add("outgoing " + callId); return !refuse; }
        @Override public boolean reportIncoming(String callId, boolean silent) {
            log.add("incoming " + callId + " " + silent);
            return !refuse;
        }
        @Override public void setState(String callId, String state, boolean micLive) { log.add("state " + state); }
        @Override public void setMuted(String callId, boolean muted) { log.add("muted " + muted); }
        @Override public boolean requestEndpoint(String callId, String endpointId) { return false; }
        @Override public void end(String callId, String cause) {
            log.add("end " + callId + " " + cause);
            CallSession.drop(callId);
            CallRegistry.get().end(callId);
        }
    }

    /** Channels, backend and delayed posts of the tests; a post is kept until run() is called. */
    private static final class FakePlatform implements CallRinger.Platform {
        final List<String> log = new ArrayList<>();
        final List<Runnable> posted = new ArrayList<>();
        final List<Long> delays = new ArrayList<>();
        CallBackend backend;
        Object listener;

        @Override public void ensureChannels() { log.add("channels"); }
        @Override public CallBackend backend() { return backend; }
        @Override public void postDelayed(Runnable r, long ms) {
            posted.add(r);
            delays.add(ms);
        }
        @Override public Object listener() { return listener; }

        void runPosted() {
            List<Runnable> now = new ArrayList<>(posted);
            posted.clear();
            for (Runnable r : now) r.run();
        }
    }

    private FakeBackend backend;
    private FakePlatform platform;

    @Before
    public void setUp() {
        backend = new FakeBackend();
        platform = new FakePlatform();
        platform.backend = backend;
        CallRinger.use(platform);
    }

    @After
    public void tearDown() {
        CallRinger.ringTimeout.stop(CallSession.currentId());
        CallSession.drop(CallSession.currentId());
        CallRegistry.get().end(CallRegistry.get().current());
        CallRinger.use(null);
    }

    private static boolean ringNative(String callId) {
        return CallRinger.ring(callId, "Ana", CallLabels.from(null), false,
            "https://example.com", "db", "sid-1", null);
    }

    @Test
    public void aNativeRingWithNoPluginCreatesTheChannelsHoldsTheSessionAndArmsTheRing() {
        assertTrue(ringNative(CALL));
        assertEquals(List.of("channels"), platform.log);
        assertEquals(CALL, CallRegistry.get().current());
        CallSession s = CallSession.current();
        assertNotNull(s);
        assertEquals("Ana", s.name);
        assertTrue(s.incoming);
        assertFalse(s.silent);
        assertNotNull(CallSession.live());
        assertEquals(List.of("incoming " + CALL + " false"), backend.log);
        assertEquals(List.of(CallRingTimeout.RING_MS), platform.delays);
    }

    @Test
    public void aNativeRingNoPageFollowsExpiresAsMissed() {
        ringNative(CALL);
        platform.runPosted();
        assertEquals("end " + CALL + " missed", backend.log.get(backend.log.size() - 1));
        assertNull(CallSession.current());
        assertNull(CallRegistry.get().current());
    }

    @Test
    public void aNativeRingStillExpiresWhileALaterPageListens() {
        ringNative(CALL);
        platform.listener = new Object();
        platform.runPosted();
        assertEquals("end " + CALL + " missed", backend.log.get(backend.log.size() - 1));
    }

    @Test
    public void aRingThePageOwnsIsLeftToThatPageWhileItListens() {
        Object page = new Object();
        assertTrue(CallRinger.ring(CALL, "Ana", CallLabels.from(null), false, null, null, null, page));
        platform.listener = page;
        platform.runPosted();
        assertEquals(List.of("incoming " + CALL + " false"), backend.log);
        assertEquals(CALL, CallSession.currentId());
    }

    @Test
    public void aSilentRingIsReportedSilent() {
        assertTrue(CallRinger.ring(CALL, "Ana", CallLabels.from(null), true, null, null, null, null));
        assertTrue(CallSession.current().silent);
        assertEquals(List.of("incoming " + CALL + " true"), backend.log);
    }

    @Test
    public void aStateThePageSetsStopsTheNativeRing() {
        ringNative(CALL);
        CallRinger.ringTimeout.stop(CALL);
        platform.runPosted();
        assertEquals(List.of("incoming " + CALL + " false"), backend.log);
    }

    @Test
    public void aRefusedRingRollsBackTheLineAndArmsNothing() {
        backend.refuse = true;
        assertFalse(ringNative(CALL));
        assertNull(CallRegistry.get().current());
        assertNull(CallSession.current());
        assertTrue(platform.posted.isEmpty());
    }

    @Test
    public void aRingOnABusyLineLeavesTheLiveCall() {
        assertTrue(CallRegistry.get().begin("other/3"));
        CallSession.hold("other/3", "Bo", CallLabels.from(null), false, false, null, null, null);
        assertFalse(ringNative(CALL));
        assertEquals("other/3", CallRegistry.get().current());
        assertEquals("other/3", CallSession.currentId());
        assertTrue(backend.log.isEmpty());
        assertTrue(platform.posted.isEmpty());
    }

    @Test
    public void withoutABackendNothingRings() {
        platform.backend = null;
        assertFalse(ringNative(CALL));
        assertNull(CallRegistry.get().current());
    }

    @Test
    public void withoutAPlatformNothingRings() {
        CallRinger.use(null);
        assertFalse(ringNative(CALL));
        assertNull(CallRegistry.get().current());
    }

    @Test
    public void aNativeRingReadAtOrBelowTheLoadsBusIdEndsCancelled() {
        String call = "https://example.com|ana|db/21";
        assertTrue(ringNative(call));
        CallInvitations.get().ringing(CallInvitations.Key.of(call, 4), CallInvitations.Owner.NATIVE, 130);
        // Newer than the page's load: left to the page's bus replay
        assertFalse(CallRinger.endNativeRing(call, 129));
        assertEquals(call, CallSession.currentId());
        assertTrue(CallRinger.endNativeRing(call, 130));
        assertEquals("end " + call + " cancelled", backend.log.get(backend.log.size() - 1));
        assertNull(CallSession.current());
        // Its ring timer is stopped: nothing more ends
        int n = backend.log.size();
        platform.runPosted();
        assertEquals(n, backend.log.size());
    }

    @Test
    public void aRingThePageOwnsOrAnAnsweredOneOrAnotherCallIsNotEnded() {
        String call = "https://example.com|ana|db/22";
        assertTrue(ringNative(call));
        CallInvitations.Key k = CallInvitations.Key.of(call, 4);
        CallInvitations.get().ringing(k, CallInvitations.Owner.NATIVE, 100);
        CallInvitations.get().ringing(k, CallInvitations.Owner.PAGE);
        assertFalse(CallRinger.endNativeRing(call, 500));
        CallInvitations.Key k2 = CallInvitations.Key.of(call, 5);
        CallInvitations.get().ringing(k2, CallInvitations.Owner.NATIVE, 100);
        CallInvitations.get().answered(call);
        assertFalse(CallRinger.endNativeRing(call, 500));
        assertFalse(CallRinger.endNativeRing("https://example.com|ana|db/23", 500));
        assertFalse(CallRinger.endNativeRing(null, 500));
        assertEquals(call, CallSession.currentId());
    }
}
