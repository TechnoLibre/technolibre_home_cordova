/**
 * The chat's side of calls: the rtc notifications of the bus reach the
 * call service ahead of the account's queue, above the floor of the last
 * load, and the buses of the accounts kept in the background, or already
 * running at a foreground return, are left as they are.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCallNative } from "../__mocks__/callNative";
import type { BusNotification } from "../models/chat";
import type { MeshDeps } from "../services/chat/call/callMesh";
import { parseRtcStore, type RtcStoreDelta, type Timers } from "../services/chat/call/callProtocol";
import { CALL_BUS_TYPES, CallService, type CallMediaLike, type CallMeshLike } from "../services/chat/call/callService";
import { callLabels, chatCallDeps, voiceCallable } from "../services/chat/call/callWiring";
import type { BusTransport } from "../services/chat/chatBus";
import { ChatService, type ChatSource } from "../services/chat/chatService";
import { CapabilityService } from "../services/odoo/capabilityService";
import { OdooRpcClient } from "../services/odoo/odooRpcClient";
import { OutboxService } from "../services/outboxService";
import { createSyncEnv, installLocalStorage, resetMocks, type SyncEnv } from "../testing/syncTestKit";

const TARGET = { url: "https://odoo.example.com", username: "alice", password: "pw", database: "db1" };
const SELF = 3;
/** The inbox bus id of every /mail/data answer of the fake server. */
const LOAD_BUS_ID = 120;

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures", "call");
const fixture = (name: string): Record<string, unknown> =>
    JSON.parse(readFileSync(resolve(FIXTURES, `${name}.json`), "utf-8"));
/** The payload of a captured bus notification. */
const busPayload = (name: string): unknown => fixture(name).payload;

/** A /mail/data answer without any conversation, read as of LOAD_BUS_ID. */
const emptyMailData = () => ({
    Store: {
        inbox: { counter: 0, counter_bus_id: LOAD_BUS_ID, id: "inbox", model: "mail.box" },
        starred: { counter: 0, counter_bus_id: LOAD_BUS_ID, id: "starred", model: "mail.box" },
    },
});

/**
 * An Odoo 18 server for the load: the session of the partner `self`,
 * /mail/data (held while `hold` is set), and true for the rest.
 */
function fakeServer(data: () => unknown = emptyMailData, self = SELF) {
    const paths: string[] = [];
    const posts: { path: string; params: unknown }[] = [];
    const state = { hold: null as Promise<void> | null, data };
    const ok = (result: unknown) => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result }),
        headers: { forEach: () => {} },
    });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { body: string }) => {
        const path = new URL(url).pathname;
        const params = JSON.parse(init.body).params as { method?: string };
        paths.push(path);
        posts.push({ path, params });
        switch (path) {
            case "/web/session/authenticate":
                return ok({ uid: 2, session_id: "sid", server_version_info: [18, 0, 0, "final", 0, ""] });
            case "/web/session/get_session_info":
                return ok({
                    uid: 2, partner_id: self, is_system: false, websocket_worker_version: "18.0-7", is_internal_user: true,
                    server_version_info: [18, 0, 0, "final", 0, ""],
                    storeData: { Store: { internalUserGroupId: 11, settings: { mute_until_dt: false } } },
                });
            case "/mail/data": {
                const answer = state.data();
                if (state.hold) await state.hold;
                return ok(answer);
            }
            case "/web/dataset/call_kw":
                if (params.method === "fields_get") return ok({ body: { type: "html" } });
                return ok(params.method === "search_read" ? [] : true);
            default:
                return ok(true);
        }
    }));
    return { state, posts, loads: () => paths.filter((p) => p === "/mail/data").length };
}

/** A call service that only records what the chat hands it. */
function recordingCalls() {
    const bus: { configId: string; type: string; payload: unknown }[] = [];
    const store: { configId: string; delta: RtcStoreDelta }[] = [];
    const calls = {
        onBus: (configId: string, type: string, payload: unknown) => bus.push({ configId, type, payload }),
        onStoreRtc: (configId: string, delta: RtcStoreDelta) => store.push({ configId, delta }),
        liveConfigId: () => null,
        reconcileLoad: async () => {},
    };
    return { calls: calls as unknown as CallService, bus, store };
}

