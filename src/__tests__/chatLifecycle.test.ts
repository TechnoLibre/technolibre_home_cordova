// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

import { ChatLifecycle } from "../services/chat/chatLifecycle";

function fake(maybePurge: any = vi.fn().mockResolvedValue(null)) {
    return {
        startRealtime: vi.fn().mockResolvedValue(undefined),
        stopRealtime: vi.fn(),
        attachments: { maybePurge },
        push: { newSession: vi.fn(), dropSession: vi.fn().mockResolvedValue(undefined) },
        needsPassword: vi.fn().mockResolvedValue(false),
        pushActions: { start: vi.fn(), drain: vi.fn().mockResolvedValue({ applied: [], kept: [] }) },
        noteAppState: vi.fn(),
    } as any;
}

describe("ChatLifecycle purge schedule", () => {
    it("coming to the foreground checks the purge", () => {
        const chat = fake();
        (new ChatLifecycle(chat) as any).follow(true);
        expect(chat.attachments.maybePurge).toHaveBeenCalledTimes(1);
        expect(chat.startRealtime).toHaveBeenCalled();
    });

    it("coming to the foreground starts a new push session, going to the background does not", () => {
        const chat = fake();
        const lifecycle = new ChatLifecycle(chat) as any;
        lifecycle.follow(false);
        expect(chat.push.newSession).not.toHaveBeenCalled();
        lifecycle.follow(true);
        expect(chat.push.newSession).toHaveBeenCalledTimes(1);
    });

    it("coming to the foreground drains the native actions once the accounts are loaded", async () => {
        const chat = fake();
        let loaded!: () => void;
        chat.startRealtime.mockReturnValue(new Promise<void>((r) => { loaded = r; }));
        (new ChatLifecycle(chat) as any).follow(true);
        await Promise.resolve();
        expect(chat.pushActions.drain).not.toHaveBeenCalled();
        loaded();
        await vi.waitFor(() => expect(chat.pushActions.drain).toHaveBeenCalledTimes(1));
    });

    it("a failed realtime start still drains, going to the background does not", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const chat = fake();
        chat.startRealtime.mockRejectedValue(new Error("offline"));
        const lifecycle = new ChatLifecycle(chat) as any;
        lifecycle.follow(false);
        expect(chat.pushActions.drain).not.toHaveBeenCalled();
        lifecycle.follow(true);
        await vi.waitFor(() => expect(chat.pushActions.drain).toHaveBeenCalledTimes(1));
    });

    it("going to the background does not", () => {
        const chat = fake();
        (new ChatLifecycle(chat) as any).follow(false);
        expect(chat.attachments.maybePurge).not.toHaveBeenCalled();
        expect(chat.stopRealtime).toHaveBeenCalled();
    });

    it("a purge that fails does not stop the realtime", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const chat = fake(vi.fn().mockRejectedValue(new Error("disk")));
        (new ChatLifecycle(chat) as any).follow(true);
        await Promise.resolve();
        expect(chat.startRealtime).toHaveBeenCalled();
    });

    it("a rename moves the push to the new id even when resuming the uploads fails", async () => {
        const chat = {
            ...fake(),
            resumeUploads: vi.fn().mockRejectedValue(new Error("disk")),
            push: { newSession: vi.fn(), rekey: vi.fn().mockResolvedValue(undefined) },
        } as any;
        const apps: any = {};
        new ChatLifecycle(chat).followApplications(apps);
        await expect(apps.afterRename("old", "new")).rejects.toThrow("disk");
        expect(chat.push.rekey).toHaveBeenCalledWith("old", "new");
    });

    it("a rename stops the old id's bus before the uploads are held, so none runs while the rows move", async () => {
        const order: string[] = [];
        const chat = {
            ...fake(),
            stopSourceRealtime: vi.fn((id: string) => { order.push("stop " + id); }),
            pauseUploads: vi.fn(async (from: string, to: string) => { order.push(`pause ${from} ${to}`); }),
        } as any;
        const apps: any = {};
        new ChatLifecycle(chat).followApplications(apps);
        await apps.beforeRename("old", "new");
        expect(order).toEqual(["stop old", "pause old new"]);
    });

    it("an edit that leaves its id behind erases that id's chat; a rename only stops its bus", async () => {
        const chat = {
            ...fake(),
            forgetSource: vi.fn().mockResolvedValue(undefined),
            stopSourceRealtime: vi.fn(),
            startSourceRealtime: vi.fn().mockResolvedValue(undefined),
        } as any;
        const lifecycle = new ChatLifecycle(chat);
        await lifecycle.applicationsChanged({ kind: "edit", configId: "new", previousConfigId: "old", previousLeft: true, realtimeRelevant: true });
        expect(chat.forgetSource).toHaveBeenCalledWith("old");
        await lifecycle.applicationsChanged({ kind: "edit", configId: "moved", previousConfigId: "new", realtimeRelevant: true });
        expect(chat.forgetSource).toHaveBeenCalledTimes(1);
        expect(chat.stopSourceRealtime).toHaveBeenCalledWith("new");
    });

    it("an edit that leaves a paired account without a password drops its native session copy", async () => {
        const chat = {
            ...fake(),
            stopSourceRealtime: vi.fn(),
            startSourceRealtime: vi.fn().mockResolvedValue(undefined),
        } as any;
        const lifecycle = new ChatLifecycle(chat);
        await lifecycle.applicationsChanged({ kind: "edit", configId: "kept", realtimeRelevant: true });
        expect(chat.push.dropSession).not.toHaveBeenCalled();
        chat.needsPassword.mockResolvedValue(true);
        await lifecycle.applicationsChanged({ kind: "edit", configId: "keyed", realtimeRelevant: true });
        expect(chat.needsPassword).toHaveBeenLastCalledWith("keyed");
        expect(chat.stopSourceRealtime).toHaveBeenCalledWith("keyed");
        expect(chat.push.dropSession).toHaveBeenCalledWith("keyed");
        await lifecycle.applicationsChanged({ kind: "add", configId: "added", realtimeRelevant: true });
        expect(chat.push.dropSession).toHaveBeenCalledTimes(1);
    });
});

