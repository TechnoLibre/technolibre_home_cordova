/**
 * The app's call, wired: the lifecycle reducer (callMachine) decides, this
 * service runs what it decides against the server (Odoo 18's rtc routes),
 * the microphone (CallMedia), the peers (CallMesh) and Android (the
 * ErplibreCall plugin), and turns what they report back into events.
 *
 * One ops chain runs every request (start, answer, answerChannel, decline,
 * hangup, and the native hangup and reject) in request order, with the
 * effects of every event. A request takes a number; after each of its
 * effects it stops when a newer request exists, and leaves what it holds to
 * that one: a hangup asked during a join runs once join_call has returned,
 * and leaves the session it made. An event the bus, a timer, a peer or
 * Telecom brings is reduced when it arrives and its effects queue on the
 * chain. Each call owns its timers: a callback of a call that ended does
 * nothing. The reducer clears the own session id as the call ends, before
 * the leave_call it asks for is sent, so the server's `ended` echo of that
 * session matches no live call.
 *
 * The joiner offers once three things are done: join_call, the
 * microphone, and the subscription of the account's bus (busReady), so the
 * answers to its offers are newer than what the bus drops as a replay.
 * answerChannel checks RECORD_AUDIO first, then opens the microphone while
 * the channel info and join_call run.
 *
 * Per channel, the roster keeps the rtc sessions, the invited members and
 * the inviting session the Store deltas give, in memory only: a cold start
 * reads them again from `/mail/data`. An invitation rings only when its
 * session is in the roster and the channel is not a public one; it rings
 * silently when the conversation or the account is muted, or inside quiet
 * hours, unless « always ring » is on. An invitation during another call
 * is kept, and answering it hangs that call up first. An invitation of the
 * channel the app is joining is dropped: join_call answers it.
 */
import { callId as callIdOf, parseCallId } from "../../../plugins/callPlugin";
import type {
    CallEndpoint,
    CallLabels,
    CallNative,
    CallNativeEvent,
    CallSession,
} from "../../../plugins/callPlugin";
import { ahead } from "../chatUnread";
import {
    IDLE,
    reduce,
    type CallChannelType,
    type CallEffect,
    type CallEvent,
    type CallSnapshot,
    type CallTimerName,
} from "./callMachine";
import { CallMediaError, type CallMedia } from "./callMedia";
import type { CallMesh, MeshDeps, PeerState, PeerStats } from "./callMesh";
import {
    decodeMessage,
    encodeMessage,
    iceServersOf,
    NotifyBatcher,
    parseRtcStore,
    peerNotificationOf,
    SequenceCounter,
    type RtcSession,
    type RtcStoreDelta,
    type Timers,
} from "./callProtocol";

/** The routes of a call, all JSON POST through the account's session. */
export const CALL_ROUTES = {
    join_call: "/mail/rtc/channel/join_call",
    leave_call: "/mail/rtc/channel/leave_call",
    cancel_call_invitation: "/mail/rtc/channel/cancel_call_invitation",
    notify: "/mail/rtc/session/notify_call_members",
    update_and_broadcast: "/mail/rtc/session/update_and_broadcast",
    ping: "/discuss/channel/ping",
    /** The channel's Store, read before an answer without an invitation in memory joins. */
    channel_info: "/discuss/channel/info",
} as const;

/** The bus notification types the service reads, besides the Store inserts (onStoreRtc). */
export const CALL_BUS_TYPES = [
    "discuss.channel.rtc.session/peer_notification",
    "discuss.channel.rtc.session/update_and_broadcast",
    "discuss.channel.rtc.session/ended",
    "discuss.channel.rtc.session/sfu_hot_swap",
] as const;

/** The heartbeat of a joined call; the server drops a session idle for 75 s. */
export const PING_MS = 30_000;
/** The wait before mute and hold reach the server's session, so a run of toggles sends one update. */
export const UPDATE_DEBOUNCE_MS = 3_000;
/** The longest the offers wait for the account's bus to subscribe (busReady); they go out then anyway. */
export const BUS_READY_MS = 5_000;
/** Development builds: the period of the peer stats read that logs a call's first inbound audio packet. */
export const FIRST_AUDIO_POLL_MS = 250;

/**
 * Whether a minute of the day (0..1439) is inside quiet hours: from
 * inclusive, to exclusive, crossing midnight when from is after to; equal
 * bounds are an empty window, as the native chat push reads them.
 */
export function insideQuietHours(from: number, to: number, minute: number): boolean {
    if (from === to) return false;
    if (from < to) return minute >= from && minute < to;
    return minute >= from || minute < to;
}

/**
 * Whether an invitation shows without sound or vibration: the conversation
 * or the account is muted until a date still ahead, or `now` (local time)
 * is inside the account's quiet hours (minutes from local midnight).
 * `alwaysRing` overrides all three.
 */
export function isSilenced(o: {
    muteUntilDt: string | null;
    globalMuteUntil: string | null;
    now: Date;
    quiet: { on: boolean; from: number; to: number };
    alwaysRing: boolean;
}): boolean {
    if (o.alwaysRing) return false;
    if (ahead(o.muteUntilDt, o.now) || ahead(o.globalMuteUntil, o.now)) return true;
    return o.quiet.on && insideQuietHours(o.quiet.from, o.quiet.to, o.now.getHours() * 60 + o.now.getMinutes());
}

/** The part of CallMedia the service uses. */
export type CallMediaLike = Pick<
    CallMedia,
    "startAudio" | "setMuted" | "setHeld" | "attachRemote" | "detachRemote" | "stop" | "onTalking"
>;
/** The part of CallMesh the service uses. */
export type CallMeshLike = Pick<CallMesh, "offerTo" | "onSignal" | "remove" | "replaceAudio" | "sendInfo" | "stats" | "close">;

/** What the service knows of a conversation. */
export interface CallChannelInfo {
    channelType: CallChannelType;
    name: string;
    muteUntilDt: string | null;
}

export interface CallServiceDeps {
    /** A JSON route of the account; rejects on a transport or server error. */
    route(configId: string, path: string, params: object): Promise<unknown>;
    native: CallNative | null;
    /** The call media, made once for the service. */
    media(): CallMediaLike;
    /** A mesh for one call; the wiring adds the peer connection factory. */
    mesh(d: Omit<MeshDeps, "createPc">): CallMeshLike;
    /** Whether the microphone may be opened (RECORD_AUDIO granted, asked if needed). */
    microphone(): Promise<boolean>;
    channel(configId: string, channelId: number): Promise<CallChannelInfo | null>;
    /** The own `discuss.channel.member` of the channel, null when unknown. */
    selfMemberId(configId: string, channelId: number): Promise<number | null>;
    selfPartnerId(configId: string): Promise<number | null>;
    /** The account-wide mute (`mute_until_dt` of the settings), null when none. */
    globalMute(configId: string): Promise<string | null>;
    /** The account's quiet hours, minutes from local midnight. */
    quiet(configId: string): Promise<{ on: boolean; from: number; to: number }>;
    /** The account session handed to native code for its own leave_call; null when none is stored. */
    session(configId: string): Promise<CallSession | null>;
    settings(): { alwaysRingCalls: boolean };
    labels(): CallLabels;
    now(): Date;
    timers: Timers;
    /**
     * Resolves once the account's bus has subscribed, so a notification
     * sent from then on reaches the service (ChatService.busReady). The
     * joiner's offers wait for it, BUS_READY_MS at most. Absent: they wait
     * for nothing.
     */
    busReady?(configId: string): Promise<void>;
    /** One timing line of the call (join_start, joined, first_audio); a no-op unless the dev form is on (callDev). */
    log(kind: string, data?: Record<string, unknown>): void;
    /**
     * The dev form (callDev: a development build or the m5 bench build):
     * exposes `globalThis.__erplibreCallStats` for the device tests, and logs
     * each call's first inbound audio packet.
     */
    dev?: boolean;
}

