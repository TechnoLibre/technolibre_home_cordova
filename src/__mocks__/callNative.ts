/**
 * In-memory fake of CallNative for unit tests. Every call is recorded in
 * `calls` (method and argument, in order); startOutgoing and
 * reportIncoming answer `ok`; with `ended`, reportIncoming answers ok
 * false and ended true, as for an invitation native code ended. `failNext` makes the next call of a method
 * reject the way the bridge does; `emit` plays a native event to the
 * current listeners. takeLaunchAnswer gives `launchAnswer` once, then null.
 * heldCall gives `held`: the call a startOutgoing or reportIncoming
 * answered ok, until an end of it; a test sets it for a call this page never
 * began (a kept answer). endNativeRing ends `held` when `nativeRing`
 * names it with a bus id at or below the one asked.
 */
import type { CallNative, CallNativeEvent, CallWatchStatus } from "../plugins/callPlugin";

type Method = Exclude<keyof CallNative, "onEvent">;

export interface FakeCallNative extends CallNative {
    calls: { method: Method; args: unknown }[];
    /** What startOutgoing and reportIncoming answer; true by default. */
    ok: boolean;
    /** reportIncoming answers {ok: false, ended: true}; false by default. */
    ended: boolean;
    /** The call id the next takeLaunchAnswer gives; null by default. */
    launchAnswer: string | null;
    /** The call id heldCall gives. */
    held: string | null;
    /** The invitation native code rings by itself and the bus id it read it at; null by default. */
    nativeRing: { callId: string; busId: number } | null;
    /** What watchStatus gives; no account by default. */
    watchState: CallWatchStatus;
    /** The next call of method rejects with "ErplibreCall.<method>: <message>". */
    failNext(method: Method, message?: string): void;
    emit(e: CallNativeEvent): void;
    listenerCount(): number;
    /** Calls of one method, their arguments in order. */
    callsOf(method: Method): unknown[];
}

export function fakeCallNative(): FakeCallNative {
    const failures = new Map<Method, string>();
    const listeners = new Set<(e: CallNativeEvent) => void>();

    const record = async (method: Method, args: unknown): Promise<void> => {
        fake.calls.push({ method, args });
        const msg = failures.get(method);
        if (msg !== undefined) {
            failures.delete(method);
            throw new Error(`ErplibreCall.${method}: ${msg}`);
        }
    };

    const fake: FakeCallNative = {
        calls: [],
        ok: true,
        ended: false,
        launchAnswer: null,
        held: null,
        nativeRing: null,
        watchState: { handedOver: false, accounts: [] },
        failNext(method, message = "refused") {
            failures.set(method, message);
        },
        emit(e) {
            for (const fn of [...listeners]) fn(e);
        },
        listenerCount() {
            return listeners.size;
        },
        callsOf(method) {
            return fake.calls.filter((c) => c.method === method).map((c) => c.args);
        },

        async startOutgoing(o) {
            await record("startOutgoing", o);
            if (fake.ok && fake.held === null) fake.held = o.callId;
            return { ok: fake.ok };
        },
        async reportIncoming(o) {
            await record("reportIncoming", o);
            if (fake.ended) return { ok: false, ended: true };
            if (fake.ok && fake.held === null) fake.held = o.callId;
            return { ok: fake.ok };
        },
        async setState(o) {
            await record("setState", o);
        },
        async setMuted(o) {
            await record("setMuted", o);
        },
        async requestEndpoint(o) {
            await record("requestEndpoint", o);
        },
        async end(o) {
            await record("end", o);
            if (fake.held === o.callId) fake.held = null;
        },
        async takeLaunchAnswer() {
            await record("takeLaunchAnswer", undefined);
            const id = fake.launchAnswer;
            fake.launchAnswer = null;
            return id;
        },
        async heldCall() {
            await record("heldCall", undefined);
            return fake.held;
        },
        async watch(o) {
            await record("watch", o);
        },
        async watchStatus() {
            await record("watchStatus", undefined);
            return fake.watchState;
        },
        async endNativeRing(o) {
            await record("endNativeRing", o);
            const r = fake.nativeRing;
            if (!r || r.callId !== o.callId || fake.held !== o.callId || r.busId > o.atMostBusId) return false;
            fake.nativeRing = null;
            fake.held = null;
            return true;
        },
        onEvent(fn) {
            // A wrapper per subscription, so one function subscribed twice stops once per stop.
            const one = (e: CallNativeEvent): void => fn(e);
            listeners.add(one);
            return () => {
                listeners.delete(one);
            };
        },
    };
    return fake;
}
