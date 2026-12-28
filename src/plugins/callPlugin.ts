import { Capacitor, registerPlugin } from "@capacitor/core";
import type { PluginListenerHandle } from "@capacitor/core";
import type { EndCause } from "../services/chat/call/callMachine";

/** An audio route of the call: "earpiece", "speaker", "wired", or "bt:<n>" for a Bluetooth device. */
export interface CallEndpoint {
    id: string;
    kind: "earpiece" | "speaker" | "wired" | "bluetooth";
    /** The Bluetooth device's name ("Bluetooth" when unreadable); "" for the other kinds, labelled by the app. */
    name: string;
}

/** The texts of the call notifications and their actions, in the app's language. */
export interface CallLabels {
    incoming: string;
    ongoing: string;
    answer: string;
    decline: string;
    hangup: string;
    mute: string;
    unmute: string;
    missed: string;
}

/**
 * The account session of a call, handed to native code so that it can send
 * leave_call itself when the app is swiped away during the call. Native
 * code keeps it in memory for that call only: never written, never logged,
 * dropped at the call's end.
 */
export interface CallSession {
    odooUrl: string;
    database: string;
    sessionId: string;
}

/**
 * One conversation of an account native code watches: its type, its name
 * as the list shows it ("" for a public channel, which never rings), its
 * mute end, and the own member id (null when the cache holds none).
 */
export interface CallWatchChannel {
    id: number;
    type: "chat" | "group" | "channel";
    name: string;
    muteUntilDt: string | null;
    memberId: number | null;
}

/**
 * What native code needs to ring an invitation of one voice account while
 * no page listens: the account's session (kept in memory, never written,
 * never logged), its websocket version, the silent rules of the page
 * (isSilenced: mutes, quiet hours, alwaysRing), its last bus id and when
 * a delivery last reached it (epoch ms, 0 for none), the « Autoriser
 * http » option, and its conversations.
 */
export interface CallWatchAccount {
    configId: string;
    odooUrl: string;
    database: string;
    sessionId: string;
    wsVersion: string | null;
    selfPartnerId: number | null;
    globalMuteUntil: string | null;
    quiet: { on: boolean; from: number; to: number };
    alwaysRing: boolean;
    lastBusId: number;
    busSeenAt: number;
    allowHttp: boolean;
    channels: CallWatchChannel[];
}

/** The voice accounts native code watches, and the notification texts in the page's language. */
export interface CallWatchConfig {
    accounts: CallWatchAccount[];
    labels: CallLabels;
}

/**
 * What the native call watch does now, for the bus view: whether a page
 * was ever destroyed (handedOver), then per watched account its owner
 * ("page": a page owns its bus; "native": watched natively; "stopped": a
 * dead session or a refused version; "waiting": neither yet), its socket,
 * the highest bus id read, and the invitations it rings natively.
 * configId is the account's own id, which names its server, login and
 * database: never logged; the copied diagnostic masks it (chatBusReport).
 */
export interface CallWatchStatus {
    handedOver: boolean;
    accounts: {
        configId: string;
        state: "page" | "native" | "stopped" | "waiting";
        socket: "open" | "opening" | "none";
        floor: number;
        ringing: number;
    }[];
}

/**
 * What native code reports about a call: the user's choice in a
 * notification or the system UI (answer, reject, hangup, mute, hold,
 * unhold, silence), and the audio routes (endpoints: the list; endpoint:
 * the id of the current one). A hangup carries cause "busy" when Telecom
 * refused the call because another one holds the line.
 */
export type CallNativeEvent = {
    callId: string;
    type: "answer" | "reject" | "hangup" | "mute" | "hold" | "unhold" | "endpoints" | "endpoint" | "silence";
    cause?: EndCause;
    muted?: boolean;
    endpoints?: CallEndpoint[];
    endpoint?: string;
};

/**
 * The native side of calls (ErplibreCall): one self-managed Telecom call at
 * a time, its foreground service and notifications. A rejection is an
 * Error whose message starts with "ErplibreCall.<method>:".
 */