type NoticeWhat = Extract<CallEffect, { kind: "notice" }>["what"];

/** A message for the user; a busy invitation names the caller and the conversation, any other one its call when known. */
export interface CallNotice {
    what: NoticeWhat;
    name?: string;
    channel?: string;
}

/** An invitation that arrived during another call. */
export interface BusyInvite {
    configId: string;
    channelId: number;
    name: string;
    channelName: string;
}

type InviteEvent = Extract<CallEvent, { type: "invite" }>;

interface KeptInvite {
    event: InviteEvent;
    channelName: string;
    selfPartnerId: number | null;
}

interface ChannelRoster {
    sessions: Map<number, RtcSession>;
    invited: Set<number>;
    inviting: number | null;
}

type HandleName = CallTimerName | "ping" | "update" | "firstAudio";

/** How a microphone opened ahead of the call's effects (answerChannel) came out. */
type MicOutcome = { track: MediaStreamTrack } | { failed: "denied" | "unavailable" };

/** A microphone opened ahead of the call's effects; `outcome` is null until it settles. */
interface MicStart {
    readonly promise: Promise<MicOutcome>;
    outcome: MicOutcome | null;
}

/** What one call holds, from its first event to its end. */
interface Run {
    readonly callId: string;
    readonly configId: string;
    readonly channelId: number;
    ended: boolean;
    /** True once Telecom was told of the call: only then is `end` sent. */
    nativeBegun: boolean;
    track: MediaStreamTrack | null;
    /** The microphone answerChannel opened before the call began; null: the media effect opens it. */
    mic: MicStart | null;
    mesh: CallMeshLike | null;
    batcher: NotifyBatcher | null;
    readonly sequences: SequenceCounter;
    /** The highest sequence each session broadcast. */
    readonly known: Map<number, number>;
    readonly peers: Map<number, PeerState>;
    /** True between allPeersFailing and the next peer up. */
    failing: boolean;
    /** The server's ICE rows; null when it sent none and Odoo's default is used. */
    iceRows: RTCIceServer[] | null;
    readonly handles: Map<HandleName, unknown>;
    /** muted and deaf stay undefined until set, as the data channel's first info leaves them out. */
    readonly local: { muted?: boolean; deaf?: boolean; talking: boolean };
    selfPartnerId: number | null;
}

/** The result of one reduce, with the snapshot its effects read their parameters from. */
interface Step {
    /** The snapshot reduced into, or for an end the one the event was applied to (the reduced one is IDLE). */
    snap: CallSnapshot;
    run: Run | null;
    effects: CallEffect[];
    ending: boolean;
}

const TIMER_EVENTS: Record<CallTimerName, CallEvent> = {
    ring: { type: "ringTimeout" },
    wait: { type: "waitTimeout" },
    reconnect: { type: "reconnectTimeout" },
    elsewhere: { type: "elsewhereTimeout" },
    withdrawn: { type: "withdrawnTimeout" },
};

const isIdlePhase = (s: CallSnapshot): boolean => s.phase === "idle" || s.phase === "ended";

/** The ids of the `discuss.channel.rtc.session` rows of a Store result. */
function sessionRowIds(data: Record<string, unknown> | undefined): number[] {
    const rows = data?.["discuss.channel.rtc.session"];
    const list: unknown[] = Array.isArray(rows) ? rows : rows ? [rows] : [];
    return list.map((row) => Number((row as { id?: unknown } | null)?.id)).filter(Number.isFinite);
}

/** A session's newer row over its older one: a field the newer row lacks keeps its known value. */
function mergeSession(old: RtcSession | undefined, s: RtcSession): RtcSession {
    if (!old) return s;
    return {
        ...old,
        ...s,
        memberId: s.memberId ?? old.memberId,
        partnerId: s.partnerId ?? old.partnerId,
        name: s.name || old.name,
    };
}

export class CallService {
    onChange: (() => void) | null = null;
    onNotice: ((n: CallNotice) => void) | null = null;
    /** The audio routes Telecom lists for the call, and the current one's id. */
    endpoints: CallEndpoint[] = [];
    endpoint: string | null = null;

    private state: CallSnapshot = { ...IDLE, remoteIds: [] };
    private run: Run | null = null;
    private readonly media: CallMediaLike;
    private readonly rosters = new Map<string, Map<number, ChannelRoster>>();
    private kept: KeptInvite | null = null;
    /** The tail of the ops chain; it never rejects. */
    private ops: Promise<void> = Promise.resolve();
    /** Bumped by each request: an op that sees another value after an effect has been superseded. */
    private requests = 0;
    /** The call id the last request asked for; null after a hangup or a decline, and once that call ends. */
    private wanted: string | null = null;
    /** The op of the wanted call: a second request for the same call returns it. */
    private pending: Promise<void> = Promise.resolve();
    private readonly stopNative: (() => void) | null;
    /** The listeners of each call's end (addEndedListener). */
    private readonly endedListeners = new Set<(configId: string) => void>();

    constructor(private readonly d: CallServiceDeps) {
        this.media = d.media();
        this.media.onTalking = (talking) => {
            const run = this.run;
            if (!run) return;
            run.local.talking = talking;
            run.mesh?.sendInfo();
            this.changed();
        };
        this.stopNative = d.native ? d.native.onEvent((e) => this.onNative(e)) : null;
        if (d.dev) {
            (globalThis as { __erplibreCallStats?: unknown }).__erplibreCallStats = async () =>
                Object.fromEntries(await (this.run?.mesh?.stats() ?? Promise.resolve(new Map())));
        }
    }

    /** The call as the reducer last left it. */
    get snapshot(): CallSnapshot {
        return this.state;
    }

    /** Stops listening to native events; the call, if any, is left as it is. */
    dispose(): void {
        this.stopNative?.();
    }

    // -- requests ------------------------------------------------------------

    /**
     * Places a call in the channel. Refused, with nothing sent, while
     * another call is wanted or runs, and for a channel the repository does
     * not know. A second start of the call already wanted returns its op:
     * no second getUserMedia nor join_call.
     */
    start(configId: string, channelId: number): Promise<void> {
        return this.join(configId, channelId, false);
    }

