import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { fakeCallNative } from "../__mocks__/callNative";
import type { CallLabels } from "../plugins/callPlugin";
import { CallMediaError } from "../services/chat/call/callMedia";
import type { MeshDeps } from "../services/chat/call/callMesh";
import { RING_MS, WAIT_MS, WITHDRAWN_MS } from "../services/chat/call/callMachine";
import {
    decodeMessage,
    encodeMessage,
    parseRtcStore,
    type P2pMessage,
    type Timers,
} from "../services/chat/call/callProtocol";
import {
    CALL_BUS_TYPES,
    CALL_ROUTES,
    CallService,
    isSilenced,
    PING_MS,
    UPDATE_DEBOUNCE_MS,
    type CallNotice,
} from "../services/chat/call/callService";

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures", "call");

function fixture(name: string): unknown {
    return JSON.parse(readFileSync(resolve(FIXTURES, `${name}.json`), "utf-8"));
}

/** The payload of a captured bus notification. */
function busPayload(name: string): unknown {
    return (fixture(name) as { payload: unknown }).payload;
}

/** The params of join_call the fake route reads. */
type JoinParams = { channel_id: number; check_rtc_session_ids?: number[] };

const CFG = "acct-1";
/** The chat of the invited_add/invited_delete goldens: the callee's member there is 11. */
const CHAT = 5;
const GROUP = 6;
const PUBLIC = 1;
const OTHER_CHAT = 7;
const SELF_MEMBER = 11;
const SELF_PARTNER = 9;
const SELF_SESSION = 40;
const CALLER = 30;

const LABELS: CallLabels = {
    incoming: "Incoming call",
    ongoing: "Call in progress",
    answer: "Answer",
    decline: "Decline",
    hangup: "Hang up",
    mute: "Mute",
    unmute: "Unmute",
    missed: "Missed call",
};

type ChannelRow = { channelType: "chat" | "group" | "channel"; name: string; muteUntilDt: string | null };

const CHANNELS: Record<number, ChannelRow> = {
    [CHAT]: { channelType: "chat", name: "Alice", muteUntilDt: null },
    [GROUP]: { channelType: "group", name: "Team", muteUntilDt: null },
    [PUBLIC]: { channelType: "channel", name: "general", muteUntilDt: null },
    [OTHER_CHAT]: { channelType: "chat", name: "Bob", muteUntilDt: null },
};

/** Timers driven by hand: `tick()` runs what is due, in order. */
function manualTimers() {
    let now = 0;
    let next = 1;
    const due = new Map<number, { at: number; fn: () => void }>();
    const timers: Timers = {
        setTimeout: (fn, ms) => {
            const h = next++;
            due.set(h, { at: now + ms, fn });
            return h;
        },
        clearTimeout: (h) => {
            due.delete(h as number);
        },
        now: () => now,
    };
    function tick(ms: number) {
        const end = now + ms;
        for (;;) {
            const ready = [...due.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at);
            if (!ready.length) break;
            const [h, t] = ready[0];
            due.delete(h);
            now = t.at;
            t.fn();
        }
        now = end;
    }
    return { timers, tick };
}

