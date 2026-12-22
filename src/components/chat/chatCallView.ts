/**
 * What the call screens (the call screen, the call bar, the ringing
 * overlay, the call settings) read of the app's call, and how they follow
 * it. The call service is `env.syncService.chat.calls`, null while the
 * build ships no call kind (CALL_BUILD): every screen then shows nothing.
 * The service reports each change through Events.CALL_CHANGED and each
 * message for the user through Events.CALL_NOTICE (wired in app.ts); a
 * screen follows them from setup to destroy (followCall).
 */
import { onWillDestroy, type Component } from "@odoo/owl";

import { Events } from "../../constants/events";
import { IDLE, type CallSnapshot } from "../../services/chat/call/callMachine";
import type { CallNotice, CallService } from "../../services/chat/call/callService";

/** The call screen's path. */
export const CALL_PATH = "/chat/call";

/**
 * A message the call bar shows (Events.CALL_NOTICE): one of the call
 * service, or `already_in_call` from placeCall.
 */
export type CallBarNotice = CallNotice | { what: "already_in_call"; name?: string };

/** The app's call service, null while the build ships no call. */
export function callsOf(env: { syncService?: { chat?: { calls?: CallService | null } } } | undefined): CallService | null {
    return env?.syncService?.chat?.calls ?? null;
}

/** The call as the service last left it; idle in a build without calls. */
export function snapshotOf(env: Parameters<typeof callsOf>[0]): CallSnapshot {
    return callsOf(env)?.snapshot ?? IDLE;
}

/** No call: the snapshot is idle (an end leaves it idle with its cause). */
export function noCall(s: CallSnapshot): boolean {
    return s.phase === "idle" || s.phase === "ended";
}

/** Whether the snapshot is the call of the channel, from its invitation or start to its end. */
export function isCallOf(s: CallSnapshot, configId: string, channelId: number): boolean {
    return !noCall(s) && s.configId === configId && s.channelId === channelId;
}

/**
 * The i18n key of the line under the call's name, null while the duration
 * stands there (active): « Appel… » while the app places the call and waits
 * for someone, « Connexion… » once a session is there or after an answer,
 * « Reconnexion… », « En attente » on hold, « Appel entrant » while it rings.
 */
export function phaseKey(s: CallSnapshot): string | null {
    switch (s.phase) {
        case "joining":
            return s.invitingSessionId !== null ? "chat.call_connecting" : "chat.call_calling";
        case "waiting":
            return "chat.call_calling";
        case "connecting":
            return "chat.call_connecting";
        case "reconnecting":
            return "chat.call_reconnecting";
        case "held":
            return "chat.call_held";
        case "ringing":
            return "chat.call_notify_incoming";
        default:
            return null;
    }
}

/** A duration as « m:ss », or « h:mm:ss » from one hour. */
export function callDuration(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = String(total % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/**
 * When the call first had a peer up: the moment a screen first saw it
 * `everActive`, kept per call (account and channel) until the call ends.
 * One clock for every screen, so the bar and the call screen show the same
 * duration.
 */
export class CallClock {
    private key: string | null = null;
    private at: number | null = null;

    /** The start of the call's duration, null before a peer was ever up or without a call. */
    since(s: CallSnapshot, now: number): number | null {
        if (noCall(s)) {
            this.key = null;
            this.at = null;
            return null;
        }
        const key = `${s.configId}/${s.channelId}`;
        if (key !== this.key) {
            this.key = key;
            this.at = null;
        }
        if (s.everActive && this.at === null) this.at = now;
        return this.at;
    }
}

/** The app's one call clock. */
export const callClock = new CallClock();

/** Up to two initials of a name, for an avatar without picture. */
export function initialsOf(name: string): string {
    const words = name.trim().split(/\s+/).filter(Boolean);
    return words.slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
}

/**
 * « Démarrer un appel », « Rejoindre », « Appeler » for a conversation:
 * - the app's call is this conversation's: the call screen opens on it;
 * - no call runs: the conversation's call starts, or is joined, and the
 *   call screen opens;
 * - the app's call is another conversation's, and this one's invitation
 *   waits during it (busyInvite): the invitation is answered, which hangs
 *   the running call up first, and the call screen opens;
 * - the app's call is another conversation's otherwise: nothing starts,
 *   nothing opens, and the call bar says a call is already running
 *   (`already_in_call` on `bus`).
 * True in each of these cases. A conversation not on the server yet (a
 * negative id) has no call: false, nothing done.
 */
export function placeCall(
    calls: CallService | null,
    configId: string,
    channelId: number,
    navigate: (url: string) => void,
    bus: { trigger(name: string, detail?: unknown): void },
): boolean {
    if (!calls || channelId <= 0) return false;
    const s = calls.snapshot;
    if (!noCall(s) && !isCallOf(s, configId, channelId)) {
        const busy = calls.busyInvite();
        if (busy?.configId !== configId || busy.channelId !== channelId) {
            const notice: CallBarNotice = { what: "already_in_call" };
            bus.trigger(Events.CALL_NOTICE, notice);
            return true;
        }
        void calls.answer();
    } else if (noCall(s)) {
        void calls.start(configId, channelId);
    }
    navigate(CALL_PATH);
    return true;
}

/**
 * From now to the component's destroy, `onChange` runs at each change of
 * the call, and `onNotice` (when given) with each message for the user.
 */
export function followCall(
    component: Component,
    onChange: () => void,
    onNotice?: (detail: unknown) => void,
): void {
    const bus = component.env.eventBus;
    const change = () => onChange();
    const notice = (ev: Event) => onNotice?.((ev as CustomEvent).detail);
    bus.addEventListener(Events.CALL_CHANGED, change);
    if (onNotice) bus.addEventListener(Events.CALL_NOTICE, notice);
    onWillDestroy(() => {
        bus.removeEventListener(Events.CALL_CHANGED, change);
        if (onNotice) bus.removeEventListener(Events.CALL_NOTICE, notice);
    });
}
