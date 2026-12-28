/**
 * The app's CallService, wired to the chat: the account's rtc routes go
 * through its stored web session (OdooRpcClient.callWithAuth + jsonRoute),
 * what the service reads of a conversation, a member, the account's mute
 * and quiet hours comes from the chat's cache (ChatRepository), and the
 * microphone, the peer connections and the audio come from the WebView.
 * Nothing here reaches a server but `route`; nothing reads a server's
 * answer but the service.
 */
import { Capacitor } from "@capacitor/core";

import { getCurrentLocale, t } from "../../../i18n";
import type { CallLabels, CallNative } from "../../../plugins/callPlugin";
import { HardwarePlugin } from "../../../plugins/hardwarePlugin";
import { isHttpAllowed, onHttpPolicyChange } from "../../odoo/httpPolicy";
import type { OdooRpcClient } from "../../odoo/odooRpcClient";
import { displayNameOf } from "../chatNames";
import type { ChatService } from "../chatService";
import { chatSettings, onChatSettingsChange } from "../chatSettings";
import { CALL_BUILD, callVoiceBench, chatCallKinds, type CallKinds } from "./callKinds";
import { CallMedia } from "./callMedia";
import { CallMesh } from "./callMesh";
import { REAL_TIMERS, type Timers } from "./callProtocol";
import { CallService, type CallServiceDeps } from "./callService";
import { buildCallWatchConfig, CallWatchMirror } from "./callWatchMirror";

/** The deps that read the chat's cache and reach the account's server. */
export type ChatCallDeps = Pick<
    CallServiceDeps,
    "route" | "channel" | "selfMemberId" | "selfPartnerId" | "globalMute" | "quiet" | "session" | "busReady"
>;

/**
 * The deps of `chat`'s accounts. `route` rejects for an account that is no
 * longer a source; `session` gives null when no session can be read.
 * `channel` names the conversation as the list shows it (displayNameOf) and
 * gives null for one the cache does not hold; `selfMemberId` is the own
 * member of the conversation, null while the cache holds none. Both read
 * again once the account's queue settled (ChatService.settled) when the
 * cache holds nothing yet: an invitation reaches the call service ahead of
 * the queue, before the delivery that carries it, or the load that reads
 * it, writes a conversation joined meanwhile. `busReady` waits for the
 * account's bus subscription (ChatService.busReady).
 */
export function chatCallDeps(chat: ChatService, rpc: OdooRpcClient): ChatCallDeps {
    const settledRead = async <T>(configId: string, read: () => Promise<T | null>): Promise<T | null> => {
        const first = await read();
        if (first !== null) return first;
        await chat.settled(configId);
        return read();
    };
    return {
        async route(configId, path, params) {
            const src = await chat.sourceOf(configId);
            if (!src) throw new Error("call: the account is no longer configured");
            return rpc.callWithAuth(src.creds, (sid) =>
                rpc.jsonRoute(src.creds.odooUrl, sid, path, params as Record<string, unknown>));
        },
        async channel(configId, channelId) {
            const channel = await settledRead(configId, () => chat.repo.channel(configId, channelId));
            if (!channel) return null;
            const [members, partners, state] = await Promise.all([
                chat.repo.members(configId, channelId),
                chat.repo.partners(configId),
                chat.repo.sourceState(configId),
            ]);
            const byId = new Map(partners.map((p) => [p.partnerId, p]));
            return {
                channelType: channel.channelType,
                name: displayNameOf(channel, members, byId, state.selfPartnerId, getCurrentLocale()),
                muteUntilDt: channel.muteUntilDt,
            };
        },
        selfMemberId(configId, channelId) {
            return settledRead(configId, async () => {
                const self = (await chat.repo.sourceState(configId)).selfPartnerId;
                if (self === null) return null;
                const own = (await chat.repo.members(configId, channelId)).find((m) => m.partnerId === self && m.memberId > 0);
                return own?.memberId ?? null;
            });
        },
        async selfPartnerId(configId) {
            return (await chat.repo.sourceState(configId)).selfPartnerId;
        },
        async globalMute(configId) {
            return (await chat.repo.sourceState(configId)).globalMuteUntil;
        },
        async quiet(configId) {
            const row = await chat.repo.pushRow(configId);
            return { on: row.quietOn, from: row.quietFrom, to: row.quietTo };
        },
        busReady: (configId) => chat.busReady(configId),
        async session(configId) {
            const src = await chat.sourceOf(configId);
            if (!src) return null;
            try {
                const { sessionId } = await rpc.getSession(src.creds);
                return { odooUrl: src.creds.odooUrl, database: src.creds.database, sessionId };
            } catch {
                return null;
            }
        },
    };
}

/** The texts of the call notifications, in the app's language. */
export function callLabels(): CallLabels {
    return {
        incoming: t("chat.call_notify_incoming"),
        ongoing: t("chat.call_notify_ongoing"),
        answer: t("chat.call_answer"),
        decline: t("chat.call_decline"),
        hangup: t("chat.call_hangup"),
        mute: t("chat.call_mute"),
        unmute: t("chat.call_unmute"),
        missed: t("chat.call_notify_missed"),
    };
}

/**
 * Whether the account of `configId` takes voice calls in this build:
 * chatCallKinds with the WebView's RTCPeerConnection and the server major
 * the account's last load read.
 */
