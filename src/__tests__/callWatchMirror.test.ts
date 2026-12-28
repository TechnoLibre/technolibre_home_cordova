/**
 * The native mirror of the call settings (ErplibreCall.watch): what the
 * page hands to native code so that an invitation rings with no page, sent
 * when it changes, debounced, flushed at once when the app leaves the
 * foreground.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeCallNative } from "../__mocks__/callNative";
import type { ChatChannel, ChatMember, ChatPartner } from "../models/chat";
import type { CallLabels, CallWatchConfig } from "../plugins/callPlugin";
import type { Timers } from "../services/chat/call/callProtocol";
import {
    buildCallWatchConfig,
    CallWatchMirror,
    WATCH_DEBOUNCE_MS,
    type CallWatchSource,
} from "../services/chat/call/callWatchMirror";
import { createCallWatchMirror } from "../services/chat/call/callWiring";
import { chatSettings, setChatSettings } from "../services/chat/chatSettings";

const LABELS: CallLabels = {
    incoming: "Appel entrant", ongoing: "Appel en cours", answer: "Répondre", decline: "Refuser",
    hangup: "Raccrocher", mute: "Couper le micro", unmute: "Rétablir le micro", missed: "Appel manqué",
};

const VOICE = "https://odoo.example.com|alice|db1";
const OTHER = "https://odoo.example.com|bruno|db1";
const SELF = 3;

const channel = (channelId: number, channelType: ChatChannel["channelType"], extra: Partial<ChatChannel> = {}): ChatChannel =>
    ({
        configId: VOICE, channelId, channelType, name: `Conversation ${channelId}`, muteUntilDt: null,
        customChannelName: null, correspondentPartnerId: null, ...extra,
    }) as ChatChannel;

const member = (channelId: number, memberId: number, partnerId: number): ChatMember =>
    ({ configId: VOICE, channelId, memberId, partnerId }) as ChatMember;

/** A source of two accounts: VOICE, with a chat, a muted group and a public channel; OTHER, not voice. */
function source(o: { sid?: string; voice?: string[] } = {}): CallWatchSource & { sid: string } {
    const s = {
        sid: o.sid ?? "sid-1",
        accounts: () => o.voice ?? [VOICE],
        session: async (configId: string) =>
            configId === VOICE ? { odooUrl: "https://odoo.example.com", database: "db1", sessionId: s.sid } : null,
        repo: {
            channels: async () => [
                channel(7, "chat", { correspondentPartnerId: 8 }),
                channel(9, "group", { name: "Équipe", muteUntilDt: "2026-12-30 10:00:00" }),
                channel(12, "channel", { name: "Général" }),
            ],
            members: async (_configId: string, channelId: number) =>
                channelId === 7 ? [member(7, 21, SELF), member(7, 22, 8)] : channelId === 9 ? [member(9, 31, 8)] : [],
            partners: async () => [{ configId: VOICE, partnerId: 8, name: "Bruno Tremblay" } as ChatPartner],
            sourceState: async () => ({
                selfPartnerId: SELF, globalMuteUntil: "2026-12-29 08:00:00", wsVersion: "18.0-7",
                lastBusId: 140, busSeenAt: "2026-12-28T12:00:00.000Z",
            }),
            pushRow: async () => ({ quietOn: true, quietFrom: 1320, quietTo: 420 }),
        } as unknown as CallWatchSource["repo"],
        allowHttp: () => false,
        alwaysRing: () => true,
        labels: () => LABELS,
        locale: () => "fr",
    };
    return s;
}