    /**
     * Joins the channel's call without an invitation in memory: an answer
     * given before the page knew of the call (the notification of a call
     * that rang with the app closed). RECORD_AUDIO comes first: refused, the
     * native call ends `error` with the mic notice and nothing reaches the
     * server. The microphone then opens while the channel info is read and
     * join_call runs. It joins only while the channel's info lists a
     * session of another member: on a channel without one, join_call would
     * start a new call, which posts « started a live conference » and rings
     * the members of a chat or group. A call that is over ends the native
     * call `missed`, with nothing sent but the read. A microphone that fails
     * once join_call made the session leaves the call. A hangup before the
     * call begins (during the microphone check or the channel read) ends
     * the native call `local`. A channel the repository does not know is
     * joined as a group, which only a hangup ends.
     */
    answerChannel(configId: string, channelId: number): Promise<void> {
        return this.join(configId, channelId, true);
    }

    /** Answers the ringing call, or the invitation kept during another call, which is hung up first. */
    answer(): Promise<void> {
        const kept = this.kept;
        if (kept && this.state.phase !== "ringing") return this.answerKept(kept);
        return this.answerRinging();
    }

    /** Declines the ringing call, or the invitation kept during another call. */
    decline(): Promise<void> {
        const kept = this.kept;
        if (kept && this.state.phase !== "ringing") {
            this.kept = null;
            this.changed();
            const member = kept.event.selfMemberId;
            if (member === null) return Promise.resolve();
            // On the chain, after what is queued, without superseding the running call's request.
            return this.enqueue(() => this.d.route(kept.event.configId, CALL_ROUTES.cancel_call_invitation, {
                channel_id: kept.event.channelId,
                member_ids: [member],
            }).then(() => undefined, () => this.d.log("cancel_failed")));
        }
        return this.declineRinging();
    }

    /** Ends the call, after any request already queued. */
    hangup(): Promise<void> {
        return this.endRequest({ type: "hangup" });
    }

    setMuted(muted: boolean): void {
        if (!isIdlePhase(this.state)) this.fire({ type: "mute", muted });
    }

    /** Asks Telecom for the audio route `id`, one of `endpoints`. */
    requestEndpoint(id: string): void {
        const run = this.run;
        if (!run || !this.d.native) return;
        this.d.native.requestEndpoint({ callId: run.callId, endpointId: id }).catch(() => this.d.log("endpoint_failed"));
    }

    // -- inputs --------------------------------------------------------------

    /** One bus notification of a CALL_BUS_TYPES type, from the account `configId`. */
    onBus(configId: string, type: string, payload: unknown): void {
        const live = !isIdlePhase(this.state) && this.state.configId === configId;
        switch (type) {
            case CALL_BUS_TYPES[0]: {
                const run = this.run;
                if (!run || run.configId !== configId || !run.mesh) return;
                const n = peerNotificationOf(payload);
                if (!n || !this.rosterOf(configId, run.channelId)?.sessions.has(n.sender)) return;
                for (const text of n.contents) {
                    const m = decodeMessage(text, run.channelId);
                    if (m) void run.mesh.onSignal(n.sender, m);
                }
                return;
            }
            case CALL_BUS_TYPES[1]:
                this.onSessionUpdate(configId, payload);
                return;
            case CALL_BUS_TYPES[2]: {
                const self = this.state.selfSessionId;
                const ended = (payload as { sessionId?: unknown } | null)?.sessionId;
                if (live && self !== null && ended === self) this.fire({ type: "ownSessionEnded" });
                return;
            }
            case CALL_BUS_TYPES[3]:
                if (live && this.state.selfSessionId !== null) this.fire({ type: "sfuHotSwap" });
                return;
            default:
                return;
        }
    }

    /** The call part of a Store result of the account (bus insert, `/mail/data`, a route's answer). */
    onStoreRtc(configId: string, delta: RtcStoreDelta): void {
        for (const ch of delta.channels) this.applyChannel(configId, ch, true);
    }

    /**
     * After a load of the account whose /mail/data call state (`delta`) is
     * as of the bus id `busId`: the call native code holds in a
     * conversation of the account, rung by itself while no page heard,
     * ends natively as cancelled when the load holds no invitation there
     * and the page neither rings nor joins it. Native code ends it only
     * when it read the invitation at or below `busId` (endNativeRing): a
     * newer one is left to the page's bus replay. An invitation the load
     * still holds is reported again by considerInvite and becomes the
     * page's. Without a bus id, nothing.
     */
    async reconcileLoad(configId: string, delta: RtcStoreDelta, busId: number): Promise<void> {
        const native = this.d.native;
        if (!native || !Number.isFinite(busId)) return;
        const held = await native.heldCall().catch(() => null);
        const target = held === null ? null : parseCallId(held);
        if (!held || !target || target.configId !== configId) return;
        const live = isIdlePhase(this.state) ? this.wanted : callIdOf(this.state.configId!, this.state.channelId!);
        if (live === held) return;
        if (delta.channels.some((c) => c.channelId === target.channelId && c.inviting)) return;
        const ended = await native.endNativeRing({ callId: held, atMostBusId: busId }).catch(() => false);
        if (ended) this.d.log("native_ring_gone");
    }

    /** The account's bus went down (`up` false) or subscribed again (ChatBusDeps.link, through ChatService). */
    onBusLink(configId: string, up: boolean): void {
        if (!isIdlePhase(this.state) && this.state.configId === configId) this.fire({ type: up ? "busBack" : "busLost" });
    }

    /**
     * Calls `listener` with its account once each call has ended and its
     * effects ran, until the returned function removes it. Every listener
     * hears every end, in the order they were added; one that throws is
     * logged and the next ones still run.
     */
    addEndedListener(listener: (configId: string) => void): () => void {
        const own = (configId: string) => listener(configId);
        this.endedListeners.add(own);
        return () => {
            this.endedListeners.delete(own);
        };
    }

    // -- reads ---------------------------------------------------------------

    /** The account of the call wanted or running, null without a call. */
    liveConfigId(): string | null {
        if (!isIdlePhase(this.state)) return this.state.configId;
        return this.wanted ? parseCallId(this.wanted)?.configId ?? null : null;
    }

    /**
     * Whether the page carries a call: one is being placed, answered or
     * joined, or runs. An invitation that only rings does not count: native
     * code rings it and takes its answer without the page.
     */
    carriesCall(): boolean {
        if (this.wanted !== null) return true;
        return !isIdlePhase(this.state) && this.state.phase !== "ringing";
    }

    /** The channel's rtc sessions and inviting session, as the last deltas left them. */
    roster(configId: string, channelId: number): { sessionIds: number[]; invitingSessionId: number | null } {
        const r = this.rosterOf(configId, channelId);
        return { sessionIds: r ? [...r.sessions.keys()] : [], invitingSessionId: r?.inviting ?? null };
    }

    /** The channel's rtc sessions with their names and flags, in arrival order. */
    sessions(configId: string, channelId: number): RtcSession[] {
        return [...(this.rosterOf(configId, channelId)?.sessions.values() ?? [])];
    }

    /** The server's ICE rows of the running call; null without a call or when Odoo's default is used. */
    iceServersInUse(): RTCIceServer[] | null {
        return this.run?.iceRows ?? null;
    }

    /** Each peer's audio counters of the running call (CallMesh.stats); empty without a call or a peer. */
    peerStats(): Promise<Map<number, PeerStats>> {
        return this.run?.mesh?.stats() ?? Promise.resolve(new Map());
    }