/** Transports that open nothing, by account, in creation order. */
function transports() {
    const made: Record<string, (BusTransport & { open: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> })[]> = {};
    const transportFor = (configId: string): BusTransport => {
        const t = {
            open: vi.fn(), send: vi.fn(), close: vi.fn(),
            onOpen: () => {}, onMessage: (_: string) => {}, onClose: (_c: number, _r: string) => {},
        };
        (made[configId] ??= []).push(t);
        return t;
    };
    return { made, transportFor };
}

const note = (id: number, type: string, payload: unknown): BusNotification => ({ id, message: { type, payload } });

/** Connects the account's first socket, as the server's open would; settles once subscribe is sent. */
async function connect(made: ReturnType<typeof transports>["made"], configId: string, index = 0): Promise<void> {
    await vi.waitFor(() => expect(made[configId]?.[index]?.open).toHaveBeenCalledTimes(1));
    const t = made[configId][index];
    t.onOpen();
    await vi.waitFor(() => expect(t.send).toHaveBeenCalled());
}

/** What a CallService needs besides the chat: media, mesh and timers that do nothing, the settings, the labels. */
function offlineCallDeps() {
    const none = () => undefined;
    const timers: Timers = { setTimeout: () => 0, clearTimeout: none, now: () => 0 };
    const media: CallMediaLike = {
        startAudio: async () => ({ kind: "audio" }) as MediaStreamTrack,
        setMuted: none, setHeld: none, attachRemote: none, detachRemote: none, stop: none, onTalking: null,
    };
    const mesh: CallMeshLike = {
        offerTo: none, onSignal: async () => {}, remove: none, replaceAudio: async () => {}, sendInfo: none,
        stats: async () => new Map(), close: none,
    };
    return {
        native: fakeCallNative(),
        media: () => media,
        mesh: () => mesh,
        microphone: async () => true,
        settings: () => ({ alwaysRingCalls: false }),
        labels: () => ({ incoming: "", ongoing: "", answer: "", decline: "", hangup: "", mute: "", unmute: "", missed: "" }),
        now: () => new Date(2026, 5, 1, 12, 0),
        timers,
        log: none,
    };
}