/** Timers a test drives: run() fires what is due at `now`. */
function manualTimers() {
    let now = 0;
    let next = 1;
    const due = new Map<number, { at: number; fn: () => void }>();
    const timers: Timers = {
        setTimeout: (fn, ms) => {
            const id = next++;
            due.set(id, { at: now + ms, fn });
            return id;
        },
        clearTimeout: (h) => {
            due.delete(h as number);
        },
        now: () => now,
    };
    const advance = (ms: number): void => {
        now += ms;
        for (const [id, t] of [...due]) {
            if (t.at <= now) {
                due.delete(id);
                t.fn();
            }
        }
    };
    return { timers, advance, pending: () => due.size };
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("buildCallWatchConfig", () => {
    it("the config holds only voice accounts, with channel type, mute, member, quiet, alwaysRing and labels", async () => {
        const config = await buildCallWatchConfig(source({ voice: [VOICE, OTHER] }));
        expect(config.labels).toEqual(LABELS);
        // OTHER has no session to hand over: it is left out
        expect(config.accounts.map((a) => a.configId)).toEqual([VOICE]);
        expect(config.accounts[0]).toEqual({
            configId: VOICE,
            odooUrl: "https://odoo.example.com",
            database: "db1",
            sessionId: "sid-1",
            wsVersion: "18.0-7",
            selfPartnerId: SELF,
            globalMuteUntil: "2026-12-29 08:00:00",
            quiet: { on: true, from: 1320, to: 420 },
            alwaysRing: true,
            lastBusId: 140,
            busSeenAt: Date.parse("2026-12-28T12:00:00.000Z"),
            allowHttp: false,
            channels: [
                { id: 7, type: "chat", name: "Bruno Tremblay", muteUntilDt: null, memberId: 21 },
                { id: 9, type: "group", name: "Équipe", muteUntilDt: "2026-12-30 10:00:00", memberId: null },
                { id: 12, type: "channel", name: "", muteUntilDt: null, memberId: null },
            ],
        });
    });

    it("an account the source does not name is not read", async () => {
        const s = source({ voice: [] });
        const channels = vi.spyOn(s.repo, "channels");
        expect((await buildCallWatchConfig(s)).accounts).toEqual([]);
        expect(channels).not.toHaveBeenCalled();
    });
});

describe("CallWatchMirror", () => {
    const mirror = (s: CallWatchSource) => {
        const t = manualTimers();
        const sent: CallWatchConfig[] = [];
        const lines: string[] = [];
        const m = new CallWatchMirror({
            build: () => buildCallWatchConfig(s),
            send: async (c) => {
                sent.push(c);
            },
            timers: t.timers,
            log: (kind, data) => lines.push(JSON.stringify({ kind, ...data })),
        });
        return { m, t, sent, lines };
    };

    it("changes are debounced into one send", async () => {
        const { m, t, sent } = mirror(source());
        m.changed();
        t.advance(WATCH_DEBOUNCE_MS - 1);
        m.changed();
        t.advance(WATCH_DEBOUNCE_MS - 1);
        await settle();
        expect(sent).toHaveLength(0);
        t.advance(1);
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        expect(t.pending()).toBe(0);
    });

    it("the digest suppresses repeats", async () => {
        const { m, sent } = mirror(source());
        await m.flush();
        await m.flush();
        expect(sent).toHaveLength(1);
    });

    it("a new sid re-sends", async () => {
        const s = source();
        const { m, sent } = mirror(s);
        await m.flush();
        s.sid = "sid-2";
        await m.flush();
        expect(sent.map((c) => c.accounts[0].sessionId)).toEqual(["sid-1", "sid-2"]);
    });

    it("flush sends at once and drops the pending debounce", async () => {
        const { m, t, sent } = mirror(source());
        m.changed();
        await m.flush();
        expect(sent).toHaveLength(1);
        expect(t.pending()).toBe(0);
    });

    it("a refused send is sent again at the next change", async () => {
        const s = source();
        const sent: CallWatchConfig[] = [];
        let refuse = true;
        const m = new CallWatchMirror({
            build: () => buildCallWatchConfig(s),
            send: async (c) => {
                if (refuse) throw new Error("ErplibreCall.watch: refused");
                sent.push(c);
            },
            timers: manualTimers().timers,
            log: () => undefined,
        });
        await m.flush();
        refuse = false;
        await m.flush();
        expect(sent).toHaveLength(1);
    });

    it("sends in order: a flush during a send waits for it", async () => {
        const s = source();
        const order: string[] = [];
        let release!: () => void;
        const first = new Promise<void>((r) => (release = r));
        const m = new CallWatchMirror({
            build: () => buildCallWatchConfig(s),
            send: async (c) => {
                order.push(`start ${c.accounts[0].sessionId}`);
                if (c.accounts[0].sessionId === "sid-1") await first;
                order.push(`end ${c.accounts[0].sessionId}`);
            },
            timers: manualTimers().timers,
            log: () => undefined,
        });
        const one = m.flush();
        await vi.waitFor(() => expect(order).toEqual(["start sid-1"]));
        s.sid = "sid-2";
        const two = m.flush();
        await settle();
        expect(order).toEqual(["start sid-1"]);
        release();
        await Promise.all([one, two]);
        expect(order).toEqual(["start sid-1", "end sid-1", "start sid-2", "end sid-2"]);
    });

    it("no session in any callLog line", async () => {
        const s = source();
        const { m, lines } = mirror(s);
        await m.flush();
        s.sid = "sid-2";
        await m.flush();
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) {
            for (const secret of ["sid-1", "sid-2", "odoo.example.com", "db1", "alice", "Bruno"]) expect(line).not.toContain(secret);
        }
    });
});