    /** The invitation that arrived during the running call, until it is answered, declined or withdrawn. */
    busyInvite(): BusyInvite | null {
        const k = this.kept;
        if (!k) return null;
        return { configId: k.event.configId, channelId: k.event.channelId, name: k.event.name, channelName: k.channelName };
    }

    // -- the ops chain -------------------------------------------------------

    /** Runs op after every op queued; the promise settles with it and never rejects. */
    private enqueue(op: () => Promise<void>): Promise<void> {
        const run = this.ops.then(op).catch(() => this.d.log("op_failed"));
        this.ops = run;
        return run;
    }

    /** A new request for the call `key` (null: an end); its number. */
    private request(key: string | null): number {
        this.wanted = key;
        return ++this.requests;
    }

    private superseded(request: number): boolean {
        return request !== this.requests;
    }

    /** Clears the wanted call when it is `key` and the call running, if any, is another: a request that did not take. */
    private settleWanted(key: string): void {
        const live = isIdlePhase(this.state) ? null : callIdOf(this.state.configId!, this.state.channelId!);
        if (this.wanted === key && live !== key) this.wanted = null;
    }

    private join(configId: string, channelId: number, answered: boolean): Promise<void> {
        const key = callIdOf(configId, channelId);
        if (this.wanted === key) return this.pending;
        if (this.wanted !== null) return Promise.resolve();
        const request = this.request(key);
        this.pending = this.enqueue(async () => {
            const open = () => !this.superseded(request) && isIdlePhase(this.state);
            let mic: MicStart | null = null;
            if (answered) {
                const allowed = await this.d.microphone().catch(() => false);
                if (!open()) {
                    await this.dropAnswer(key);
                    this.settleWanted(key);
                    return;
                }
                if (!allowed) {
                    await this.d.native?.end({ callId: key, cause: "error" }).catch(() => this.d.log("end_failed"));
                    this.notice("mic_denied");
                    this.settleWanted(key);
                    return;
                }
                mic = this.openMic();
            }
            const [ch, still] = await Promise.all([
                this.d.channel(configId, channelId).catch(() => null),
                answered ? this.callStillRuns(configId, channelId) : Promise.resolve("live" as const),
            ]);
            let began = false;
            if (!open()) {
                if (answered) await this.dropAnswer(key);
            } else if (still !== "live") {
                await this.answerGone(key, still, ch?.name ?? "");
            } else if (ch || answered) {
                const info: CallChannelInfo = ch ?? { channelType: "group", name: "", muteUntilDt: null };
                began = true;
                await this.runEffects(this.apply({
                    type: "start",
                    configId,
                    channelId,
                    channelType: info.channelType,
                    name: info.name,
                }, (run) => (run.mic = mic)), request);
            }
            // A microphone opened for a call that did not begin; once begun, the call's end stops it.
            if (mic && !began && isIdlePhase(this.state)) this.media.stop();
            this.settleWanted(key);
        });
        return this.pending;
    }

    /**
     * Ends natively the answered call `key` that a newer request superseded
     * before it began (a hangup or Telecom's disconnect during the
     * microphone check or the channel read): native code holds it, and
     * nothing else would end it. A call `key` already running is left to
     * its own end.
     */
    private async dropAnswer(key: string): Promise<void> {
        if (!isIdlePhase(this.state) && callIdOf(this.state.configId!, this.state.channelId!) === key) return;
        await this.d.native?.end({ callId: key, cause: "local" }).catch(() => this.d.log("end_failed"));
    }

    /** Opens the microphone now, for a call whose effects begin later (answerChannel). */
    private openMic(): MicStart {
        let mic!: MicStart;
        const promise = this.media.startAudio().then(
            (track): MicOutcome => ({ track }),
            (err: unknown): MicOutcome => ({
                failed: err instanceof CallMediaError && err.reason === "denied" ? "denied" : "unavailable",
            }),
        ).then((outcome) => {
            mic.outcome = outcome;
            return outcome;
        });
        mic = { promise, outcome: null };
        return mic;
    }

    /** The end event of a microphone that failed. */
    private static micFailure(o: { failed: "denied" | "unavailable" }): CallEvent {
        return { type: o.failed === "denied" ? "permissionDenied" : "joinFailed" };
    }

    /**
     * Resolves once the account's bus subscribed (busReady), or after
     * BUS_READY_MS. Logs `bus_ready` when it resolves (`timedOut` after
     * BUS_READY_MS): at a cold start, the time from `join_start` to it is
     * the account's load and its socket's subscription.
     */
    private busReady(configId: string): Promise<void> {
        const ready = this.d.busReady?.(configId);
        if (!ready) return Promise.resolve();
        return new Promise<void>((resolve) => {
            let done = false;
            const settle = (timedOut: boolean) => {
                if (done) return;
                done = true;
                this.d.timers.clearTimeout(h);
                this.d.log("bus_ready", timedOut ? { timedOut } : undefined);
                resolve();
            };
            const h = this.d.timers.setTimeout(() => settle(true), BUS_READY_MS);
            ready.catch(() => undefined).then(() => settle(false));
        });
    }

    /**
     * Whether the channel's call still has a session of another member, by
     * /discuss/channel/info, whose session list is complete: it replaces the
     * roster's. A session of the own member or partner (another device)
     * does not count, as join_call unlinks it. "failed" when the read fails.
     */
    private async callStillRuns(configId: string, channelId: number): Promise<"live" | "over" | "failed"> {
        let result: unknown;
        try {
            result = await this.d.route(configId, CALL_ROUTES.channel_info, { channel_id: channelId });
        } catch {
            return "failed";
        }
        const entry = parseRtcStore(result).channels.find((c) => c.channelId === channelId);
        if (!entry) return "over";
        this.applyChannel(configId, { ...entry, replaceSessions: true }, false);
        const [member, partner] = await Promise.all([
            this.d.selfMemberId(configId, channelId).catch(() => null),
            this.d.selfPartnerId(configId).catch(() => null),
        ]);
        const others = entry.add.filter((s) =>
            (member === null || s.memberId !== member) && (partner === null || s.partnerId !== partner));
        return others.length > 0 ? "live" : "over";
    }

    /**
     * An answer whose call is over (`missed`) or could not be read
     * (`error`): Telecom's call ends, nothing joins. The notice names the
     * conversation, `name` ("" when it is unknown).
     */
    private async answerGone(key: string, still: "over" | "failed", name: string): Promise<void> {
        const missed = still === "over";
        await this.d.native?.end({ callId: key, cause: missed ? "missed" : "error" }).catch(() => this.d.log("end_failed"));
        this.notice(missed ? "missed" : "error", name);
    }

    /** True while the call `key` rings. */
    private ringing(key: string): boolean {
        const s = this.state;
        return s.phase === "ringing" && callIdOf(s.configId!, s.channelId!) === key;
    }

    private answerRinging(): Promise<void> {
        const s = this.state;
        if (s.phase !== "ringing" || s.invitingSessionId === null) return Promise.resolve();
        const key = callIdOf(s.configId!, s.channelId!);
        if (this.wanted === key) return this.pending;
        const request = this.request(key);
        this.pending = this.enqueue(async () => {
            // A decline or a reject queued after this answer supersedes it before it reduces: the call stays ringing for it.
            if (!this.superseded(request) && this.ringing(key)) {
                await this.runEffects(this.apply({ type: "answer" }), request);
            }
            this.settleWanted(key);
        });
        return this.pending;
    }