/** Lets every pending promise and queued op of the service run. */
async function settle(): Promise<void> {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

/** A mesh that records what the service asks of it; `d` lets a test play the peers. */
class FakeMesh {
    offers: { ids: number[]; sequence: number }[] = [];
    signals: { sender: number; m: P2pMessage }[] = [];
    removed: number[] = [];
    infos = 0;
    audio: (MediaStreamTrack | null)[] = [];
    closed = false;

    constructor(readonly d: Omit<MeshDeps, "createPc">) {}

    offerTo(ids: number[], sequence: number): void {
        this.offers.push({ ids, sequence });
    }

    async onSignal(sender: number, m: P2pMessage): Promise<void> {
        this.signals.push({ sender, m });
    }

    remove(id: number): void {
        this.removed.push(id);
    }

    async replaceAudio(t: MediaStreamTrack | null): Promise<void> {
        this.audio.push(t);
    }

    sendInfo(): void {
        this.infos++;
    }

    async stats() {
        return new Map();
    }

    close(): void {
        this.closed = true;
    }
}

/** A microphone that records its calls; `gate` holds getUserMedia, `fail` makes it throw. */
class FakeMedia {
    starts = 0;
    stops = 0;
    muted: boolean[] = [];
    held: boolean[] = [];
    attached: number[] = [];
    detached: number[] = [];
    fail: "denied" | "unavailable" | null = null;
    gate: Promise<void> | null = null;
    onTalking: ((t: boolean) => void) | null = null;
    readonly track = { kind: "audio", id: "mic" } as unknown as MediaStreamTrack;

    async startAudio(): Promise<MediaStreamTrack> {
        this.starts++;
        if (this.gate) await this.gate;
        if (this.fail) throw new CallMediaError(this.fail);
        return this.track;
    }

    setMuted(m: boolean): void {
        this.muted.push(m);
    }

    setHeld(h: boolean): void {
        this.held.push(h);
    }

    attachRemote(id: number): void {
        this.attached.push(id);
    }

    detachRemote(id: number): void {
        this.detached.push(id);
    }

    stop(): void {
        this.stops++;
    }
}

interface SetupOptions {
    mic?: boolean;
    alwaysRing?: boolean;
    quiet?: { on: boolean; from: number; to: number };
    globalMute?: string | null;
    channels?: Record<number, ChannelRow>;
    now?: Date;
}

/**
 * A join_call answer as Odoo gives it: the own session plus `others` added,
 * the checked sessions no longer there deleted, no ICE row.
 */
function joinResult(channelId: number, others: number[], o: { serverInfo?: unknown; check?: number[] } = {}) {
    const gone = (o.check ?? []).filter((id) => !others.includes(id));
    return {
        Rtc: { iceServers: false, selfSession: SELF_SESSION, serverInfo: o.serverInfo ?? null },
        "discuss.channel": [{ id: channelId, rtcSessions: [["ADD", [...others, SELF_SESSION]], ["DELETE", gone]] }],
    };
}

/** A Store result naming a channel's sessions; `partners` names the partner of a session. */
function sessionsStore(channelId: number, ids: number[], partners: Record<number, number> = {}) {
    return {
        "discuss.channel": [{ id: channelId, rtcSessions: [["ADD", ids]] }],
        "discuss.channel.rtc.session": ids.map((id) => ({ id, channelMember: 100 + id })),
        "discuss.channel.member": ids.map((id) => ({
            id: 100 + id,
            persona: { id: partners[id] ?? 200 + id, type: "partner" },
        })),
        "res.partner": ids.map((id) => ({ id: partners[id] ?? 200 + id, name: `Person ${id}` })),
    };
}

/** A Store delta adding sessions to a channel. */
function sessionsAdd(channelId: number, ids: number[], partners: Record<number, number> = {}) {
    return parseRtcStore(sessionsStore(channelId, ids, partners));
}

function sessionsDelete(channelId: number, ids: number[]) {
    return parseRtcStore({ "discuss.channel": [{ id: channelId, rtcSessions: [["DELETE", ids]] }] });
}

function inviting(channelId: number, sessionId: number) {
    return parseRtcStore({
        "discuss.channel": [{ id: channelId, rtcInvitingSession: sessionId }],
        "discuss.channel.rtc.session": [{ id: sessionId, channelMember: 100 + sessionId }],
        "discuss.channel.member": [{ id: 100 + sessionId, persona: { id: 200 + sessionId, type: "partner" } }],
        "res.partner": [{ id: 200 + sessionId, name: "Alice" }],
    });
}

function invitingCleared(channelId: number) {
    return parseRtcStore({ "discuss.channel": [{ id: channelId, rtcInvitingSession: false }] });
}

function setup(o: SetupOptions = {}) {
    const clock = manualTimers();
    const native = fakeCallNative();
    const media = new FakeMedia();
    const meshes: FakeMesh[] = [];
    const rpc: { configId: string; path: string; params: Record<string, unknown> }[] = [];
    const gates = new Map<string, Promise<void>>();
    const results = new Map<string, (params: JoinParams) => unknown>();
    const notices: CallNotice[] = [];
    const ended: string[] = [];
    const settings = { alwaysRingCalls: o.alwaysRing ?? false };
    const channels = { ...CHANNELS, ...o.channels };
    let mic = o.mic ?? true;
    results.set(CALL_ROUTES.join_call, (p) => joinResult(p.channel_id, [], { check: p.check_rtc_session_ids }));
    const service = new CallService({
        route: async (configId, path, params) => {
            rpc.push({ configId, path, params: params as Record<string, unknown> });
            const gate = gates.get(path);
            if (gate) {
                gates.delete(path);
                await gate;
            }
            const answer = results.get(path);
            return answer ? answer(params as JoinParams) : {};
        },
        native,
        media: () => media,
        mesh: (d) => {
            const m = new FakeMesh(d);
            meshes.push(m);
            return m;
        },
        microphone: async () => mic,
        channel: async (_configId, channelId) => channels[channelId] ?? null,
        selfMemberId: async () => SELF_MEMBER,
        selfPartnerId: async () => SELF_PARTNER,
        globalMute: async () => o.globalMute ?? null,
        quiet: async () => o.quiet ?? { on: false, from: 0, to: 0 },
        session: async () => ({ odooUrl: "https://odoo.example.com", database: "demo", sessionId: "s1" }),
        settings: () => settings,
        labels: () => LABELS,
        now: () => o.now ?? new Date(2026, 5, 1, 12, 0),
        timers: clock.timers,
        log: () => undefined,
    });
    service.onNotice = (n) => notices.push(n);
    service.addEndedListener((configId) => ended.push(configId));

    /** Holds the next call of `path` until the returned function runs. */
    function hold(path: string): () => void {
        let release!: () => void;
        gates.set(path, new Promise<void>((r) => (release = r)));
        return () => release();
    }
    /** The last path segment of every route called, in order. */
    const routes = () => rpc.map((r) => r.path.split("/").pop());
    const callsOf = (path: string) => rpc.filter((r) => r.path === path).map((r) => r.params);
    const nativeOps = () => native.calls.map((c) => c.method);
    const mesh = () => meshes[meshes.length - 1];

    /** Rings an invitation of `channelId` from the session CALLER, already in the channel. */
    async function ring(channelId = CHAT) {
        service.onStoreRtc(CFG, sessionsAdd(channelId, [CALLER]));
        service.onStoreRtc(CFG, inviting(channelId, CALLER));
        await settle();
    }

    /** Starts a call in `channelId`, join_call answering `others` beside the own session. */
    async function startIn(channelId: number, others: number[] = []) {
        results.set(CALL_ROUTES.join_call, (p) => joinResult(p.channel_id, others, { check: p.check_rtc_session_ids }));
        void service.start(CFG, channelId);
        await settle();
    }

    return {
        service,
        native,
        media,
        meshes,
        mesh,
        rpc,
        routes,
        callsOf,
        nativeOps,
        results,
        notices,
        ended,
        settings,
        hold,
        ring,
        startIn,
        tick: async (ms: number) => {
            clock.tick(ms);
            await settle();
        },
        setMic: (v: boolean) => (mic = v),
    };
}

describe("isSilenced", () => {
    const base = {
        muteUntilDt: null,
        globalMuteUntil: null,
        now: new Date(2026, 5, 1, 12, 0),
        quiet: { on: false, from: 0, to: 0 },
        alwaysRing: false,
    };

    it("quiet hours crossing midnight", () => {
        const quiet = { on: true, from: 1380, to: 420 };
        expect(isSilenced({ ...base, quiet, now: new Date(2026, 5, 1, 1, 0) })).toBe(true);
        expect(isSilenced({ ...base, quiet, now: new Date(2026, 5, 1, 12, 0) })).toBe(false);
        expect(isSilenced({ ...base, quiet, now: new Date(2026, 5, 1, 23, 0) })).toBe(true);
        expect(isSilenced({ ...base, quiet, now: new Date(2026, 5, 1, 7, 0) })).toBe(false);
    });

    it("quiet hours off or with equal bounds never silence", () => {
        expect(isSilenced({ ...base, quiet: { on: false, from: 0, to: 1439 } })).toBe(false);
        expect(isSilenced({ ...base, quiet: { on: true, from: 600, to: 600 } })).toBe(false);
    });

    it("a conversation or the account muted ahead of now silences; a past mute does not", () => {
        expect(isSilenced({ ...base, muteUntilDt: "9999-12-31 23:59:59" })).toBe(true);
        expect(isSilenced({ ...base, globalMuteUntil: "9999-12-31 23:59:59" })).toBe(true);
        expect(isSilenced({ ...base, muteUntilDt: "2000-01-01 00:00:00" })).toBe(false);
    });

    it("alwaysRing overrides every silencing", () => {
        expect(isSilenced({
            ...base,
            muteUntilDt: "9999-12-31 23:59:59",
            globalMuteUntil: "9999-12-31 23:59:59",
            quiet: { on: true, from: 0, to: 1439 },
            alwaysRing: true,
        })).toBe(false);
    });
});

describe("CallService", () => {
    it("exports the four rtc session bus types", () => {
        expect([...CALL_BUS_TYPES]).toEqual([
            "discuss.channel.rtc.session/peer_notification",
            "discuss.channel.rtc.session/update_and_broadcast",
            "discuss.channel.rtc.session/ended",
            "discuss.channel.rtc.session/sfu_hot_swap",
        ]);
    });

    it("denied microphone sends no rpc and places no native call", async () => {
        const h = setup({ mic: false });
        await h.startIn(CHAT);
        expect(h.rpc).toEqual([]);
        expect(h.native.callsOf("startOutgoing")).toEqual([]);
        expect(h.native.callsOf("reportIncoming")).toEqual([]);
        expect(h.notices.map((n) => n.what)).toEqual(["mic_denied"]);
        expect(h.service.snapshot.phase).toBe("idle");
        expect(h.service.snapshot.cause).toBe("error");
    });

    it("a microphone refused by getUserMedia ends the same way", async () => {
        const h = setup();
        h.media.fail = "denied";
        await h.startIn(CHAT);
        expect(h.rpc).toEqual([]);
        expect(h.native.callsOf("startOutgoing")).toEqual([]);
        expect(h.notices.map((n) => n.what)).toEqual(["mic_denied"]);
    });

    it("outgoing in a chat: join_call, native startOutgoing then setState dialing, waiting; remote ADD → connecting → active on peerUp", async () => {
        const h = setup();
        await h.startIn(CHAT);
        expect(h.callsOf(CALL_ROUTES.join_call)).toEqual([
            { channel_id: CHAT, check_rtc_session_ids: [], camera: false },
        ]);
        expect(h.native.callsOf("startOutgoing")).toEqual([{
            callId: `${CFG}/${CHAT}`,
            name: "Alice",
            labels: LABELS,
            session: { odooUrl: "https://odoo.example.com", database: "demo", sessionId: "s1" },
        }]);
        expect(h.nativeOps()).toEqual(["startOutgoing", "setState"]);
        expect(h.native.callsOf("setState")).toEqual([{ callId: `${CFG}/${CHAT}`, state: "dialing", micLive: true }]);
        expect(h.service.snapshot.phase).toBe("waiting");
        expect(h.service.snapshot.selfSessionId).toBe(SELF_SESSION);
        expect(h.mesh().d.selfId).toBe(SELF_SESSION);
        expect(h.mesh().offers).toEqual([]);

        h.service.onStoreRtc(CFG, sessionsAdd(CHAT, [41]));
        await settle();
        expect(h.service.snapshot.phase).toBe("connecting");
        expect(h.native.callsOf("setState").at(-1)).toEqual({ callId: `${CFG}/${CHAT}`, state: "connecting", micLive: true });
        // The arrival offers to the app: no offer back.
        expect(h.mesh().offers).toEqual([]);

        h.mesh().d.onPeerState(41, "up");
        await settle();
        expect(h.service.snapshot.phase).toBe("active");
        expect(h.native.callsOf("setState").at(-1)).toEqual({ callId: `${CFG}/${CHAT}`, state: "active", micLive: true });
    });

    it("the joiner offers to the sessions join_call gives, with one sequence", async () => {
        const h = setup();
        await h.startIn(GROUP, [41, 42]);
        expect(h.mesh().offers).toEqual([{ ids: [41, 42], sequence: 1 }]);
        expect(h.service.snapshot.phase).toBe("connecting");
    });

    it("a joined call's peer messages go out batched through notify_call_members", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        const m: P2pMessage = { event: "offer", channelId: GROUP, payload: { sdp: "x", sequence: 1 } };
        h.mesh().d.send([41], m);
        await h.tick(100);
        expect(h.callsOf(CALL_ROUTES.notify)).toEqual([
            { peer_notifications: [[SELF_SESSION, [41], encodeMessage(m)]] },
        ]);
    });

    it("invitation from an unknown inviting session is ignored", async () => {
        const h = setup();
        h.service.onStoreRtc(CFG, inviting(CHAT, CALLER));
        await settle();
        expect(h.service.snapshot.phase).toBe("idle");
        expect(h.native.calls).toEqual([]);
    });

    it("an invitation of a session in the channel rings, named after the caller", async () => {
        const h = setup();
        await h.ring();
        expect(h.service.snapshot.phase).toBe("ringing");
        expect(h.native.callsOf("reportIncoming")).toEqual([{
            callId: `${CFG}/${CHAT}`,
            name: "Alice",
            silent: false,
            labels: LABELS,
            session: { odooUrl: "https://odoo.example.com", database: "demo", sessionId: "s1" },
        }]);
        expect(h.service.snapshot.selfMemberId).toBe(SELF_MEMBER);
    });

    it("load hands the ringing state of /mail/data to the service", async () => {
        const h = setup();
        h.service.onStoreRtc(CFG, parseRtcStore(fixture("mail_data_ringing")));
        await settle();
        expect(h.service.snapshot.phase).toBe("ringing");
        expect(h.service.snapshot.channelId).toBe(CHAT);
        expect(h.service.roster(CFG, CHAT)).toEqual({ sessionIds: [6], invitingSessionId: 6 });
    });

    it("answering an invitation asks the mic, tells Telecom, joins and offers to the caller", async () => {
        const h = setup();
        await h.ring();
        h.results.set(CALL_ROUTES.join_call, (p) => joinResult(p.channel_id, [CALLER], { check: p.check_rtc_session_ids }));
        await h.service.answer();
        await settle();
        expect(h.media.starts).toBe(1);
        expect(h.callsOf(CALL_ROUTES.join_call)).toEqual([
            { channel_id: CHAT, check_rtc_session_ids: [CALLER], camera: false },
        ]);
        expect(h.native.callsOf("setState")).toEqual([{ callId: `${CFG}/${CHAT}`, state: "connecting", micLive: true }]);
        expect(h.mesh().offers).toEqual([{ ids: [CALLER], sequence: 1 }]);
        expect(h.service.snapshot.phase).toBe("connecting");
    });

    it("a decline cancels the own invitation only and never sends leave_call", async () => {
        const h = setup();
        await h.ring();
        await h.service.decline();
        await settle();
        expect(h.routes()).toEqual(["cancel_call_invitation"]);
        expect(h.callsOf(CALL_ROUTES.cancel_call_invitation)).toEqual([{ channel_id: CHAT, member_ids: [SELF_MEMBER] }]);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${CHAT}`, cause: "rejected" }]);
        expect(h.service.snapshot.cause).toBe("rejected");
    });

    it("every ended listener hears the end, one that throws included, until removed", async () => {
        const h = setup();
        const second: string[] = [];
        h.service.addEndedListener(() => {
            throw new Error("listener failed");
        });
        const remove = h.service.addEndedListener((configId) => second.push(configId));
        await h.ring();
        await h.service.decline();
        await settle();
        expect(h.ended).toEqual([CFG]);
        expect(second).toEqual([CFG]);
        remove();
        await h.ring();
        await h.service.decline();
        await settle();
        expect(h.ended).toEqual([CFG, CFG]);
        expect(second).toEqual([CFG]);
    });

    it("callee declines in a chat → no_answer: cancel then leave", async () => {
        const h = setup();
        await h.startIn(CHAT);
        h.service.onStoreRtc(CFG, parseRtcStore(busPayload("record_insert_invited_add")));
        h.service.onStoreRtc(CFG, parseRtcStore(busPayload("record_insert_invited_delete")));
        await settle();
        expect(h.service.snapshot.phase).toBe("waiting");
        await h.tick(WITHDRAWN_MS);
        expect(h.routes()).toEqual(["join_call", "cancel_call_invitation", "leave_call"]);
        expect(h.callsOf(CALL_ROUTES.cancel_call_invitation)).toEqual([{ channel_id: CHAT }]);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${CHAT}`, cause: "no_answer" }]);
        expect(h.ended).toEqual([CFG]);
    });

    it("the same withdrawal in a group leaves the call waiting", async () => {
        const h = setup();
        await h.startIn(GROUP);
        const add = parseRtcStore(busPayload("record_insert_invited_add"));
        const del = parseRtcStore(busPayload("record_insert_invited_delete"));
        add.channels[0].channelId = GROUP;
        del.channels[0].channelId = GROUP;
        h.service.onStoreRtc(CFG, add);
        h.service.onStoreRtc(CFG, del);
        await h.tick(WITHDRAWN_MS);
        expect(h.service.snapshot.phase).toBe("waiting");
        expect(h.routes()).toEqual(["join_call"]);
    });

    it("callee answers in a chat: withdrawal then its session → connecting, no cancel", async () => {
        const h = setup();
        await h.startIn(CHAT);
        h.service.onStoreRtc(CFG, parseRtcStore(busPayload("record_insert_invited_add")));
        h.service.onStoreRtc(CFG, parseRtcStore(busPayload("record_insert_invited_delete")));
        await h.tick(WITHDRAWN_MS - 500);
        h.service.onStoreRtc(CFG, sessionsAdd(CHAT, [41]));
        await h.tick(WITHDRAWN_MS);
        expect(h.service.snapshot.phase).toBe("connecting");
        expect(h.routes()).toEqual(["join_call"]);
    });

    it("invitation in a public channel never rings", async () => {
        const h = setup();
        await h.ring(PUBLIC);
        expect(h.service.snapshot.phase).toBe("idle");
        expect(h.native.calls).toEqual([]);
    });

    it("muted conversation rings silently; alwaysRingCalls rings it", async () => {
        const muted = { [CHAT]: { channelType: "chat" as const, name: "Alice", muteUntilDt: "9999-12-31 23:59:59" } };
        const h = setup({ channels: muted });
        await h.ring();
        expect(h.native.callsOf("reportIncoming")).toMatchObject([{ silent: true }]);
        expect(h.service.snapshot.silent).toBe(true);

        const loud = setup({ channels: muted, alwaysRing: true });
        await loud.ring();
        expect(loud.native.callsOf("reportIncoming")).toMatchObject([{ silent: false }]);
    });

    it("an account mute or quiet hours ring silently", async () => {
        const account = setup({ globalMute: "9999-12-31 23:59:59" });
        await account.ring();
        expect(account.native.callsOf("reportIncoming")).toMatchObject([{ silent: true }]);

        const night = setup({ quiet: { on: true, from: 1380, to: 420 }, now: new Date(2026, 5, 1, 1, 0) });
        await night.ring();
        expect(night.native.callsOf("reportIncoming")).toMatchObject([{ silent: true }]);
    });

    it("peer_notification from an unknown sender is dropped", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        const offer = encodeMessage({ event: "offer", channelId: GROUP, payload: { sdp: "x", sequence: 1 } });
        h.service.onBus(CFG, CALL_BUS_TYPES[0], { sender: 99, notifications: [offer] });
        h.service.onBus("other-account", CALL_BUS_TYPES[0], { sender: 41, notifications: [offer] });
        await settle();
        expect(h.mesh().signals).toEqual([]);
        h.service.onBus(CFG, CALL_BUS_TYPES[0], { sender: 41, notifications: [offer] });
        await settle();
        expect(h.mesh().signals).toEqual([{ sender: 41, m: decodeMessage(offer, GROUP) }]);
    });

    it("ping every 30 s with check ids; DELETE in the answer removes the peer", async () => {
        const h = setup();
        await h.startIn(GROUP, [41, 42]);
        h.results.set(CALL_ROUTES.ping, () => ({
            "discuss.channel": [{ id: GROUP, rtcSessions: [["DELETE", [42]]] }],
        }));
        await h.tick(PING_MS - 1);
        expect(h.callsOf(CALL_ROUTES.ping)).toEqual([]);
        await h.tick(1);
        expect(h.callsOf(CALL_ROUTES.ping)).toEqual([
            { channel_id: GROUP, rtc_session_id: SELF_SESSION, check_rtc_session_ids: [41, 42, SELF_SESSION] },
        ]);
        expect(h.mesh().removed).toEqual([42]);
        expect(h.service.snapshot.remoteIds).toEqual([41]);
        await h.tick(PING_MS);
        expect(h.callsOf(CALL_ROUTES.ping)).toHaveLength(2);
    });

    it("mute sends info at once and one update_and_broadcast after 3 s for three toggles", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        h.service.setMuted(true);
        await settle();
        h.service.setMuted(false);
        await settle();
        h.service.setMuted(true);
        await settle();
        expect(h.mesh().infos).toBe(3);
        expect(h.mesh().d.local()).toMatchObject({ muted: true });
        expect(h.media.muted).toEqual([true, false, true]);
        expect(h.native.callsOf("setMuted")).toEqual([
            { callId: `${CFG}/${GROUP}`, muted: true },
            { callId: `${CFG}/${GROUP}`, muted: false },
            { callId: `${CFG}/${GROUP}`, muted: true },
        ]);
        await h.tick(UPDATE_DEBOUNCE_MS - 1);
        expect(h.callsOf(CALL_ROUTES.update_and_broadcast)).toEqual([]);
        await h.tick(1);
        expect(h.callsOf(CALL_ROUTES.update_and_broadcast)).toEqual([
            { session_id: SELF_SESSION, values: { is_muted: true, is_deaf: false } },
        ]);
    });

    it("the data channel's info leaves out mute and deaf until they are set", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        expect(h.mesh().d.local()).toEqual({ muted: undefined, deaf: undefined, talking: false, cameraOn: false });
    });

    it("serverInfo on join leaves with the sfu notice", async () => {
        const h = setup();
        h.results.set(CALL_ROUTES.join_call, (p) => joinResult(p.channel_id, [41], { serverInfo: { url: "x" } }));
        void h.service.start(CFG, GROUP);
        await settle();
        expect(h.routes()).toEqual(["join_call", "leave_call"]);
        expect(h.notices.map((n) => n.what)).toEqual(["sfu"]);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${GROUP}`, cause: "sfu_unsupported" }]);
    });

    it("sfu_hot_swap during a call leaves with the sfu notice", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        h.service.onBus(CFG, CALL_BUS_TYPES[3], {});
        await settle();
        expect(h.routes()).toEqual(["join_call", "leave_call"]);
        expect(h.notices.map((n) => n.what)).toEqual(["sfu"]);
    });

    it("native hangup event ends local with leave_call", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        h.native.emit({ callId: `${CFG}/${GROUP}`, type: "hangup" });
        await settle();
        expect(h.routes()).toEqual(["join_call", "leave_call"]);
        expect(h.callsOf(CALL_ROUTES.leave_call)).toEqual([{ channel_id: GROUP }]);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${GROUP}`, cause: "local" }]);
        expect(h.mesh().closed).toBe(true);
        expect(h.media.stops).toBe(1);
    });

    it("a native hangup with cause busy ends the call busy", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        h.native.emit({ callId: `${CFG}/${GROUP}`, type: "hangup", cause: "busy" });
        await settle();
        expect(h.service.snapshot.cause).toBe("busy");
        expect(h.routes()).toEqual(["join_call", "leave_call"]);
    });

    it("Telecom refusing the outgoing call sends no join_call", async () => {
        const h = setup();
        h.native.ok = false;
        await h.startIn(CHAT);
        expect(h.rpc).toEqual([]);
        expect(h.service.snapshot.cause).toBe("busy");
    });

    it("native events of another call are ignored", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        h.native.emit({ callId: `${CFG}/${CHAT}`, type: "hangup" });
        h.native.emit({ callId: `other/${GROUP}`, type: "reject" });
        await settle();
        expect(h.routes()).toEqual(["join_call"]);
        expect(h.service.snapshot.phase).toBe("connecting");
    });

    it("own session ended → kicked notice, no leave_call", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        h.service.onBus(CFG, CALL_BUS_TYPES[2], { sessionId: SELF_SESSION });
        await settle();
        expect(h.routes()).toEqual(["join_call"]);
        expect(h.notices.map((n) => n.what)).toEqual(["kicked"]);
        expect(h.service.snapshot.cause).toBe("kicked");
    });

    it("a second start while a call is live is refused", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        await h.service.start(CFG, CHAT);
        await settle();
        expect(h.callsOf(CALL_ROUTES.join_call)).toHaveLength(1);
        expect(h.native.callsOf("startOutgoing")).toHaveLength(1);
        expect(h.service.snapshot.channelId).toBe(GROUP);
    });

    it("a start refused while an invitation rings leaves the next start free", async () => {
        const h = setup();
        await h.ring();
        await h.service.start(CFG, GROUP);
        await settle();
        expect(h.rpc).toEqual([]);
        await h.tick(RING_MS);
        expect(h.service.snapshot.cause).toBe("missed");
        await h.startIn(GROUP, [41]);
        expect(h.callsOf(CALL_ROUTES.join_call)).toMatchObject([{ channel_id: GROUP }]);
    });

    it("answering a busy invitation hangs up the current call, then joins the other channel", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        await h.ring(OTHER_CHAT);
        expect(h.notices.map((n) => n.what)).toEqual(["busy_invite"]);
        expect(h.notices[0]).toMatchObject({ name: "Alice", channel: "Bob" });
        expect(h.service.busyInvite()).toMatchObject({ configId: CFG, channelId: OTHER_CHAT });
        h.results.set(CALL_ROUTES.join_call, (p) => joinResult(p.channel_id, [CALLER], { check: p.check_rtc_session_ids }));
        await h.service.answer();
        await settle();
        expect(h.routes()).toEqual(["join_call", "leave_call", "join_call"]);
        expect(h.callsOf(CALL_ROUTES.join_call)[1]).toMatchObject({ channel_id: OTHER_CHAT });
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${GROUP}`, cause: "local" }]);
        expect(h.service.snapshot).toMatchObject({ phase: "connecting", channelId: OTHER_CHAT });
        expect(h.service.busyInvite()).toBeNull();
    });

    it("declining a busy invitation cancels it and keeps the current call", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        await h.ring(OTHER_CHAT);
        await h.service.decline();
        await settle();
        expect(h.callsOf(CALL_ROUTES.cancel_call_invitation)).toEqual([
            { channel_id: OTHER_CHAT, member_ids: [SELF_MEMBER] },
        ]);
        expect(h.service.snapshot.channelId).toBe(GROUP);
        expect(h.service.busyInvite()).toBeNull();
    });

    it("hangup during join_call runs after it and leaves", async () => {
        const h = setup();
        const release = h.hold(CALL_ROUTES.join_call);
        void h.service.start(CFG, GROUP);
        await settle();
        expect(h.routes()).toEqual(["join_call"]);
        void h.service.hangup();
        await settle();
        expect(h.routes()).toEqual(["join_call"]);
        expect(h.native.callsOf("end")).toEqual([]);
        release();
        await settle();
        expect(h.routes()).toEqual(["join_call", "leave_call"]);
        expect(h.media.stops).toBe(1);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${GROUP}`, cause: "local" }]);
        expect(h.service.snapshot.phase).toBe("idle");
    });

    it("hangup while the microphone is asked sends no join_call", async () => {
        const h = setup();
        let open!: () => void;
        h.media.gate = new Promise<void>((r) => (open = r));
        void h.service.start(CFG, GROUP);
        await settle();
        void h.service.hangup();
        open();
        await settle();
        expect(h.rpc).toEqual([]);
        expect(h.media.stops).toBe(1);
        expect(h.service.snapshot.phase).toBe("idle");
    });

    it("a second start of the same call during its join sends one join_call", async () => {
        const h = setup();
        const release = h.hold(CALL_ROUTES.join_call);
        const first = h.service.start(CFG, GROUP);
        await settle();
        const second = h.service.start(CFG, GROUP);
        release();
        await Promise.all([first, second]);
        await settle();
        expect(h.callsOf(CALL_ROUTES.join_call)).toHaveLength(1);
        expect(h.media.starts).toBe(1);
        expect(h.native.callsOf("startOutgoing")).toHaveLength(1);
    });

    it("own leave's ended echo does not cancel a queued join", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        const release = h.hold(CALL_ROUTES.leave_call);
        void h.service.hangup();
        h.results.set(CALL_ROUTES.join_call, (p) => joinResult(p.channel_id, [41], { check: p.check_rtc_session_ids }));
        void h.service.start(CFG, GROUP);
        await settle();
        expect(h.routes()).toEqual(["join_call", "leave_call"]);
        h.service.onBus(CFG, CALL_BUS_TYPES[2], { sessionId: SELF_SESSION });
        release();
        await settle();
        expect(h.routes()).toEqual(["join_call", "leave_call", "join_call"]);
        expect(h.notices.map((n) => n.what)).toEqual([]);
        expect(h.service.snapshot.phase).toBe("connecting");
    });

    it("answer then decline in the same tick ends rejected: cancel and native end, no join_call", async () => {
        const h = setup();
        await h.ring();
        void h.service.answer();
        void h.service.decline();
        await settle();
        expect(h.routes()).toEqual(["cancel_call_invitation"]);
        expect(h.callsOf(CALL_ROUTES.cancel_call_invitation)).toEqual([{ channel_id: CHAT, member_ids: [SELF_MEMBER] }]);
        expect(h.media.starts).toBe(0);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${CHAT}`, cause: "rejected" }]);
        expect(h.service.snapshot).toMatchObject({ phase: "idle", cause: "rejected" });
        await h.tick(RING_MS);
        expect(h.service.snapshot.phase).toBe("idle");
        expect(h.notices.map((n) => n.what)).toEqual([]);
    });

    it("answer then a native reject in the same tick ends rejected", async () => {
        const h = setup();
        await h.ring(GROUP);
        void h.service.answer();
        h.native.emit({ callId: `${CFG}/${GROUP}`, type: "reject" });
        await settle();
        expect(h.routes()).toEqual(["cancel_call_invitation"]);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${GROUP}`, cause: "rejected" }]);
        expect(h.service.snapshot).toMatchObject({ phase: "idle", cause: "rejected" });
    });

    it("hangup during a join_call that gives remote sessions offers to none and leaves", async () => {
        const h = setup();
        h.results.set(CALL_ROUTES.join_call, (p) => joinResult(p.channel_id, [41, 42], { check: p.check_rtc_session_ids }));
        const release = h.hold(CALL_ROUTES.join_call);
        void h.service.start(CFG, GROUP);
        await settle();
        void h.service.hangup();
        release();
        await settle();
        expect(h.routes()).toEqual(["join_call", "leave_call"]);
        expect(h.meshes).toEqual([]);
        expect(h.native.callsOf("setState")).toEqual([]);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${GROUP}`, cause: "local" }]);
        await h.tick(PING_MS);
        expect(h.routes()).toEqual(["join_call", "leave_call"]);
    });

    it("an invitation of the channel being started is dropped, not kept busy", async () => {
        const h = setup();
        const release = h.hold(CALL_ROUTES.join_call);
        h.results.set(CALL_ROUTES.join_call, (p) => joinResult(p.channel_id, [CALLER], { check: p.check_rtc_session_ids }));
        void h.service.start(CFG, CHAT);
        h.service.onStoreRtc(CFG, sessionsAdd(CHAT, [CALLER]));
        h.service.onStoreRtc(CFG, inviting(CHAT, CALLER));
        await settle();
        release();
        await settle();
        expect(h.service.busyInvite()).toBeNull();
        expect(h.notices.map((n) => n.what)).toEqual([]);
        expect(h.service.snapshot).toMatchObject({ phase: "connecting", channelId: CHAT });
    });

    it("declining a busy invitation runs after the ops already queued", async () => {
        const h = setup();
        const release = h.hold(CALL_ROUTES.join_call);
        void h.service.start(CFG, GROUP);
        await settle();
        await h.ring(OTHER_CHAT);
        expect(h.service.busyInvite()).toMatchObject({ channelId: OTHER_CHAT });
        void h.service.hangup();
        void h.service.decline();
        await settle();
        expect(h.routes()).toEqual(["join_call"]);
        release();
        await settle();
        expect(h.routes()).toEqual(["join_call", "leave_call", "cancel_call_invitation"]);
        expect(h.callsOf(CALL_ROUTES.cancel_call_invitation)).toEqual([
            { channel_id: OTHER_CHAT, member_ids: [SELF_MEMBER] },
        ]);
        expect(h.service.snapshot.phase).toBe("idle");
    });

    it("a ring timer of an ended call does nothing", async () => {
        const h = setup();
        await h.ring();
        const release = h.hold(CALL_ROUTES.cancel_call_invitation);
        void h.service.decline();
        await settle();
        await h.tick(RING_MS);
        release();
        await settle();
        expect(h.callsOf(CALL_ROUTES.cancel_call_invitation)).toHaveLength(1);
        expect(h.notices.map((n) => n.what)).toEqual([]);
        expect(h.service.snapshot.cause).toBe("rejected");
    });

    it("an unanswered invitation is missed after the ring timeout", async () => {
        const h = setup();
        await h.ring();
        await h.tick(RING_MS);
        expect(h.routes()).toEqual(["cancel_call_invitation"]);
        // The notice names the call that rang: the call is over when it comes
        expect(h.notices).toEqual([{ what: "missed", name: "Alice" }]);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${CHAT}`, cause: "missed" }]);
    });

    it("an outgoing chat call nobody joins ends no_answer after the wait", async () => {
        const h = setup();
        await h.startIn(CHAT);
        await h.tick(WAIT_MS);
        expect(h.routes().filter((r) => r !== "ping")).toEqual(["join_call", "cancel_call_invitation", "leave_call"]);
        expect(h.service.snapshot.cause).toBe("no_answer");
    });

    it("answered on another device of the same user ends answered_elsewhere without leave_call", async () => {
        const h = setup();
        await h.ring();
        h.service.onStoreRtc(CFG, invitingCleared(CHAT));
        h.service.onStoreRtc(CFG, sessionsAdd(CHAT, [55], { 55: SELF_PARTNER }));
        await settle();
        expect(h.service.snapshot.cause).toBe("answered_elsewhere");
        expect(h.rpc).toEqual([]);
    });

    it("answerChannel joins without an invitation in memory", async () => {
        const h = setup();
        h.results.set(CALL_ROUTES.channel_info, () => sessionsStore(CHAT, [CALLER]));
        h.results.set(CALL_ROUTES.join_call, (p) => joinResult(p.channel_id, [CALLER], { check: p.check_rtc_session_ids }));
        await h.service.answerChannel(CFG, CHAT);
        await settle();
        expect(h.routes()).toEqual(["info", "join_call"]);
        expect(h.callsOf(CALL_ROUTES.channel_info)).toEqual([{ channel_id: CHAT }]);
        expect(h.callsOf(CALL_ROUTES.join_call)).toEqual([
            { channel_id: CHAT, check_rtc_session_ids: [CALLER], camera: false },
        ]);
        expect(h.media.starts).toBe(1);
        expect(h.mesh().offers).toEqual([{ ids: [CALLER], sequence: 1 }]);
        expect(h.service.snapshot).toMatchObject({ phase: "connecting", configId: CFG, channelId: CHAT });
    });

    it("answerChannel on a channel with no rtc session sends no join_call and ends native missed", async () => {
        const h = setup();
        h.results.set(CALL_ROUTES.channel_info, () => sessionsStore(CHAT, []));
        await h.service.answerChannel(CFG, CHAT);
        await settle();
        expect(h.routes()).toEqual(["info"]);
        expect(h.media.starts).toBe(0);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${CHAT}`, cause: "missed" }]);
        // No call ran in the app: the notice names the conversation the channel read gave
        expect(h.notices).toEqual([{ what: "missed", name: "Alice" }]);
        expect(h.service.snapshot.phase).toBe("idle");
        expect(h.service.liveConfigId()).toBeNull();
    });

    it("answerChannel counts no session of the own member, from another device", async () => {
        const h = setup();
        h.results.set(CALL_ROUTES.channel_info, () => ({
            "discuss.channel": [{ id: CHAT, rtcSessions: [["ADD", [55]]] }],
            "discuss.channel.rtc.session": [{ id: 55, channelMember: SELF_MEMBER }],
            "discuss.channel.member": [{ id: SELF_MEMBER, persona: { id: SELF_PARTNER, type: "partner" } }],
        }));
        await h.service.answerChannel(CFG, CHAT);
        await settle();
        expect(h.routes()).toEqual(["info"]);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${CHAT}`, cause: "missed" }]);
    });

    it("answerChannel whose channel read fails sends no join_call and ends native error", async () => {
        const h = setup();
        h.results.set(CALL_ROUTES.channel_info, () => {
            throw new Error("offline");
        });
        await h.service.answerChannel(CFG, CHAT);
        await settle();
        expect(h.routes()).toEqual(["info"]);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${CHAT}`, cause: "error" }]);
        expect(h.notices.map((n) => n.what)).toEqual(["error"]);
    });

    it("a kept answer of a call still running joins its channel", async () => {
        const h = setup();
        h.results.set(CALL_ROUTES.channel_info, () => sessionsStore(CHAT, [CALLER]));
        h.results.set(CALL_ROUTES.join_call, (p) => joinResult(p.channel_id, [CALLER], { check: p.check_rtc_session_ids }));
        h.native.emit({ callId: `${CFG}/${CHAT}`, type: "answer" });
        await settle();
        expect(h.callsOf(CALL_ROUTES.join_call)).toMatchObject([{ channel_id: CHAT }]);
        expect(h.service.snapshot).toMatchObject({ phase: "connecting", channelId: CHAT });
    });

    it("a kept answer of a call that is over sends no join_call and ends native", async () => {
        const h = setup();
        h.native.emit({ callId: `${CFG}/${CHAT}`, type: "answer" });
        await settle();
        expect(h.routes()).toEqual(["info"]);
        expect(h.native.callsOf("end")).toEqual([{ callId: `${CFG}/${CHAT}`, cause: "missed" }]);
        expect(h.service.snapshot.phase).toBe("idle");
    });

    it("a native answer of the ringing call answers it", async () => {
        const h = setup();
        await h.ring();
        h.native.emit({ callId: `${CFG}/${CHAT}`, type: "answer" });
        await settle();
        expect(h.routes()).toEqual(["join_call"]);
        expect(h.service.snapshot.phase).toBe("waiting");
    });

    it("a lost bus turns an active call reconnecting and back", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        h.mesh().d.onPeerState(41, "up");
        await settle();
        h.service.onBusLink(CFG, false);
        await settle();
        expect(h.service.snapshot.phase).toBe("reconnecting");
        h.service.onBusLink(CFG, true);
        await settle();
        expect(h.service.snapshot.phase).toBe("active");
    });

    it("every peer recovering is a failing call; the first up recovers it", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        h.mesh().d.onPeerState(41, "up");
        await settle();
        h.mesh().d.onPeerState(41, "recovering");
        await settle();
        expect(h.service.snapshot).toMatchObject({ phase: "reconnecting", peersFailing: true });
        h.mesh().d.onPeerState(41, "up");
        await settle();
        expect(h.service.snapshot).toMatchObject({ phase: "active", peersFailing: false });
    });

    it("a remote track plays through the media; a closed peer is detached", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        h.mesh().d.onRemoteTrack(41, h.media.track);
        h.mesh().d.onPeerState(41, "closed");
        expect(h.media.attached).toEqual([41]);
        expect(h.media.detached).toEqual([41]);
    });

    it("roster follows the sessions and the inviting session of a channel", async () => {
        const h = setup();
        h.service.onStoreRtc(CFG, sessionsAdd(GROUP, [41, 42]));
        h.service.onStoreRtc(CFG, sessionsDelete(GROUP, [41]));
        expect(h.service.roster(CFG, GROUP)).toEqual({ sessionIds: [42], invitingSessionId: null });
        expect(h.service.roster(CFG, 999)).toEqual({ sessionIds: [], invitingSessionId: null });
    });

    it("a change of a channel's sessions is reported without a call, a delta that changes none is not", async () => {
        const h = setup();
        const changes = vi.fn();
        h.service.onChange = changes;
        h.service.onStoreRtc(CFG, sessionsAdd(GROUP, [41]));
        expect(changes).toHaveBeenCalledTimes(1);
        h.service.onStoreRtc(CFG, sessionsAdd(GROUP, [41]));
        expect(changes).toHaveBeenCalledTimes(1);
        h.service.onStoreRtc(CFG, sessionsDelete(GROUP, [41]));
        expect(changes).toHaveBeenCalledTimes(2);
    });

    it("update_and_broadcast of a session updates its flags and keeps its name", async () => {
        const h = setup();
        h.service.onStoreRtc(CFG, sessionsAdd(GROUP, [41]));
        h.service.onBus(CFG, CALL_BUS_TYPES[1], {
            channelId: GROUP,
            data: {
                "discuss.channel": [{ id: GROUP, name: "Team" }],
                "discuss.channel.rtc.session": [{ id: 41, isSelfMuted: true, isDeaf: false }],
            },
        });
        expect(h.service.sessions(CFG, GROUP)).toMatchObject([{ sessionId: 41, name: "Person 41", isSelfMuted: true }]);
    });

    it("iceServersInUse is null after a join without ICE rows, the rows otherwise", async () => {
        const h = setup();
        expect(h.service.iceServersInUse()).toBeNull();
        await h.startIn(GROUP, [41]);
        expect(h.service.iceServersInUse()).toBeNull();
        expect(h.mesh().d.iceServers).toEqual([
            { urls: ["stun:stun1.l.google.com:19302", "stun:stun2.l.google.com:19302"] },
        ]);

        const rows = setup();
        rows.results.set(CALL_ROUTES.join_call, () => ({
            ...joinResult(GROUP, [41]),
            Rtc: { iceServers: [{ urls: "stun:192.0.2.1:3478" }], selfSession: SELF_SESSION, serverInfo: null },
        }));
        void rows.service.start(CFG, GROUP);
        await settle();
        expect(rows.service.iceServersInUse()).toEqual([{ urls: "stun:192.0.2.1:3478" }]);
    });

    it("carriesCall is true from a start or an answer to the end, not while an invitation only rings", async () => {
        const h = setup();
        expect(h.service.carriesCall()).toBe(false);
        await h.ring();
        expect(h.service.snapshot.phase).toBe("ringing");
        expect(h.service.carriesCall()).toBe(false);
        void h.service.answer();
        expect(h.service.carriesCall()).toBe(true);
        await settle();
        void h.service.hangup();
        await settle();
        expect(h.service.carriesCall()).toBe(false);
        await h.startIn(GROUP, [41]);
        expect(h.service.carriesCall()).toBe(true);
    });

    it("liveConfigId names the account of the call while it runs", async () => {
        const h = setup();
        expect(h.service.liveConfigId()).toBeNull();
        await h.startIn(GROUP, [41]);
        expect(h.service.liveConfigId()).toBe(CFG);
        await h.service.hangup();
        await settle();
        expect(h.service.liveConfigId()).toBeNull();
    });

    it("the endpoints Telecom lists are kept for the settings", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        h.native.emit({
            callId: `${CFG}/${GROUP}`,
            type: "endpoints",
            endpoints: [{ id: "earpiece", kind: "earpiece", name: "" }, { id: "speaker", kind: "speaker", name: "" }],
        });
        h.native.emit({ callId: `${CFG}/${GROUP}`, type: "endpoint", endpoint: "speaker" });
        expect(h.service.endpoints.map((e) => e.id)).toEqual(["earpiece", "speaker"]);
        expect(h.service.endpoint).toBe("speaker");
        h.service.requestEndpoint("earpiece");
        await settle();
        expect(h.native.callsOf("requestEndpoint")).toEqual([{ callId: `${CFG}/${GROUP}`, endpointId: "earpiece" }]);
    });

    it("hold from Telecom holds the media and tells the peers", async () => {
        const h = setup();
        await h.startIn(GROUP, [41]);
        h.mesh().d.onPeerState(41, "up");
        await settle();
        h.native.emit({ callId: `${CFG}/${GROUP}`, type: "hold" });
        await settle();
        expect(h.service.snapshot.phase).toBe("held");
        expect(h.media.held).toEqual([true]);
        expect(h.mesh().d.local()).toMatchObject({ deaf: true });
        h.native.emit({ callId: `${CFG}/${GROUP}`, type: "unhold" });
        await settle();
        expect(h.service.snapshot.phase).toBe("active");
        expect(h.media.held).toEqual([true, false]);
    });
});