describe("createCallWatchMirror", () => {
    const wired = () => {
        const native = fakeCallNative();
        const sessions = new Set<(creds: unknown) => void>();
        const stored = vi.fn(async () => ({ sessionId: "sid-1" }));
        const s = source();
        const chat = {
            realtimeSources: () => [VOICE, OTHER],
            sourceOf: async (configId: string) => ({
                configId, creds: { odooUrl: "https://odoo.example.com", database: "db1", username: "alice", password: "pw" },
            }),
            repo: s.repo,
            push: { onQuietHours: null as ((configId: string) => void) | null },
            callWatch: null as unknown,
        };
        const rpc = {
            storedSession: stored,
            getSession: vi.fn(),
            addSessionListener: (fn: (creds: unknown) => void) => {
                sessions.add(fn);
                return () => sessions.delete(fn);
            },
        };
        const t = manualTimers();
        const mirror = createCallWatchMirror({
            chat: chat as never, rpc: rpc as never, native, callable: (configId) => configId === VOICE,
            timers: t.timers, log: () => undefined,
        });
        return { native, sessions, stored, chat, rpc, t, mirror };
    };

    beforeEach(() => vi.stubGlobal("localStorage", new Map() as never));
    afterEach(() => vi.unstubAllGlobals());

    it("is the chat's call watch, and reads the voice accounts' stored sessions without logging in", async () => {
        const w = wired();
        expect(w.chat.callWatch).toBe(w.mirror);
        await w.mirror.flush();
        const [config] = w.native.callsOf("watch") as CallWatchConfig[];
        expect(config.accounts.map((a) => a.configId)).toEqual([VOICE]);
        expect(config.accounts[0].sessionId).toBe("sid-1");
        expect(w.rpc.getSession).not.toHaveBeenCalled();
        w.mirror.dispose();
    });

    it("a stored or forgotten session flushes at once; quiet hours and the settings wait for the debounce", async () => {
        const w = wired();
        w.stored.mockResolvedValue({ sessionId: "sid-2" });
        for (const fn of w.sessions) fn({});
        await vi.waitFor(() => expect(w.native.callsOf("watch")).toHaveLength(1));
        w.stored.mockResolvedValue({ sessionId: "sid-3" });
        w.chat.push.onQuietHours?.(VOICE);
        setChatSettings({ ...chatSettings(), alwaysRingCalls: true });
        await settle();
        expect(w.native.callsOf("watch")).toHaveLength(1);
        w.t.advance(WATCH_DEBOUNCE_MS);
        await vi.waitFor(() => expect(w.native.callsOf("watch")).toHaveLength(2));
        w.mirror.dispose();
        expect(w.sessions.size).toBe(0);
        expect(w.chat.callWatch).toBeNull();
    });
});