    /** Hangs the running call up, then rings the kept invitation silently and answers it. */
    private answerKept(kept: KeptInvite): Promise<void> {
        this.kept = null;
        this.changed();
        const key = callIdOf(kept.event.configId, kept.event.channelId);
        const request = this.request(key);
        this.pending = this.enqueue(async () => {
            if (this.superseded(request)) {
                this.settleWanted(key);
                return;
            }
            if (!isIdlePhase(this.state)) await this.runEffects(this.apply({ type: "hangup" }));
            if (!this.superseded(request) && this.stillInviting(kept)) {
                const init = (run: Run) => (run.selfPartnerId = kept.selfPartnerId);
                await this.runEffects(this.apply({ ...kept.event, silent: true }, init), request);
                if (!this.superseded(request) && this.ringing(key)) {
                    await this.runEffects(this.apply({ type: "answer" }), request);
                }
            }
            this.settleWanted(key);
        });
        return this.pending;
    }

    private declineRinging(): Promise<void> {
        if (this.state.phase !== "ringing") return Promise.resolve();
        return this.endRequest({ type: "decline" });
    }

    /** A request that ends the call: hangup, decline, or Telecom's refusal. */
    private endRequest(e: CallEvent): Promise<void> {
        this.request(null);
        return this.enqueue(async () => {
            if (!isIdlePhase(this.state)) await this.runEffects(this.apply(e));
        });
    }

    // -- reduce and run ------------------------------------------------------

    /**
     * Reduces e. A call begins a Run (`init` fills what the event's caller
     * knows of it); an end detaches the Run and marks it ended, so a timer
     * or a late callback of that call does nothing.
     */
    private apply(e: CallEvent, init?: (run: Run) => void): Step {
        const prev = this.state;
        const r = reduce(prev, e);
        const wasIdle = isIdlePhase(prev);
        const isIdle = isIdlePhase(r.state);
        let run = this.run;
        if (wasIdle && !isIdle) {
            run = this.newRun(r.state);
            this.run = run;
            init?.(run);
        }
        const ending = !wasIdle && isIdle;
        if (ending && run) {
            run.ended = true;
            this.run = null;
            this.clearHandle(run, "ping");
            this.clearHandle(run, "update");
            this.clearHandle(run, "firstAudio");
            if (this.wanted === run.callId) this.wanted = null;
        }
        this.state = r.state;
        this.changed();
        return { snap: ending ? prev : r.state, run, effects: r.effects, ending };
    }

    /** An event from outside the chain: reduced now, its effects queued. */
    private fire(e: CallEvent, init?: (run: Run) => void): void {
        const step = this.apply(e, init);
        if (step.effects.length > 0 || step.ending) void this.enqueue(() => this.runEffects(step));
    }

    /**
     * An event an effect brings: reduced and run in place, within the op
     * that ran the effect, under that op's request: a superseded request
     * reduces the event and runs none of its effects, unless it ends the call.
     */
    private inline(e: CallEvent, request?: number): Promise<void> {
        return this.runEffects(this.apply(e), request);
    }

    /**
     * Runs a step's effects in order. A step that is not an end stops once
     * its call has ended, or once a newer request exists when it belongs to
     * `request`; an end always runs to its last effect, then reports the
     * call's end.
     */
    private async runEffects(step: Step, request?: number): Promise<void> {
        for (const eff of step.effects) {
            if (!step.ending) {
                if (!step.run || step.run.ended) break;
                if (request !== undefined && this.superseded(request)) break;
            }
            try {
                await this.effect(eff, step, request);
            } catch {
                this.d.log("effect_failed", { kind: eff.kind });
            }
        }
        if (step.ending && step.run) this.finished(step.run);
    }

    private async effect(eff: CallEffect, step: Step, request?: number): Promise<void> {
        const run = step.run;
        if (!run) return;
        switch (eff.kind) {
            case "rpc":
                return this.rpcEffect(eff, step, run, request);
            case "native":
                return this.nativeEffect(eff, step, run, request);
            case "media":
                return this.mediaEffect(eff, run, request);
            case "mesh":
                return this.meshEffect(eff, step, run);
            case "timer":
                this.clearHandle(run, eff.name);
                if (eff.ms !== null) {
                    const event = TIMER_EVENTS[eff.name];
                    this.setHandle(run, eff.name, eff.ms, () => this.fire(event));
                }
                return;
            case "notice":
                // The call's name: an ending step carries the snapshot the end was applied to
                this.notice(eff.what, step.snap.name);
                return;
        }
    }

    private async rpcEffect(
        eff: Extract<CallEffect, { kind: "rpc" }>,
        step: Step,
        run: Run,
        request?: number,
    ): Promise<void> {
        const channel_id = run.channelId;
        switch (eff.route) {
            case "join_call":
                return this.joinCall(run, request);
            case "leave_call":
                await this.d.route(run.configId, CALL_ROUTES.leave_call, { channel_id });
                return;
            case "cancel_call_invitation": {
                // No member list: the route cancels every pending invitation of the channel.
                const params = eff.memberIds === null ? { channel_id } : { channel_id, member_ids: eff.memberIds };
                await this.d.route(run.configId, CALL_ROUTES.cancel_call_invitation, params);
                return;
            }
            case "update_and_broadcast":
                if (step.snap.selfSessionId !== null) this.scheduleUpdate(run);
                return;
        }
    }

    /**
     * join_call, then `joined` with the sessions it gives: the joiner offers
     * to those. `joined` waits, beside join_call, for the account's bus to
     * subscribe and for a microphone opened ahead (run.mic); one that failed
     * before join_call is sent ends the call without it, one that fails
     * after leaves the session join_call made. Sessions the roster holds
     * beyond them joined meanwhile and offer to the app themselves: they
     * follow as `sessionsAdded`. A join_call that returns after its call
     * ended leaves the session it made. When `request` was superseded
     * meanwhile, `joined` only records the own session: no mesh, offer,
     * ping nor native state, and the queued end sends leave_call. A kept
     * invitation of the joined channel is dropped.
     */
    private async joinCall(run: Run, request?: number): Promise<void> {
        const early = run.mic?.outcome;
        if (early && "failed" in early) {
            await this.inline(CallService.micFailure(early), request);
            return;
        }
        const ready = this.busReady(run.configId);
        this.d.log("join_start", { channelId: run.channelId });
        let result: unknown;
        try {
            result = await this.d.route(run.configId, CALL_ROUTES.join_call, {
                channel_id: run.channelId,
                check_rtc_session_ids: this.roster(run.configId, run.channelId).sessionIds,
                camera: false,
            });
        } catch {
            if (!run.ended) await this.inline({ type: "joinFailed" }, request);
            return;
        }
        const delta = parseRtcStore(result);
        const self = delta.rtc?.selfSessionId ?? null;
        const leave = () => this.d.route(run.configId, CALL_ROUTES.leave_call, { channel_id: run.channelId });
        if (run.ended || this.run !== run) {
            if (self !== null) await leave();
            return;
        }
        if (self === null) {
            await this.inline({ type: "joinFailed" }, request);
            return;
        }
        const mic = run.mic ? await run.mic.promise : null;
        await ready;
        if (run.ended || this.run !== run) {
            await leave();
            return;
        }
        if (mic && "failed" in mic) {
            // The reducer has no own session yet, so its end sends no leave_call: the session goes here.
            await leave().catch(() => this.d.log("leave_failed"));
            await this.inline(CallService.micFailure(mic), request);
            return;
        }
        if (mic) run.track = mic.track;
        const entry = delta.channels.find((c) => c.channelId === run.channelId);
        const joinedIds = (entry?.add ?? []).map((s) => s.sessionId).filter((id) => id !== self);
        for (const ch of delta.channels) this.applyChannel(run.configId, ch, false);
        const rows = delta.rtc?.iceServers;
        run.iceRows = Array.isArray(rows) && rows.length > 0 ? rows : null;
        const k = this.kept;
        if (k && k.event.configId === run.configId && k.event.channelId === run.channelId) {
            this.kept = null;
            this.changed();
        }
        await this.inline({ type: "joined", selfSessionId: self, remoteIds: joinedIds, sfu: delta.rtc?.serverInfo != null }, request);
        if (run.ended || (request !== undefined && this.superseded(request))) return;
        this.d.log("joined", { channelId: run.channelId });
        if (this.d.dev) this.watchFirstAudio(run);
        const later = this.roster(run.configId, run.channelId).sessionIds
            .filter((id) => id !== self && !joinedIds.includes(id));
        if (later.length > 0) await this.inline({ type: "sessionsAdded", ids: later }, request);
    }