describe("ChatService calls", () => {
    let env: SyncEnv;
    let chat: ChatService;

    const build = async (targets = [TARGET]) => {
        env = await createSyncEnv(targets);
        for (const t of targets) await env.db.setApplicationOdooVersion(t.url, t.username, "18.0");
        const rpc = new OdooRpcClient();
        chat = new ChatService(env.db, rpc, new OutboxService(env.db), new CapabilityService(env.db, rpc));
    };
    const source = async (configId = env.configIds[0]): Promise<ChatSource> =>
        (await chat.sources({ online: false })).find((s) => s.configId === configId)!;

    beforeEach(async () => {
        resetMocks();
        installLocalStorage();
        await build();
    });

    afterEach(() => {
        chat.dispose();
        vi.unstubAllGlobals();
    });

    it("rtc bus types reach the call service while the queue is busy", async () => {
        const server = fakeServer();
        const { calls, bus, store } = recordingCalls();
        chat.attachCalls(calls);
        const config = env.configIds[0];
        await chat.load(await source());
        let release!: () => void;
        server.state.hold = new Promise<void>((r) => (release = r));
        const loading = chat.load(await source());
        await vi.waitFor(() => expect(server.loads()).toBe(2));
        const offer = busPayload("peer_notification_offer");
        const inviting = busPayload("record_insert_inviting");
        const applying = chat.applyBus(config, [
            note(LOAD_BUS_ID + 1, CALL_BUS_TYPES[0], offer),
            note(LOAD_BUS_ID + 2, "mail.record/insert", inviting),
            note(LOAD_BUS_ID + 3, "mail.record/insert", { "res.partner": [{ id: 8, name: "Peer" }] }),
        ]);
        // Handed over before the held load lets the queue move
        expect(bus).toEqual([{ configId: config, type: CALL_BUS_TYPES[0], payload: offer }]);
        expect(store).toEqual([{ configId: config, delta: parseRtcStore(inviting) }]);
        release();
        await Promise.all([loading, applying]);
        expect(bus).toHaveLength(1);
        expect(store).toHaveLength(1);
    });

    it("each load end tells the call watch mirror", async () => {
        fakeServer();
        const watch = { changed: vi.fn(), flush: vi.fn().mockResolvedValue(undefined) };
        chat.callWatch = watch;
        await chat.load(await source());
        expect(watch.changed).toHaveBeenCalledTimes(1);
        await chat.load(await source());
        expect(watch.changed).toHaveBeenCalledTimes(2);
        expect(watch.flush).not.toHaveBeenCalled();
    });

    it("replayed invitation below the floor never rings", async () => {
        fakeServer();
        const { calls, store } = recordingCalls();
        chat.attachCalls(calls);
        const config = env.configIds[0];
        await chat.load(await source());
        const inviting = busPayload("record_insert_inviting");
        await chat.applyBus(config, [note(LOAD_BUS_ID - 5, "mail.record/insert", inviting), note(LOAD_BUS_ID, "mail.record/insert", inviting)]);
        expect(store).toEqual([]);
        await chat.applyBus(config, [note(LOAD_BUS_ID + 1, "mail.record/insert", inviting)]);
        expect(store).toHaveLength(1);
        // A frame delivered again (a socket replaying from the last saved id) is below the raised floor
        await chat.applyBus(config, [note(LOAD_BUS_ID + 1, "mail.record/insert", inviting)]);
        expect(store).toHaveLength(1);
    });

    it("load hands /mail/data rtc state to the call service", async () => {
        fakeServer(() => fixture("mail_data_ringing"));
        const offline = offlineCallDeps();
        const native = offline.native;
        const calls = new CallService({
            ...offline,
            route: async () => ({}),
            channel: async () => ({ channelType: "chat", name: "Bench", muteUntilDt: null }),
            selfMemberId: async () => 11,
            selfPartnerId: async () => SELF,
            globalMute: async () => null,
            quiet: async () => ({ on: false, from: 0, to: 0 }),
            session: async () => null,
        });
        chat.attachCalls(calls);
        expect(chat.calls).toBe(calls);
        await chat.load(await source());
        await vi.waitFor(() => expect(calls.snapshot.phase).toBe("ringing"));
        expect(calls.roster(env.configIds[0], 5)).toEqual({ sessionIds: [6], invitingSessionId: 6 });
        expect(native.callsOf("reportIncoming")).toHaveLength(1);
        calls.dispose();
    });

    it("a load ends the held native ring its /mail/data no longer holds, as of the load's bus id", async () => {
        fakeServer();
        const offline = offlineCallDeps();
        const native = offline.native;
        const config = env.configIds[0];
        native.held = `${config}/5`;
        native.nativeRing = { callId: `${config}/5`, busId: LOAD_BUS_ID - 20 };
        const calls = new CallService({
            ...offline,
            route: async () => ({}),
            channel: async () => ({ channelType: "chat", name: "Bench", muteUntilDt: null }),
            selfMemberId: async () => 11,
            selfPartnerId: async () => SELF,
            globalMute: async () => null,
            quiet: async () => ({ on: false, from: 0, to: 0 }),
            session: async () => null,
        });
        chat.attachCalls(calls);
        await chat.load(await source());
        await vi.waitFor(() => expect(native.callsOf("endNativeRing")).toEqual([{ callId: `${config}/5`, atMostBusId: LOAD_BUS_ID }]));
        expect(native.held).toBeNull();
        calls.dispose();
    });

    it("foreground return keeps a running bus", async () => {
        const server = fakeServer();
        const { made, transportFor } = transports();
        const config = env.configIds[0];
        await chat.startRealtime(transportFor);
        await connect(made, config);
        await chat.startRealtime(transportFor);
        await new Promise((r) => setTimeout(r, 20));
        expect(made[config]).toHaveLength(1);
        expect(made[config][0].close).not.toHaveBeenCalled();
        expect(server.loads()).toBe(1);
        expect(chat.realtimeSources()).toEqual([config]);
    });

    it("busReady resolves once the account's bus has subscribed", async () => {
        fakeServer();
        const { made, transportFor } = transports();
        const config = env.configIds[0];
        let ready = false;
        // Asked as the start begins: the start registers before its first await
        const starting = chat.startSourceRealtime(config, transportFor);
        const waiting = chat.busReady(config).then(() => (ready = true));
        await starting;
        await new Promise((r) => setTimeout(r, 20));
        expect(ready).toBe(false);
        await connect(made, config);
        await waiting;
        expect(ready).toBe(true);
        // Subscribed: at once
        await chat.busReady(config);
    });

    it("busReady is at once for an account without a bus, and a stop releases its waiters", async () => {
        fakeServer();
        const { transportFor } = transports();
        const config = env.configIds[0];
        await chat.busReady(config);
        await chat.startRealtime(transportFor);
        const waiting = chat.busReady(config);
        chat.stopSourceRealtime(config);
        await waiting;
    });

    it("busReady is at once for a bus stopped for good, and that stop releases its waiters", async () => {
        fakeServer();
        const { made, transportFor } = transports();
        const config = env.configIds[0];
        await chat.startSourceRealtime(config, transportFor);
        await vi.waitFor(() => expect(made[config]?.[0]?.open).toHaveBeenCalledTimes(1));
        let released = false;
        const waiting = chat.busReady(config).then(() => (released = true));
        await new Promise((r) => setTimeout(r, 20));
        expect(released).toBe(false);
        // The server refuses this client's version before the subscription: the bus never subscribes
        made[config][0].onClose(1000, "OUTDATED_VERSION");
        await waiting;
        let atOnce = false;
        void chat.busReady(config).then(() => (atOnce = true));
        await Promise.resolve();
        expect(atOnce).toBe(true);
    });

    it("startSourceRealtime with a transport starts the account before startRealtime, which keeps it", async () => {
        fakeServer();
        const { made, transportFor } = transports();
        const config = env.configIds[0];
        await chat.startSourceRealtime(config, transportFor);
        expect(chat.realtimeSources()).toEqual([config]);
        await connect(made, config);
        await chat.startRealtime(transportFor);
        await new Promise((r) => setTimeout(r, 20));
        expect(made[config]).toHaveLength(1);
        expect(made[config][0].close).not.toHaveBeenCalled();
    });

    it("a foreground return registers a kept account in the new push session, without a load", async () => {
        const server = fakeServer();
        const { made, transportFor } = transports();
        const config = env.configIds[0];
        const registered = vi.spyOn(chat.push, "ensureRegistered");
        const reconciled = vi.spyOn(chat.push, "reconcileShown");
        await chat.startRealtime(transportFor);
        await connect(made, config);
        expect(registered).toHaveBeenCalledTimes(1);
        chat.push.newSession();
        await chat.startRealtime(transportFor);
        expect(registered).toHaveBeenCalledTimes(2);
        expect(registered.mock.calls[1][0].configId).toBe(config);
        expect(reconciled).toHaveBeenCalledTimes(2);
        expect(server.loads()).toBe(1);
        expect(made[config]).toHaveLength(1);
    });

    it("a bus close during an active call turns it reconnecting; its next subscription makes it active, no leave_call", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const server = fakeServer();
        const { made, transportFor } = transports();
        const config = env.configIds[0];
        const offline = offlineCallDeps();
        let peers!: Omit<MeshDeps, "createPc">;
        const calls = new CallService({
            ...offline,
            mesh: (d) => {
                peers = d;
                return offline.mesh();
            },
            route: async (_configId, path) => path.endsWith("/join_call")
                ? {
                    Rtc: { iceServers: false, selfSession: 40, serverInfo: null },
                    "discuss.channel": [{ id: 6, rtcSessions: [["ADD", [41, 40]]] }],
                }
                : {},
            channel: async () => ({ channelType: "group", name: "Team", muteUntilDt: null }),
            selfMemberId: async () => 11,
            selfPartnerId: async () => SELF,
            globalMute: async () => null,
            quiet: async () => ({ on: false, from: 0, to: 0 }),
            session: async () => null,
        });
        chat.attachCalls(calls);
        await chat.startRealtime(transportFor);
        await connect(made, config);
        await calls.start(config, 6);
        peers.onPeerState(41, "up");
        await vi.waitFor(() => expect(calls.snapshot.phase).toBe("active"));
        made[config][0].onClose(1006, "");
        await vi.waitFor(() => expect(calls.snapshot.phase).toBe("reconnecting"));
        chat.reconnectNow();
        await connect(made, config, 1);
        await vi.waitFor(() => expect(calls.snapshot.phase).toBe("active"));
        expect(server.posts.some((p) => p.path.includes("leave_call"))).toBe(false);
        calls.dispose();
    });

    it("a kept bus the server stopped for good starts again at the next foreground, after a load", async () => {
        const server = fakeServer();
        const { made, transportFor } = transports();
        const config = env.configIds[0];
        await chat.startRealtime(transportFor);
        await connect(made, config);
        made[config][0].onClose(1000, "OUTDATED_VERSION");
        await chat.startRealtime(transportFor);
        await vi.waitFor(() => expect(made[config]?.[1]?.open).toHaveBeenCalledTimes(1));
        expect(server.loads()).toBe(2);
        expect(chat.realtimeSources()).toEqual([config]);
    });

    it("a kept bus waiting to reconnect tries at once at the next foreground", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const server = fakeServer();
        const { made, transportFor } = transports();
        const config = env.configIds[0];
        await chat.startRealtime(transportFor);
        await connect(made, config);
        made[config][0].onClose(1006, "");
        await new Promise((r) => setTimeout(r, 20));
        expect(made[config]).toHaveLength(1);
        await chat.startRealtime(transportFor);
        await vi.waitFor(() => expect(made[config]?.[1]?.open).toHaveBeenCalledTimes(1));
        expect(server.loads()).toBe(1);
    });

    it("a background stop keeps the kept bus; the next start starts the others only", async () => {
        const server = fakeServer();
        await build([TARGET, { ...TARGET, username: "bob" }]);
        const [kept, other] = env.configIds;
        const { made, transportFor } = transports();
        await chat.startRealtime(transportFor);
        await connect(made, other);
        await connect(made, kept);
        expect(server.loads()).toBe(2);
        chat.stopRealtime({ keep: new Set([kept]) });
        expect(made[kept][0].close).not.toHaveBeenCalled();
        expect(made[other][0].close).toHaveBeenCalled();
        expect(chat.realtimeSources()).toEqual([kept]);
        await chat.startRealtime(transportFor);
        await vi.waitFor(() => expect(made[other]).toHaveLength(2));
        expect(made[kept]).toHaveLength(1);
        expect(server.loads()).toBe(3);
        chat.stopRealtime();
        expect(made[kept][0].close).toHaveBeenCalled();
        expect(chat.realtimeSources()).toEqual([]);
    });

    it("a background stop cancels the start of a bus it does not keep, not of the one it keeps", async () => {
        const server = fakeServer();
        await build([TARGET, { ...TARGET, username: "bob" }]);
        const [kept, other] = env.configIds;
        const { made, transportFor } = transports();
        let release!: () => void;
        server.state.hold = new Promise<void>((r) => (release = r));
        const starting = chat.startRealtime(transportFor);
        await vi.waitFor(() => expect(server.loads()).toBe(2));
        chat.stopRealtime({ keep: new Set([kept]) });
        release();
        await starting;
        await vi.waitFor(() => expect(made[kept]?.[0]?.open).toHaveBeenCalledTimes(1));
        expect(made[other]).toBeUndefined();
    });

    it("a start stops the bus of an account no longer listed", async () => {
        fakeServer();
        await build([TARGET, { ...TARGET, username: "bob" }]);
        const [first, gone] = env.configIds;
        const { made, transportFor } = transports();
        await chat.startRealtime(transportFor);
        await connect(made, gone);
        await connect(made, first);
        await env.db.deleteApplication(TARGET.url, "bob");
        await chat.startRealtime(transportFor);
        expect(made[gone][0].close).toHaveBeenCalled();
        expect(made[first]).toHaveLength(1);
        expect(chat.realtimeSources()).toEqual([first]);
    });

    it("the live call's account is fed whatever the filter answers", async () => {
        fakeServer(() => fixture("mail_data_ringing"));
        const { calls, bus, store } = recordingCalls();
        const config = env.configIds[0];
        (calls as unknown as { liveConfigId: () => string | null }).liveConfigId = () => config;
        chat.attachCalls(calls, () => false);
        await chat.load(await source());
        expect(store).toHaveLength(1);
        const offer = busPayload("peer_notification_offer");
        await chat.applyBus(config, [
            note(LOAD_BUS_ID + 1, CALL_BUS_TYPES[0], offer),
            note(LOAD_BUS_ID + 2, "mail.record/insert", busPayload("record_insert_inviting")),
        ]);
        expect(bus).toEqual([{ configId: config, type: CALL_BUS_TYPES[0], payload: offer }]);
        expect(store).toHaveLength(2);
    });

    it("a load's call state older than a call notification handed meanwhile is not handed", async () => {
        const server = fakeServer();
        const { calls, store } = recordingCalls();
        chat.attachCalls(calls);
        const config = env.configIds[0];
        await chat.load(await source());
        let release!: () => void;
        server.state.hold = new Promise<void>((r) => (release = r));
        server.state.data = () => fixture("mail_data_ringing");
        const loading = chat.load(await source());
        await vi.waitFor(() => expect(server.loads()).toBe(2));
        const cleared = { "discuss.channel": [{ id: 5, rtcInvitingSession: false }] };
        const applying = chat.applyBus(config, [note(LOAD_BUS_ID + 5, "mail.record/insert", cleared)]);
        release();
        await Promise.all([loading, applying]);
        expect(store).toEqual([{ configId: config, delta: parseRtcStore(cleared) }]);
        // The floor stays at the newer notification: the load does not lower it
        await chat.applyBus(config, [note(LOAD_BUS_ID + 3, "mail.record/insert", cleared)]);
        expect(store).toHaveLength(1);
    });

    it("other notifications during a load do not hold back its call state", async () => {
        const server = fakeServer();
        const { calls, store } = recordingCalls();
        chat.attachCalls(calls);
        const config = env.configIds[0];
        await chat.load(await source());
        let release!: () => void;
        server.state.hold = new Promise<void>((r) => (release = r));
        server.state.data = () => fixture("mail_data_ringing");
        const loading = chat.load(await source());
        await vi.waitFor(() => expect(server.loads()).toBe(2));
        const applying = chat.applyBus(config, [note(LOAD_BUS_ID + 5, "mail.record/insert", { "res.partner": [{ id: 8, name: "Peer" }] })]);
        release();
        await Promise.all([loading, applying]);
        expect(store).toEqual([{ configId: config, delta: parseRtcStore(fixture("mail_data_ringing")) }]);
        const cleared = { "discuss.channel": [{ id: 5, rtcInvitingSession: false }] };
        await chat.applyBus(config, [note(LOAD_BUS_ID + 4, "mail.record/insert", cleared)]);
        expect(store).toHaveLength(1);
    });

    it("an account the call service does not accept hands it nothing", async () => {
        fakeServer(() => fixture("mail_data_ringing"));
        const { calls, store } = recordingCalls();
        const config = env.configIds[0];
        chat.attachCalls(calls, (configId) => configId !== config);
        await chat.load(await source());
        await chat.applyBus(config, [note(LOAD_BUS_ID + 1, "mail.record/insert", busPayload("record_insert_inviting"))]);
        expect(store).toEqual([]);
    });
});