export interface CallNative {
    /**
     * Places the outgoing call; ok false when Telecom refuses it or another
     * call holds the line. The call already held under the same id answers
     * ok true and is left as it is, as for a page reloaded mid-call.
     * Without a session, native code cannot send leave_call itself.
     */
    startOutgoing(o: { callId: string; name: string; labels: CallLabels; session?: CallSession }): Promise<{ ok: boolean }>;
    /**
     * Rings for an invitation (silent: a notification without ringing);
     * ok false as for startOutgoing. The session serves the call once
     * answered, from the app or from the notification. `inviting` is the
     * inviting session: with it, an invitation native code already ended
     * in this process (declined or missed with no page, say) answers ok
     * false and ended true, and nothing rings or changes natively.
     */
    reportIncoming(o: {
        callId: string;
        name: string;
        silent: boolean;
        labels: CallLabels;
        session?: CallSession;
        inviting?: number;
    }): Promise<{ ok: boolean; ended?: boolean }>;
    /** The call's state; micLive says whether the foreground service holds the microphone. */
    setState(o: { callId: string; state: "dialing" | "connecting" | "active" | "held"; micLive: boolean }): Promise<void>;
    setMuted(o: { callId: string; muted: boolean }): Promise<void>;
    /** Asks for the audio route of id endpointId, one of the last endpoints event. */
    requestEndpoint(o: { callId: string; endpointId: string }): Promise<void>;
    /** Ends the call with its cause, removes its notifications and forgets its session. */
    end(o: { callId: string; cause: EndCause }): Promise<void>;
    /** Listens to the call events; the function returned stops listening. */
    onEvent(fn: (e: CallNativeEvent) => void): () => void;
    /**
     * The call id of the Answer that created the app's activity (a call
     * notification answered while no page was open), null without one.
     * Given once: a second call is null. Only the call native code still
     * holds counts. The same Answer also reaches onEvent as a kept
     * "answer" event.
     */
    takeLaunchAnswer(): Promise<string | null>;
    /**
     * The id of the call native code holds now, null without one. A kept
     * "answer" event joins only the call held when it is read: the call of
     * an answer kept past its end is no longer held.
     */
    heldCall(): Promise<string | null>;
    /**
     * Hands native code the accounts it watches, replacing the last ones;
     * no accounts drops them all, their sessions with them.
     */
    watch(config: CallWatchConfig): Promise<void>;
    /**
     * Ends as cancelled the invitation native code rings by itself (no page
     * reported it) in callId, the call it holds, when native code read it at
     * or below the bus id atMostBusId; true when it did. A page's load as of
     * that bus id that no longer holds the invitation asks it: the caller
     * hung up while no page heard. A later invitation, or one a page
     * reported or answered, is left as it is.
     */
    endNativeRing(o: { callId: string; atMostBusId: number }): Promise<boolean>;
    /** What the native call watch does now (CallWatchStatus). */
    watchStatus(): Promise<CallWatchStatus>;
}

/** The plugin as Capacitor registers it: events come through addListener("callEvent"). */
export type CallPluginApi = Omit<CallNative, "onEvent" | "takeLaunchAnswer" | "heldCall" | "endNativeRing" | "watchStatus"> & {
    watchStatus(): Promise<Partial<CallWatchStatus>>;
    takeLaunchAnswer(): Promise<{ callId?: string | null }>;
    heldCall(): Promise<{ callId?: string | null }>;
    endNativeRing(o: { callId: string; atMostBusId: number }): Promise<{ ended?: boolean }>;
    addListener(event: "callEvent", fn: (e: CallNativeEvent) => void): Promise<PluginListenerHandle>;
};

/** The id of the call of a channel of an account, as native code knows it: "<configId>/<channelId>". */
export function callId(configId: string, channelId: number): string {
    return `${configId}/${channelId}`;
}

/** The account and channel of a call id (callId's inverse), or null when it is not one. */
export function parseCallId(id: string): { configId: string; channelId: number } | null {
    const at = id.lastIndexOf("/");
    if (at <= 0) return null;
    const tail = id.slice(at + 1);
    const channelId = Number(tail);
    return tail !== "" && Number.isInteger(channelId) ? { configId: id.slice(0, at), channelId } : null;
}

function failure(method: string, e: unknown): Error {
    const msg = e instanceof Error ? e.message : String(e);
    const err = new Error(`ErplibreCall.${method}: ${msg}`);
    const code = (e as { code?: unknown } | null)?.code;
    if (code !== undefined) (err as Error & { code?: unknown }).code = code;
    return err;
}

async function bridged<T>(method: string, run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (e: unknown) {
        throw failure(method, e);
    }
}

/**
 * CallNative over a registered plugin; exported for the tests. onEvent's
 * stop function works before the native listener is registered too: no
 * event reaches fn after it, and the listener is removed once it exists.
 */
export function createCallNative(p: CallPluginApi): CallNative {
    const done = async (method: string, run: () => Promise<unknown>): Promise<void> => {
        await bridged(method, run);
    };
    return {
        startOutgoing: (o) => bridged("startOutgoing", () => p.startOutgoing(o)),
        reportIncoming: (o) => bridged("reportIncoming", () => p.reportIncoming(o)),
        setState: (o) => done("setState", () => p.setState(o)),
        setMuted: (o) => done("setMuted", () => p.setMuted(o)),
        requestEndpoint: (o) => done("requestEndpoint", () => p.requestEndpoint(o)),
        end: (o) => done("end", () => p.end(o)),
        watch: (o) => done("watch", () => p.watch(o)),
        endNativeRing: async (o) => (await bridged("endNativeRing", () => p.endNativeRing(o)))?.ended === true,
        watchStatus: async () => {
            const r = await bridged("watchStatus", () => p.watchStatus());
            return { handedOver: r?.handedOver === true, accounts: Array.isArray(r?.accounts) ? r.accounts : [] };
        },
        takeLaunchAnswer: async () => {
            const r = await bridged("takeLaunchAnswer", () => p.takeLaunchAnswer());
            return typeof r?.callId === "string" && r.callId !== "" ? r.callId : null;
        },
        heldCall: async () => {
            const r = await bridged("heldCall", () => p.heldCall());
            return typeof r?.callId === "string" && r.callId !== "" ? r.callId : null;
        },
        onEvent(fn) {
            let stopped = false;
            const handle = p.addListener("callEvent", (e) => {
                if (!stopped) fn(e);
            });
            // A plugin that cannot listen delivers no event; the stop function stays harmless.
            handle.catch(() => undefined);
            return () => {
                if (stopped) return;
                stopped = true;
                handle.then((h) => h.remove()).catch(() => undefined);
            };
        },
    };
}

/** The native calls, or null off a native platform (browser, tests). */
export const callNative: CallNative | null = Capacitor.isNativePlatform()
    ? createCallNative(registerPlugin<CallPluginApi>("ErplibreCall"))
    : null;