    private async nativeEffect(
        eff: Extract<CallEffect, { kind: "native" }>,
        step: Step,
        run: Run,
        request?: number,
    ): Promise<void> {
        const n = this.d.native;
        const callId = run.callId;
        switch (eff.op) {
            case "startOutgoing":
            case "reportIncoming": {
                run.nativeBegun = true;
                if (!n) return;
                const session = await this.d.session(run.configId).catch(() => null);
                if (run.ended) return;
                const base = { callId, name: step.snap.name, labels: this.d.labels(), ...(session ? { session } : {}) };
                const inviting = step.snap.invitingSessionId;
                let r: { ok: boolean; ended?: boolean } = { ok: false };
                try {
                    r = eff.op === "startOutgoing"
                        ? await n.startOutgoing(base)
                        : await n.reportIncoming({
                            ...base,
                            silent: step.snap.silent,
                            ...(inviting !== null ? { inviting } : {}),
                        });
                } catch {
                    r = { ok: false };
                }
                if (r.ok || run.ended) return;
                if (r.ended === true) {
                    // Native code holds nothing of this invitation, maybe another call: its end is not sent there.
                    run.nativeBegun = false;
                    await this.inline({ type: "nativeEnded" }, request);
                    return;
                }
                await this.inline({ type: "telecomRefused" }, request);
                return;
            }
            case "setState":
                if (n && run.nativeBegun && eff.state) await n.setState({ callId, state: eff.state, micLive: run.track !== null });
                return;
            case "setMuted":
                if (n && run.nativeBegun) await n.setMuted({ callId, muted: step.snap.muted });
                return;
            case "end":
                if (n && run.nativeBegun) await n.end({ callId, cause: eff.cause ?? "error" });
                return;
        }
    }

    private async mediaEffect(eff: Extract<CallEffect, { kind: "media" }>, run: Run, request?: number): Promise<void> {
        switch (eff.op) {
            case "start": {
                // Opened by answerChannel: joinCall waits for it, takes its track or ends on its failure.
                if (run.mic) return;
                const allowed = await this.d.microphone().catch(() => false);
                if (run.ended) return;
                if (!allowed) {
                    await this.inline({ type: "permissionDenied" }, request);
                    return;
                }
                let track: MediaStreamTrack;
                try {
                    track = await this.media.startAudio();
                } catch (err) {
                    if (run.ended) return;
                    const denied = err instanceof CallMediaError && err.reason === "denied";
                    await this.inline({ type: denied ? "permissionDenied" : "joinFailed" }, request);
                    return;
                }
                // An ended call's media stop already stopped the track this start gets.
                if (run.ended) return;
                run.track = track;
                if (run.mesh) await run.mesh.replaceAudio(track);
                return;
            }
            case "stop":
                this.media.stop();
                run.track = null;
                return;
            case "mute":
            case "unmute":
                run.local.muted = eff.op === "mute";
                this.media.setMuted(run.local.muted);
                run.mesh?.sendInfo();
                return;
            case "hold":
            case "unhold":
                run.local.deaf = eff.op === "hold";
                this.media.setHeld(run.local.deaf);
                run.mesh?.sendInfo();
                return;
        }
    }

    private meshEffect(eff: Extract<CallEffect, { kind: "mesh" }>, step: Step, run: Run): void {
        switch (eff.op) {
            case "connect": {
                const self = step.snap.selfSessionId;
                if (self === null) return;
                if (!run.mesh) run.mesh = this.newMesh(run, self);
                if (eff.ids && eff.ids.length > 0) run.mesh.offerTo(eff.ids, run.sequences.next());
                this.schedulePing(run);
                return;
            }
            case "add":
                // Each later session offers to the app; an offer back would collide with it.
                return;
            case "remove":
                for (const id of eff.ids ?? []) {
                    run.mesh?.remove(id);
                    run.peers.delete(id);
                    this.media.detachRemote(id);
                }
                return;
            case "close":
                run.mesh?.close();
                run.mesh = null;
                run.batcher?.dispose();
                run.batcher = null;
                this.clearHandle(run, "ping");
                this.clearHandle(run, "update");
                return;
        }
    }

    private newMesh(run: Run, self: number): CallMeshLike {
        const batcher = new NotifyBatcher(
            (batch) => this.d.route(run.configId, CALL_ROUTES.notify, { peer_notifications: batch }).then(() => undefined),
            this.d.timers,
        );
        run.batcher = batcher;
        const live = () => !run.ended && this.run === run;
        return this.d.mesh({
            selfId: self,
            channelId: run.channelId,
            iceServers: iceServersOf({ iceServers: run.iceRows ?? false }),
            send: (targets, m) => batcher.push([self, targets, encodeMessage(m)]),
            audioTrack: () => run.track,
            local: () => ({ muted: run.local.muted, deaf: run.local.deaf, talking: run.local.talking, cameraOn: false }),
            knownSequence: (id) => run.known.get(id),
            onRemoteTrack: (id, track) => {
                if (live()) this.media.attachRemote(id, track);
            },
            onPeerState: (id, s) => this.onPeerState(run, id, s),
            onInfo: () => this.changed(),
            onBroadcast: (id, sequence) => {
                if ((run.known.get(id) ?? 0) < sequence) run.known.set(id, sequence);
            },
            timers: this.d.timers,
        });
    }