describe("ChatLifecycle call watch mirror", () => {
    const watch = () => ({ changed: vi.fn(), flush: vi.fn().mockResolvedValue(undefined) });

    it("going to the background flushes the mirror at once, the foreground does not", () => {
        const chat = { ...fake(), callWatch: watch() };
        const lifecycle = new ChatLifecycle(chat) as unknown as { follow(isActive: boolean): void };
        lifecycle.follow(true);
        expect(chat.callWatch.flush).not.toHaveBeenCalled();
        lifecycle.follow(false);
        expect(chat.callWatch.flush).toHaveBeenCalledTimes(1);
        expect(chat.callWatch.changed).not.toHaveBeenCalled();
    });

    it("an application added, edited or deleted flushes the mirror once the chat followed it", async () => {
        const chat = {
            ...fake(),
            callWatch: watch(),
            forgetSource: vi.fn().mockResolvedValue(undefined),
            stopSourceRealtime: vi.fn(),
            startSourceRealtime: vi.fn().mockResolvedValue(undefined),
        };
        const lifecycle = new ChatLifecycle(chat);
        await lifecycle.applicationsChanged({ kind: "delete", configId: "gone", realtimeRelevant: true });
        expect(chat.forgetSource).toHaveBeenCalledWith("gone");
        expect(chat.callWatch.flush).toHaveBeenCalledTimes(1);
        await lifecycle.applicationsChanged({ kind: "edit", configId: "kept", realtimeRelevant: true });
        expect(chat.callWatch.flush).toHaveBeenCalledTimes(2);
        await lifecycle.applicationsChanged({ kind: "edit", configId: "kept", realtimeRelevant: false });
        expect(chat.callWatch.flush).toHaveBeenCalledTimes(2);
    });
});

describe("ChatLifecycle bus diagnostics", () => {
    it("each transition is written on the buses before they stop or start", () => {
        const chat = fake();
        const order: string[] = [];
        chat.noteAppState.mockImplementation((active: boolean) => order.push(active ? "note foreground" : "note background"));
        chat.stopRealtime.mockImplementation(() => order.push("stop"));
        chat.startRealtime.mockImplementation(async () => { order.push("start"); });
        const lifecycle = new ChatLifecycle(chat);
        (lifecycle as unknown as { follow(isActive: boolean): void }).follow(false);
        (lifecycle as unknown as { follow(isActive: boolean): void }).follow(true);
        expect(order).toEqual(["note background", "stop", "note foreground", "start"]);
    });

    it("hands the chat its app state: foreground and the kept accounts", () => {
        const chat = fake();
        const lifecycle = new ChatLifecycle(chat);
        expect(chat.appState).toBe(lifecycle);
        (lifecycle as unknown as { follow(isActive: boolean): void }).follow(true);
        expect(chat.appState.isActive()).toBe(true);
    });
});