export function voiceCallable(chat: ChatService, configId: string, build: Readonly<CallKinds> = CALL_BUILD): boolean {
    const peerConnection = typeof globalThis.RTCPeerConnection === "function";
    return chatCallKinds({ peerConnection, serverMajor: chat.serverMajor(configId) }, build).voice;
}

/**
 * Whether the microphone may be opened: RECORD_AUDIO granted, asked once
 * when it is not. Off a native platform the WebView asks at getUserMedia.
 */
async function microphoneGranted(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return true;
    try {
        if ((await HardwarePlugin.checkPermissions()).microphone === "granted") return true;
        return (await HardwarePlugin.requestPermissions({ permissions: ["microphone"] })).microphone === "granted";
    } catch {
        return false;
    }
}

/**
 * Whether the call service runs in its dev form (CallServiceDeps.dev, the
 * `[call]` timing lines of callLog): in a development build (`mode`, Vite's
 * MODE) and in the m5 bench build (callVoiceBench), whatever its mode, so a
 * `CALL_VOICE=1 npm run build` APK gives first_audio and the other lines.
 */
export function callDev(mode: string, bench: boolean = callVoiceBench()): boolean {
    return mode === "development" || bench;
}

/**
 * The `[call]` timing lines of a dev call service (callDev) on the console,
 * one JSON object per line with its kind and the time in ms; a no-op
 * otherwise.
 */
export function callLog(dev: boolean): (kind: string, data?: Record<string, unknown>) => void {
    return dev
        ? (kind, data) => console.log(`[call] ${JSON.stringify({ kind, t: Date.now(), ...data })}`)
        : () => undefined;
}

/**
 * The app's call service over `chat`, its accounts reached through `rpc`,
 * Android's side through `native`. The talking detector shares one
 * AudioContext, made at the first call; without AudioContext the call runs
 * without it. `dev`: the `[call]` timing lines go to the console and the
 * device tests read the peer stats (CallServiceDeps.dev).
 */
export function createCallService(o: { chat: ChatService; rpc: OdooRpcClient; native: CallNative | null; dev: boolean }): CallService {
    let context: AudioContext | null = null;
    const audioContext = (): AudioContext | null => {
        if (!context && typeof globalThis.AudioContext === "function") {
            try {
                context = new AudioContext();
            } catch {
                context = null;
            }
        }
        return context;
    };
    let media: CallMedia | null = null;
    return new CallService({
        ...chatCallDeps(o.chat, o.rpc),
        native: o.native,
        media: () => (media ??= new CallMedia({
            getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
            audioContext,
            timers: REAL_TIMERS,
            container: () => document.body,
        })),
        mesh: (d) => new CallMesh({ ...d, createPc: (c) => new RTCPeerConnection(c) }),
        microphone: microphoneGranted,
        settings: () => chatSettings(),
        labels: callLabels,
        now: () => new Date(),
        timers: REAL_TIMERS,
        log: callLog(o.dev),
        dev: o.dev,
    });
}

/**
 * The native mirror of the call settings of `chat`'s voice accounts
 * (CallWatchMirror), set as chat.callWatch: the accounts whose bus runs
 * that `callable` accepts (voiceCallable), with the session OdooRpcClient
 * stores for each (never a login). A session stored or forgotten flushes
 * at once, so that a dead or replaced session leaves native code without
 * delay; the quiet hours, the chat settings and « Autoriser http » send
 * after the debounce, as each load end does (ChatService.callWatch).
 * dispose() stops following them and unsets chat.callWatch.
 */
export function createCallWatchMirror(o: {
    chat: ChatService;
    rpc: OdooRpcClient;
    native: CallNative;
    callable: (configId: string) => boolean;
    timers?: Timers;
    log: (kind: string, data?: Record<string, unknown>) => void;
}): CallWatchMirror {
    const { chat, rpc } = o;
    const mirror = new CallWatchMirror({
        build: () => buildCallWatchConfig({
            accounts: () => chat.realtimeSources().filter(o.callable),
            async session(configId) {
                const src = await chat.sourceOf(configId);
                if (!src) return null;
                const stored = await rpc.storedSession(src.creds);
                return stored ? { odooUrl: src.creds.odooUrl, database: src.creds.database, sessionId: stored.sessionId } : null;
            },
            repo: chat.repo,
            allowHttp: isHttpAllowed,
            alwaysRing: () => chatSettings().alwaysRingCalls,
            labels: callLabels,
            locale: getCurrentLocale,
        }),
        send: (config) => o.native.watch(config),
        timers: o.timers ?? REAL_TIMERS,
        log: o.log,
    });
    mirror.onDispose(rpc.addSessionListener(() => {
        void mirror.flush();
    }));
    mirror.onDispose(onChatSettingsChange(() => mirror.changed()));
    mirror.onDispose(onHttpPolicyChange(() => mirror.changed()));
    const quiet = (): void => mirror.changed();
    chat.push.onQuietHours = quiet;
    chat.callWatch = mirror;
    mirror.onDispose(() => {
        if (chat.push.onQuietHours === quiet) chat.push.onQuietHours = null;
        if (chat.callWatch === mirror) chat.callWatch = null;
    });
    return mirror;
}