    /**
     * A peer's state: `up` is a peer up (and the end of every peer failing,
     * when it was); every known peer `recovering` is every peer failing; a
     * closed peer stops playing.
     */
    private onPeerState(run: Run, id: number, s: PeerState): void {
        if (run.ended || this.run !== run) return;
        if (s === "closed") {
            run.peers.delete(id);
            this.media.detachRemote(id);
            return;
        }
        run.peers.set(id, s);
        if (s === "up") {
            if (run.failing) {
                run.failing = false;
                this.fire({ type: "peersRecovered" });
            }
            this.fire({ type: "peerUp", id });
            return;
        }
        if (s === "recovering" && !run.failing && [...run.peers.values()].every((v) => v === "recovering")) {
            run.failing = true;
            this.fire({ type: "allPeersFailing" });
        }
    }

    /** The call ended and its effects ran: its account is reported, and a kept invitation rings. */
    private finished(run: Run): void {
        this.endpoints = [];
        this.endpoint = null;
        for (const listener of [...this.endedListeners]) {
            try {
                listener(run.configId);
            } catch (e: unknown) {
                this.d.log("ended_listener_failed", { error: e instanceof Error ? e.message : String(e) });
            }
        }
        const kept = this.kept;
        if (!kept || !isIdlePhase(this.state) || this.wanted !== null) return;
        this.kept = null;
        if (this.stillInviting(kept)) this.fire(kept.event, (r) => (r.selfPartnerId = kept.selfPartnerId));
        else this.changed();
    }

    private newRun(s: CallSnapshot): Run {
        return {
            callId: callIdOf(s.configId!, s.channelId!),
            configId: s.configId!,
            channelId: s.channelId!,
            ended: false,
            nativeBegun: false,
            track: null,
            mic: null,
            mesh: null,
            batcher: null,
            sequences: new SequenceCounter(),
            known: new Map(),
            peers: new Map(),
            failing: false,
            iceRows: null,
            handles: new Map(),
            local: { talking: false },
            selfPartnerId: null,
        };
    }

    // -- timers --------------------------------------------------------------

    /** A timer of the call `run`: its callback does nothing once that call has ended. */
    private setHandle(run: Run, name: HandleName, ms: number, fn: () => void): void {
        const h = this.d.timers.setTimeout(() => {
            if (run.handles.get(name) !== h) return;
            run.handles.delete(name);
            if (run.ended || this.run !== run) return;
            fn();
        }, ms);
        run.handles.set(name, h);
    }

    private clearHandle(run: Run, name: HandleName): void {
        if (!run.handles.has(name)) return;
        this.d.timers.clearTimeout(run.handles.get(name));
        run.handles.delete(name);
    }

    /** The heartbeat: every PING_MS, ping with the channel's sessions; its answer feeds the roster. */
    private schedulePing(run: Run): void {
        if (run.handles.has("ping")) return;
        this.setHandle(run, "ping", PING_MS, () => void this.ping(run));
    }

    private async ping(run: Run): Promise<void> {
        const self = this.state.selfSessionId;
        if (self !== null) {
            try {
                const result = await this.d.route(run.configId, CALL_ROUTES.ping, {
                    channel_id: run.channelId,
                    rtc_session_id: self,
                    check_rtc_session_ids: this.roster(run.configId, run.channelId).sessionIds,
                });
                if (!run.ended && this.run === run) this.onStoreRtc(run.configId, parseRtcStore(result));
            } catch {
                this.d.log("ping_failed");
            }
        }
        if (!run.ended && this.run === run) this.schedulePing(run);
    }

    /**
     * Development builds: reads the peer stats every FIRST_AUDIO_POLL_MS
     * and logs `first_audio` at the first inbound audio packet of the call,
     * once; the reads stop there or at the call's end.
     */
    private watchFirstAudio(run: Run): void {
        this.setHandle(run, "firstAudio", FIRST_AUDIO_POLL_MS, () => {
            void (run.mesh?.stats() ?? Promise.resolve(new Map<number, PeerStats>())).then((stats) => {
                if (run.ended || this.run !== run) return;
                if ([...stats.values()].some((p) => p.inPackets > 0)) {
                    this.d.log("first_audio", { channelId: run.channelId });
                    return;
                }
                this.watchFirstAudio(run);
            }, () => {
                if (!run.ended && this.run === run) this.watchFirstAudio(run);
            });
        });
    }

    /** One update_and_broadcast UPDATE_DEBOUNCE_MS after the last mute or hold change, with the state then. */
    private scheduleUpdate(run: Run): void {
        this.clearHandle(run, "update");
        this.setHandle(run, "update", UPDATE_DEBOUNCE_MS, () => {
            const self = this.state.selfSessionId;
            if (self === null) return;
            const deaf = run.local.deaf === true;
            this.d.route(run.configId, CALL_ROUTES.update_and_broadcast, {
                session_id: self,
                values: { is_muted: run.local.muted === true || deaf, is_deaf: deaf },
            }).catch(() => this.d.log("update_failed"));
        });
    }

    // -- roster and invitations ----------------------------------------------

    private rosterOf(configId: string, channelId: number, create = false): ChannelRoster | null {
        let byChannel = this.rosters.get(configId);
        if (!byChannel) {
            if (!create) return null;
            byChannel = new Map();
            this.rosters.set(configId, byChannel);
        }
        let r = byChannel.get(channelId);
        if (!r && create) {
            r = { sessions: new Map(), invited: new Set(), inviting: null };
            byChannel.set(channelId, r);
        }
        return r ?? null;
    }

    /**
     * Applies one channel's delta to the roster; a session added or removed
     * is reported (onChange) whatever the call. With `events`, the live
     * call hears of it: the invitation cleared, sessions added or removed
     * (not while joining: join_call's answer gives them), the invitations
     * withdrawn; and an inviting session is considered for ringing.
     */
    private applyChannel(configId: string, ch: RtcStoreDelta["channels"][number], events: boolean): void {
        const r = this.rosterOf(configId, ch.channelId, true)!;
        const before = new Set(r.sessions.keys());
        const invitedBefore = r.invited.size;
        if (ch.replaceSessions) r.sessions.clear();
        for (const id of ch.remove) r.sessions.delete(id);
        for (const s of ch.add) r.sessions.set(s.sessionId, mergeSession(r.sessions.get(s.sessionId), s));
        if (ch.replaceInvited) r.invited.clear();
        for (const id of ch.invitedRemove) r.invited.delete(id);
        for (const id of ch.invitedAdd) r.invited.add(id);
        if (ch.inviting !== undefined) r.inviting = ch.inviting === false ? null : ch.inviting.sessionId;
        const added = [...r.sessions.keys()].filter((id) => !before.has(id));
        const removed = [...before].filter((id) => !r.sessions.has(id));
        // The screens mark a conversation holding a call (the list's badge, « Rejoindre »), the user's or not
        if (added.length > 0 || removed.length > 0) this.changed();
        if (!events) return;

        const k = this.kept;
        if (k && k.event.configId === configId && k.event.channelId === ch.channelId
            && (ch.inviting === false || removed.includes(k.event.invitingSessionId))) {
            this.kept = null;
            this.changed();
        }
        const s = this.state;
        if (!isIdlePhase(s) && s.configId === configId && s.channelId === ch.channelId) {
            if (ch.inviting === false && s.phase === "ringing") this.fire({ type: "inviteCleared" });
            if (this.state.phase !== "joining") {
                const self = this.state.selfSessionId;
                const ids = added.filter((id) => id !== self);
                if (ids.length > 0) {
                    const partner = this.run?.selfPartnerId ?? null;
                    const ownElsewhere = this.state.phase === "ringing" && partner !== null
                        && ids.some((id) => r.sessions.get(id)?.partnerId === partner);
                    this.fire({ type: "sessionsAdded", ids, ...(ownElsewhere ? { ownElsewhere } : {}) });
                }
                if (removed.length > 0) this.fire({ type: "sessionsRemoved", ids: removed });
            }
            if (invitedBefore > 0 && r.invited.size === 0) this.fire({ type: "invitationsWithdrawn" });
        }
        if (ch.inviting) void this.considerInvite(configId, ch.channelId, ch.inviting);
    }

