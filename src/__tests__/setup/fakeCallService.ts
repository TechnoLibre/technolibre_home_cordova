/**
 * A call service for the call screens' mounted tests: the reads the screens
 * use over plain fields, the requests as spies. `set` changes the snapshot
 * and tells the screens, as app.ts relays CallService.onChange.
 */
import { vi } from "vitest";

import { Events } from "../../constants/events";
import type { CallEndpoint } from "../../plugins/callPlugin";
import { IDLE, type CallSnapshot } from "../../services/chat/call/callMachine";
import type { PeerStats } from "../../services/chat/call/callMesh";
import type { RtcSession } from "../../services/chat/call/callProtocol";
import type { BusyInvite, CallService } from "../../services/chat/call/callService";

export interface FakeCalls {
    snapshot: CallSnapshot;
    endpoints: CallEndpoint[];
    endpoint: string | null;
    /** The rtc sessions of each channel, by "<configId>/<channelId>". */
    rosters: Map<string, RtcSession[]>;
    busy: BusyInvite | null;
    ice: RTCIceServer[] | null;
    stats: Map<number, PeerStats>;
    start: ReturnType<typeof vi.fn>;
    answer: ReturnType<typeof vi.fn>;
    decline: ReturnType<typeof vi.fn>;
    hangup: ReturnType<typeof vi.fn>;
    setMuted: ReturnType<typeof vi.fn>;
    requestEndpoint: ReturnType<typeof vi.fn>;
    peerStats: ReturnType<typeof vi.fn>;
    roster(configId: string, channelId: number): { sessionIds: number[]; invitingSessionId: number | null };
    sessions(configId: string, channelId: number): RtcSession[];
    busyInvite(): BusyInvite | null;
    iceServersInUse(): RTCIceServer[] | null;
}

/** A snapshot of a call in `configId`/`channelId`, IDLE's fields under `p`. */
export function callSnap(p: Partial<CallSnapshot> = {}): CallSnapshot {
    return { ...IDLE, remoteIds: [], configId: "a", channelId: 5, channelType: "chat", name: "Alice Roy", ...p };
}

export function fakeCalls(snapshot: CallSnapshot = { ...IDLE, remoteIds: [] }): FakeCalls {
    const fake: FakeCalls = {
        snapshot,
        endpoints: [],
        endpoint: null,
        rosters: new Map(),
        busy: null,
        ice: null,
        stats: new Map(),
        start: vi.fn(async () => {}),
        answer: vi.fn(async () => {}),
        decline: vi.fn(async () => {}),
        hangup: vi.fn(async () => {}),
        setMuted: vi.fn(),
        requestEndpoint: vi.fn(),
        peerStats: vi.fn(async () => fake.stats),
        roster(configId, channelId) {
            const list = fake.rosters.get(`${configId}/${channelId}`) ?? [];
            return { sessionIds: list.map((s) => s.sessionId), invitingSessionId: null };
        },
        sessions(configId, channelId) {
            return fake.rosters.get(`${configId}/${channelId}`) ?? [];
        },
        busyInvite: () => fake.busy,
        iceServersInUse: () => fake.ice,
    };
    return fake;
}

/** The fake as the screens type it. */
export const asService = (f: FakeCalls): CallService => f as unknown as CallService;

/** Changes the snapshot under `p` and tells the screens through `bus`. */
export function setCall(f: FakeCalls, bus: { trigger(name: string, detail?: unknown): void }, p: Partial<CallSnapshot>): void {
    f.snapshot = { ...f.snapshot, ...p };
    bus.trigger(Events.CALL_CHANGED);
}

/** An rtc session of the roster. */
export function rtcSession(sessionId: number, name: string, p: Partial<RtcSession> = {}): RtcSession {
    return { sessionId, memberId: sessionId + 100, partnerId: sessionId + 200, name, ...p };
}