/** Plays an app state change, as appStateChange would. */
const follow = (lifecycle: ChatLifecycle, isActive: boolean): void =>
    (lifecycle as unknown as { follow(isActive: boolean): void }).follow(isActive);

describe("ChatLifecycle background bus (calls)", () => {
    const VOICE = { voice: true, video: false };
    const OFF = { voice: false, video: false };

    /** A chat with running buses of `majors` (account → server major) and a call service whose live account is `live`. */
    function callChat(majors: Record<string, number | null>, live: string | null = null) {
        const listeners: ((configId: string) => void)[] = [];
        const calls = {
            liveConfigId: vi.fn(() => live),
            addEndedListener: vi.fn((listener: (configId: string) => void) => {
                listeners.push(listener);
                return () => undefined;
            }),
        };
        const chat = {
            ...fake(),
            calls,
            stopSourceRealtime: vi.fn(),
            realtimeSources: vi.fn(() => Object.keys(majors)),
            serverMajor: vi.fn((id: string) => majors[id] ?? null),
        };
        return {
            chat,
            calls,
            setLive: (id: string | null) => calls.liveConfigId.mockReturnValue(id),
            /** Reports a call's end to every listener, as CallService does. */
            end: (configId: string) => listeners.forEach((l) => l(configId)),
        };
    }

    /** The set of accounts the last stopRealtime kept. */
    const kept = (chat: { stopRealtime: { mock: { calls: unknown[][] } } }): string[] => {
        const last = chat.stopRealtime.mock.calls.at(-1)?.[0] as { keep?: ReadonlySet<string> } | undefined;
        return [...(last?.keep ?? [])].sort();
    };

    beforeEach(() => vi.stubGlobal("RTCPeerConnection", function RTCPeerConnection() {}));
    afterEach(() => vi.unstubAllGlobals());

    it("background keeps the call account's bus", () => {
        const { chat } = callChat({ a: 17, b: 17 }, "a");
        follow(new ChatLifecycle(chat as never, VOICE), false);
        expect(kept(chat)).toEqual(["a"]);
    });

    it("background keeps the bus of call-capable accounts", () => {
        const { chat } = callChat({ a18: 18, a17: 17, unknown: null });
        const lifecycle = new ChatLifecycle(chat as never, VOICE);
        follow(lifecycle, false);
        expect(kept(chat)).toEqual(["a18"]);
        expect(lifecycle.isActive()).toBe(false);
        expect([...lifecycle.callKeep()]).toEqual(["a18"]);
    });

    it("background keeps no call-capable bus without RTCPeerConnection", () => {
        vi.stubGlobal("RTCPeerConnection", undefined);
        const { chat } = callChat({ a18: 18 });
        follow(new ChatLifecycle(chat as never, VOICE), false);
        expect(kept(chat)).toEqual([]);
    });

    it("voice off in the build stops every bus in background as today", () => {
        const { chat } = callChat({ a18: 18, a17: 17 });
        follow(new ChatLifecycle(chat as never, OFF), false);
        expect(chat.stopRealtime).toHaveBeenCalledTimes(1);
        expect(kept(chat)).toEqual([]);
    });

    it("voice off in the build still keeps a live call's bus", () => {
        const { chat } = callChat({ a18: 18 }, "a18");
        follow(new ChatLifecycle(chat as never, OFF), false);
        expect(kept(chat)).toEqual(["a18"]);
    });

    it("a call ending in the background keeps a call-capable account's bus", () => {
        const { chat, end, setLive } = callChat({ a18: 18 }, "a18");
        follow(new ChatLifecycle(chat as never, VOICE), false);
        setLive(null);
        end("a18");
        expect(chat.stopSourceRealtime).not.toHaveBeenCalled();
    });

    it("a call ending in the background stops the bus of an account that is not call-capable", () => {
        const { chat, end, setLive } = callChat({ a17: 17 }, "a17");
        follow(new ChatLifecycle(chat as never, OFF), false);
        expect(kept(chat)).toEqual(["a17"]);
        setLive(null);
        end("a17");
        expect(chat.stopSourceRealtime).toHaveBeenCalledWith("a17");
    });

    it("a call ending in the foreground stops no bus", () => {
        const { chat, end, setLive } = callChat({ a17: 17 }, "a17");
        const lifecycle = new ChatLifecycle(chat as never, OFF);
        follow(lifecycle, true);
        expect(lifecycle.isActive()).toBe(true);
        setLive(null);
        end("a17");
        expect(chat.stopSourceRealtime).not.toHaveBeenCalled();
    });
});