    /**
     * Rings an invitation whose session is in the roster, unless the
     * channel is public or unknown, silently when isSilenced. During
     * another call, or while another one is being placed, it is kept and a
     * busy_invite notice raised. While the app is placing a call in that
     * same channel, it is dropped: that join_call joins the inviting
     * session and cancels the own invitation on the server.
     */
    private async considerInvite(configId: string, channelId: number, inv: RtcSession): Promise<void> {
        const r = this.rosterOf(configId, channelId);
        if (!r || !r.sessions.has(inv.sessionId)) return;
        let info: [CallChannelInfo | null, number | null, number | null, { on: boolean; from: number; to: number }, string | null];
        try {
            info = await Promise.all([
                this.d.channel(configId, channelId),
                this.d.selfMemberId(configId, channelId),
                this.d.selfPartnerId(configId),
                this.d.quiet(configId),
                this.d.globalMute(configId),
            ]);
        } catch {
            return;
        }
        const [ch, selfMemberId, selfPartnerId, quiet, globalMute] = info;
        // The invitation may have been withdrawn while the repository answered.
        if (r.inviting !== inv.sessionId || !r.sessions.has(inv.sessionId)) return;
        if (!ch || ch.channelType === "channel") return;
        const event: InviteEvent = {
            type: "invite",
            configId,
            channelId,
            channelType: ch.channelType,
            invitingSessionId: inv.sessionId,
            selfMemberId,
            name: ch.channelType === "chat" ? inv.name || r.sessions.get(inv.sessionId)?.name || ch.name : ch.name,
            silent: isSilenced({
                muteUntilDt: ch.muteUntilDt,
                globalMuteUntil: globalMute,
                now: this.d.now(),
                quiet,
                alwaysRing: this.d.settings().alwaysRingCalls,
            }),
        };
        const s = this.state;
        const sameCall = !isIdlePhase(s) && s.configId === configId && s.channelId === channelId;
        if (isIdlePhase(s) && this.wanted === callIdOf(configId, channelId)) return;
        if (!sameCall && (!isIdlePhase(s) || this.wanted !== null)) {
            const k = this.kept;
            if (k && k.event.configId === configId && k.event.channelId === channelId
                && k.event.invitingSessionId === inv.sessionId) return;
            this.kept = { event, channelName: ch.name, selfPartnerId };
            if (isIdlePhase(s)) {
                this.notice("busy_invite");
                return;
            }
        }
        this.fire(event, (run) => (run.selfPartnerId = selfPartnerId));
    }

    private stillInviting(k: KeptInvite): boolean {
        const r = this.rosterOf(k.event.configId, k.event.channelId);
        return !!r && r.inviting === k.event.invitingSessionId && r.sessions.has(k.event.invitingSessionId);
    }

    /** `update_and_broadcast` of a session: its mute, deaf and camera flags in the roster. */
    private onSessionUpdate(configId: string, payload: unknown): void {
        const { channelId, data } = (payload ?? {}) as { channelId?: unknown; data?: Record<string, unknown> };
        const r = typeof channelId === "number" ? this.rosterOf(configId, channelId) : null;
        if (!r) return;
        // The session rows read through a channel row that names them, so their member and partner resolve.
        const rows = parseRtcStore({
            ...data,
            "discuss.channel": [{ id: channelId, rtcSessions: [["ADD", sessionRowIds(data)]] }],
        }).channels[0]?.add ?? [];
        let changed = false;
        for (const s of rows) {
            if (!r.sessions.has(s.sessionId)) continue;
            r.sessions.set(s.sessionId, mergeSession(r.sessions.get(s.sessionId), s));
            changed = true;
        }
        if (changed) this.changed();
    }

    // -- native --------------------------------------------------------------

    /**
     * A native event. Only the call wanted or running hears it. An event of
     * another call is a kept event of a call that is over, or of a call
     * native code holds that no page of this process owns (its page was
     * destroyed): a hangup or a reject ends that call natively, `local` or
     * `rejected`, which native code ignores for a call it no longer holds;
     * an Answer while no call is wanted goes to answerChannel only when
     * native code still holds that call (heldCall), so the answer of a call
     * that ended natively (its wait for a page expired) joins nothing;
     * every other event is dropped.
     */
    private onNative(e: CallNativeEvent): void {
        const live = isIdlePhase(this.state) ? this.wanted : callIdOf(this.state.configId!, this.state.channelId!);
        if (e.callId !== live) {
            if (e.type === "hangup" || e.type === "reject") {
                const cause = e.type === "reject" ? "rejected" : "local";
                this.d.native?.end({ callId: e.callId, cause }).catch(() => this.d.log("end_failed"));
            } else if (e.type === "answer" && live === null) {
                void this.answerHeld(e.callId);
            }
            return;
        }
        switch (e.type) {
            case "answer":
                void this.answerRinging();
                return;
            case "reject":
                void (this.state.phase === "ringing" ? this.declineRinging() : this.hangup());
                return;
            case "hangup":
                void (e.cause === "busy" ? this.endRequest({ type: "telecomRefused" }) : this.hangup());
                return;
            case "mute":
                if (typeof e.muted === "boolean") this.setMuted(e.muted);
                return;
            case "hold":
            case "unhold":
                if (!isIdlePhase(this.state)) this.fire({ type: e.type });
                return;
            case "endpoints":
                this.endpoints = e.endpoints ?? [];
                this.changed();
                return;
            case "endpoint":
                this.endpoint = e.endpoint ?? null;
                this.changed();
                return;
            default:
                return;
        }
    }

    /** Joins the call of a kept Answer when native code still holds it and no call is wanted meanwhile. */
    private async answerHeld(callId: string): Promise<void> {
        const target = parseCallId(callId);
        if (!target || !this.d.native) return;
        const held = await this.d.native.heldCall().catch(() => null);
        if (held !== callId || this.wanted !== null || !isIdlePhase(this.state)) return;
        await this.answerChannel(target.configId, target.channelId);
    }

    /**
     * Reports a message to the user (onNotice): a busy invitation names the
     * kept invitation's caller and conversation, any other message the
     * call's `name` when it is not empty.
     */
    private notice(what: NoticeWhat, name = ""): void {
        const k = this.kept;
        const n: CallNotice = what === "busy_invite" && k
            ? { what, name: k.event.name, channel: k.channelName }
            : name ? { what, name } : { what };
        this.onNotice?.(n);
        this.changed();
    }

    private changed(): void {
        this.onChange?.();
    }
}