describe("call wiring", () => {
    /** The partner the call fixtures were captured as. */
    const FIXTURE_SELF = 9;
    let env: SyncEnv;
    let chat: ChatService;
    let rpc: OdooRpcClient;

    beforeEach(async () => {
        resetMocks();
        installLocalStorage();
        env = await createSyncEnv([TARGET]);
        await env.db.setApplicationOdooVersion(TARGET.url, TARGET.username, "18.0");
        rpc = new OdooRpcClient();
        chat = new ChatService(env.db, rpc, new OutboxService(env.db), new CapabilityService(env.db, rpc));
    });

    afterEach(() => {
        chat.dispose();
        vi.unstubAllGlobals();
    });

    const loaded = async () => {
        const server = fakeServer(() => fixture("mail_data_ringing"), FIXTURE_SELF);
        await chat.load((await chat.sources({ online: false }))[0]);
        return server;
    };

    it("reads the conversation, the own member, the mute and the quiet hours from the cache", async () => {
        await loaded();
        const config = env.configIds[0];
        await chat.repo.setPushRow({ configId: config, quietOn: true, quietFrom: 1380, quietTo: 420 });
        const deps = chatCallDeps(chat, rpc);
        expect(await deps.channel(config, 5)).toEqual({ channelType: "chat", name: "Bench peer", muteUntilDt: null });
        expect(await deps.channel(config, 3)).toMatchObject({ channelType: "group", name: "Bench chat" });
        expect(await deps.channel(config, 99)).toBeNull();
        expect(await deps.selfMemberId(config, 5)).toBe(11);
        expect(await deps.selfMemberId(config, 3)).toBe(7);
        expect(await deps.selfMemberId(config, 99)).toBeNull();
        expect(await deps.selfPartnerId(config)).toBe(FIXTURE_SELF);
        expect(await deps.globalMute(config)).toBeNull();
        expect(await deps.quiet(config)).toEqual({ on: true, from: 1380, to: 420 });
        expect(await deps.session(config)).toEqual({ odooUrl: TARGET.url, database: TARGET.database, sessionId: "sid" });
        expect(await deps.session("gone")).toBeNull();
    });

    it("route posts through the account's session; an account gone rejects", async () => {
        const server = await loaded();
        const deps = chatCallDeps(chat, rpc);
        await deps.route(env.configIds[0], "/mail/rtc/channel/join_call", { channel_id: 5 });
        expect(server.posts.at(-1)).toEqual({ path: "/mail/rtc/channel/join_call", params: { channel_id: 5 } });
        await expect(deps.route("gone", "/mail/rtc/channel/join_call", { channel_id: 5 })).rejects.toThrow();
    });

    it("an account takes voice calls once its server reported 18, with voice in the build and RTCPeerConnection", async () => {
        const VOICE = { voice: true, video: false };
        vi.stubGlobal("RTCPeerConnection", function RTCPeerConnection() {});
        const config = env.configIds[0];
        expect(voiceCallable(chat, config, VOICE)).toBe(false);
        await loaded();
        expect(voiceCallable(chat, config, VOICE)).toBe(true);
        expect(voiceCallable(chat, config, { voice: false, video: false })).toBe(false);
        vi.stubGlobal("RTCPeerConnection", undefined);
        expect(voiceCallable(chat, config, VOICE)).toBe(false);
    });

    /** The app's CallService over the chat's cache (chatCallDeps), with media and mesh that do nothing. */
    const wired = () => {
        const offline = offlineCallDeps();
        const calls = new CallService({ ...offline, ...chatCallDeps(chat, rpc) });
        chat.attachCalls(calls);
        return { calls, native: offline.native };
    };

    it("a first load on an empty cache rings", async () => {
        const { calls, native } = wired();
        await loaded();
        await vi.waitFor(() => expect(calls.snapshot.phase).toBe("ringing"));
        expect(calls.snapshot).toMatchObject({ channelId: 5, name: "Bench peer" });
        await vi.waitFor(() => expect(native.callsOf("reportIncoming")).toHaveLength(1));
        calls.dispose();
    });

    /** The ringing fixture, read as of `busId`, with channel 5 as it was before its invitation when `before`. */
    const mailData = (busId: number, before: boolean) => () => {
        const data = fixture("mail_data_ringing") as { Store: { inbox: { counter_bus_id: number } }; "discuss.channel": Record<string, unknown>[] };
        data.Store.inbox.counter_bus_id = busId;
        if (before) {
            for (const c of data["discuss.channel"]) {
                if (c.id === 5) {
                    c.rtcSessions = [["ADD", []]];
                    c.invitedMembers = [["ADD", []]];
                    delete c.rtcInvitingSession;
                }
            }
        }
        return data;
    };

    it.each([
        ["a load as of the invitation", LOAD_BUS_ID + 5, false],
        ["a load older than the invitation", LOAD_BUS_ID + 1, true],
    ])("a direct chat joined and its invitation in one delivery ring, the join reloading with %s", async (_, busId, before) => {
        const { calls, native } = wired();
        const server = fakeServer(emptyMailData, FIXTURE_SELF);
        const config = env.configIds[0];
        await chat.load((await chat.sources({ online: false }))[0]);
        expect(await chat.repo.channel(config, 5)).toBeNull();
        server.state.data = mailData(busId, before);
        const ringing = fixture("mail_data_ringing") as Record<string, Record<string, unknown>[]>;
        const insert = {
            "discuss.channel": [{ id: 5, rtcSessions: [["ADD", [6]]], rtcInvitingSession: 6 }],
            "discuss.channel.rtc.session": ringing["discuss.channel.rtc.session"],
            "discuss.channel.member": ringing["discuss.channel.member"].filter((m) => m.id === 12),
            "res.partner": ringing["res.partner"].filter((p) => p.id === 8),
        };
        await chat.applyBus(config, [
            note(LOAD_BUS_ID + 1, "discuss.channel/joined", { channel: { id: 5, channel_type: "chat" } }),
            note(LOAD_BUS_ID + 2, "mail.record/insert", insert),
        ]);
        await vi.waitFor(() => expect(calls.snapshot.phase).toBe("ringing"));
        expect(calls.snapshot).toMatchObject({ channelId: 5, selfMemberId: 11 });
        await vi.waitFor(() => expect(native.callsOf("reportIncoming")).toHaveLength(1));
        expect(server.loads()).toBe(2);
        calls.dispose();
    });

    it("the call notifications have a text for every label", () => {
        for (const [label, text] of Object.entries(callLabels())) expect(text, label).not.toMatch(/^chat\./);
    });
});
