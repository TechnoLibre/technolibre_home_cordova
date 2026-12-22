/**
 * What each account's bus records for the developer view of the buses:
 * its state, its counters, its last close and its newest events, the
 * list ChatService builds of every bus and source, and the copied text,
 * which carries no server address.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUS_EVENTS_MAX,
  ChatBus,
  KEEPALIVE_MS,
  idleDiagnostics,
  type BusTransport,
} from "../services/chat/chatBus";
import { busReportText, serverMasker } from "../services/chat/chatBusReport";
import { ChatService, type BusDiagnosticsRow } from "../services/chat/chatService";
import type { ChatSourceState } from "../models/chat";
import type { PushHealth } from "../plugins/chatPushPlugin";
import { CapabilityService } from "../services/odoo/capabilityService";
import { OdooRpcClient } from "../services/odoo/odooRpcClient";
import { OutboxService } from "../services/outboxService";
import { createSyncEnv, installLocalStorage, resetMocks } from "../testing/syncTestKit";

class FakeTransport implements BusTransport {
  opened: string | null = null;
  onOpen = () => {};
  onMessage = (_t: string) => {};
  onClose = (_c: number, _r: string) => {};
  open(url: string) {
    this.opened = url;
  }
  send() {}
  close() {}
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function setup() {
  const transports: FakeTransport[] = [];
  const st = { lastBusId: 5, busSeenAt: new Date().toISOString(), loadedAt: null } as ChatSourceState;
  const bus = new ChatBus({ app: { url: "https://odoo.example.org" } } as unknown as ConstructorParameters<typeof ChatBus>[0], {
    transport: () => {
      const t = new FakeTransport();
      transports.push(t);
      return t;
    },
    session: async () => ({ sessionId: "sid-secret", version: "18.0-7" }),
    reauth: async () => {},
    state: async () => st,
    saveLast: async () => {},
    channels: async () => [],
    deliver: async () => {},
    reload: async () => {},
    random: () => 0,
  });
  return { bus, transports };
}

async function opened(h: ReturnType<typeof setup>): Promise<FakeTransport> {
  h.bus.start();
  await flush();
  const t = h.transports[h.transports.length - 1];
  t.onOpen();
  await flush();
  return t;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ChatBus.diagnostics", () => {
  it("a frame sets lastFrameAt, lastFrameId and frames", async () => {
    const h = setup();
    const t = await opened(h);
    expect(h.bus.diagnostics()).toMatchObject({ state: "open", frames: 0, lastFrameAt: null, openedAt: Date.now() });
    vi.advanceTimersByTime(1000);
    t.onMessage(JSON.stringify([{ id: 6, message: { type: "a", payload: {} } }, { id: 9, message: { type: "b", payload: {} } }]));
    t.onMessage(JSON.stringify([{ id: 11, message: { type: "a", payload: {} } }]));
    await flush();
    const d = h.bus.diagnostics();
    expect(d.frames).toBe(2);
    expect(d.lastFrameId).toBe(11);
    expect(d.lastFrameAt).toBe(Date.now());
  });

  it("each scheduled reconnect counts once and sets nextAttemptAt", async () => {
    const h = setup();
    const t = await opened(h);
    t.onClose(1006, "");
    await flush();
    let d = h.bus.diagnostics();
    expect(d.state).toBe("backoff");
    expect(d.reconnects).toBe(1);
    // attempt 0: 1 s, random 0
    expect(d.nextAttemptAt).toBe(Date.now() + 1000);
    vi.advanceTimersByTime(1000);
    await flush();
    d = h.bus.diagnostics();
    expect(d.state).toBe("connecting");
    expect(d.nextAttemptAt).toBeNull();
    h.transports[1].onClose(1006, "");
    await flush();
    expect(h.bus.diagnostics().reconnects).toBe(2);
  });

  it("a close records code, reason and a close event", async () => {
    const h = setup();
    const t = await opened(h);
    vi.advanceTimersByTime(5000);
    t.onClose(1011, "server error");
    await flush();
    const d = h.bus.diagnostics();
    expect(d.lastClose).toEqual({ code: 1011, reason: "server error", at: Date.now() });
    expect(d.openedAt).toBeNull();
    expect(d.events.map((e) => e.kind)).toEqual(["connect", "open", "close"]);
    expect(d.events[2]).toEqual({ at: Date.now(), kind: "close", detail: "1011 server error" });
  });

  it("the url carries no cookie nor session", async () => {
    const h = setup();
    await opened(h);
    const d = h.bus.diagnostics();
    expect(d.url).toBe("wss://odoo.example.org/websocket?version=18.0-7");
    expect(JSON.stringify(d)).not.toContain("sid-secret");
    expect(JSON.stringify(d)).not.toContain("session_id");
  });

  it("events keep the newest 50", async () => {
    const h = setup();
    await opened(h);
    for (let i = 0; i < BUS_EVENTS_MAX + 10; i++) h.bus.note(i % 2 ? "foreground" : "background");
    const events = h.bus.diagnostics().events;
    expect(events).toHaveLength(BUS_EVENTS_MAX);
    // connect and open are the oldest two, pushed out first
    expect(events.every((e) => e.kind === "foreground" || e.kind === "background")).toBe(true);
    expect(events[events.length - 1].kind).toBe("foreground");
  });

  it("an open socket silent past KEEPALIVE_MS adds frame_gap once", async () => {
    const h = setup();
    const t = await opened(h);
    vi.advanceTimersByTime(KEEPALIVE_MS * 3);
    const gaps = () => h.bus.diagnostics().events.filter((e) => e.kind === "frame_gap");
    expect(gaps()).toHaveLength(1);
    // A frame ends the silence; the next one is flagged again
    t.onMessage(JSON.stringify([{ id: 6, message: { type: "a", payload: {} } }]));
    await flush();
    vi.advanceTimersByTime(KEEPALIVE_MS - 1);
    expect(gaps()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(gaps()).toHaveLength(2);
    // A closed socket is not silent: nothing more
    t.onClose(1006, "");
    await flush();
    vi.advanceTimersByTime(KEEPALIVE_MS * 2);
    expect(gaps()).toHaveLength(2);
  });

  it("a stop and a refusal show in the state and the events", async () => {
    const h = setup();
    const t = await opened(h);
    t.onClose(1000, "OUTDATED_VERSION");
    await flush();
    expect(h.bus.diagnostics()).toMatchObject({ state: "refused", stoppedReason: "OUTDATED_VERSION" });
    expect(h.bus.diagnostics().events.at(-1)).toMatchObject({ kind: "stop", detail: "OUTDATED_VERSION" });
    const other = setup();
    await opened(other);
    other.bus.stop();
    other.bus.stop();
    expect(other.bus.diagnostics().state).toBe("stopped");
    expect(other.bus.diagnostics().events.filter((e) => e.kind === "stop")).toHaveLength(1);
  });

  it("a new bus carries on the events of the one it replaces", async () => {
    const first = setup();
    await opened(first);
    first.bus.note("background");
    first.bus.stop();
    const second = setup();
    second.bus.inherit(first.bus);
    await opened(second);
    expect(second.bus.diagnostics().events.map((e) => e.kind)).toEqual([
      "connect", "open", "background", "stop", "connect", "open",
    ]);
    expect(second.bus.diagnostics().frames).toBe(0);
  });
});

describe("ChatService.busDiagnostics", () => {
  const TARGETS = [
    { url: "https://odoo.example.com", username: "alice", password: "pw", database: "db1" },
    { url: "https://erp.example.net", username: "bob", password: "pw", database: "db2" },
  ];

  beforeEach(() => {
    vi.useRealTimers();
    resetMocks();
    installLocalStorage();
  });

  async function service() {
    const env = await createSyncEnv(TARGETS);
    for (const t of TARGETS) await env.db.setApplicationOdooVersion(t.url, t.username, "18.0");
    const rpc = new OdooRpcClient();
    return { env, chat: new ChatService(env.db, rpc, new OutboxService(env.db), new CapabilityService(env.db, rpc)) };
  }

  it("busDiagnostics lists a stopped source as stopped", async () => {
    const { env, chat } = await service();
    const rows = await chat.busDiagnostics();
    expect(rows.map((r) => r.configId)).toEqual(env.configIds);
    for (const row of rows) {
      expect(row.diag).toEqual(idleDiagnostics());
      expect(row.kept).toBeNull();
      expect(row.label).not.toBe("");
    }
    chat.dispose();
  });

  it("relist: false reuses the previous listing without reading the applications", async () => {
    const { env, chat } = await service();
    await chat.busDiagnostics();
    const read = vi.spyOn(env.db, "getAllApplications");
    const rows = await chat.busDiagnostics({ relist: false });
    expect(read).not.toHaveBeenCalled();
    expect(rows.map((r) => r.configId)).toEqual(env.configIds);
    await chat.busDiagnostics();
    expect(read).toHaveBeenCalled();
    chat.dispose();
  });

  it("names the reason a bus is kept: the live call's, then a call-capable account's", async () => {
    const { env, chat } = await service();
    const [a, b] = env.configIds;
    chat.attachCalls({ liveConfigId: () => a } as unknown as Parameters<ChatService["attachCalls"]>[0]);
    chat.appState = { isActive: () => false, callKeep: () => new Set([a, b]) };
    const rows = await chat.busDiagnostics();
    expect(rows.map((r) => r.kept)).toEqual(["call", "call_capable"]);
    chat.dispose();
  });
});

describe("busReportText", () => {
  const CONFIG = "https://odoo.example.org|alice|db1";
  const now = Date.parse("2026-06-01T12:00:00Z");
  const row = (): BusDiagnosticsRow => ({
    configId: CONFIG,
    label: "odoo",
    kept: "call_capable",
    diag: {
      ...idleDiagnostics(),
      state: "backoff",
      url: "wss://odoo.example.org/websocket?version=18.0-7",
      lastClose: { code: 1006, reason: "Failed to connect to odoo.example.org/192.0.2.10:443", at: now - 4000 },
      nextAttemptAt: now + 3000,
      reconnects: 2,
      events: [
        { at: now - 9000, kind: "background" },
        { at: now - 4000, kind: "close", detail: "1006 Unable to resolve host \"other.example.com\"" },
      ],
    },
  });
  const push = (): PushHealth => ({
    at: now, level: 2, effectiveLevel: 2, mode: "realtime", climbReason: null, realtimeBuild: true, serviceAlive: true,
    ntfys: [{ url: "https://ntfy.example.net", state: "connected", reason: null, lastContactAt: now - 20000, configIds: [CONFIG] }],
    accounts: [{ configId: CONFIG, via: "ntfy", state: "ok", reason: null, lastCheckAt: now - 30000 }],
    undecryptable: 0, faults: 0, heldLost: 0, notificationsAllowed: true, batteryExempt: false,
  });

  it("the copied diagnostic masks every server address", () => {
    const text = busReportText({
      now,
      appActive: false,
      rows: [row()],
      sockets: { listeners: "ready", routed: [CONFIG], native: [{ id: CONFIG, open: false, queueSize: 0 }] },
      push: push(),
    });
    for (const secret of ["example.org", "example.com", "example.net", "192.0.2.10", "alice", "db1", "odoo,", "odoo\n"]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(text).toContain("wss://server-1/websocket?version=18.0-7");
    expect(text).toContain("account 1");
    expect(text).toContain("background");
    expect(text).toContain("1006");
    expect(text).toContain("in 3 s");
    expect(text).toContain("level 2");
  });

  it("masks literal addresses and host names it was not told about", () => {
    const mask = serverMasker([]);
    expect(mask("Failed to connect to 198.51.100.7:8069")).not.toContain("198.51.100.7");
    expect(mask("connect to [2001:db8::1]:443")).not.toContain("2001:db8::1");
    expect(mask("Unable to resolve host \"bureau.example.org\"")).not.toContain("bureau.example.org");
    expect(mask("login refused for someone@mail.example.org")).toBe("login refused for <email>");
    expect(mask("timeout")).toBe("timeout");
    expect(mask("1006 Socket closed")).toBe("1006 Socket closed");
    expect(mask("server time 10:20:30")).toBe("server time 10:20:30");
    expect(mask("from fe80:0:0:0:1:2:3:4")).not.toContain("fe80");
  });

  it("an account id that begins with another one keeps its own number", () => {
    const short = "https://odoo.example.org|alice@example.org|db";
    const long = `${short}_test`;
    const text = busReportText({
      now,
      appActive: true,
      rows: [{ ...row(), configId: short }, { ...row(), configId: long }],
      sockets: { listeners: "ready", routed: [long, short], native: null },
      push: null,
    });
    expect(text).toContain("account 1: backoff");
    expect(text).toContain("account 2: backoff");
    expect(text).toContain("routed account 2, account 1;");
    expect(text).not.toContain("_test");
    expect(text).not.toContain("alice");
  });

  it("states what it could not read", () => {
    const text = busReportText({ now, appActive: null, rows: [], sockets: null, push: null });
    expect(text).toContain("app: unknown");
    expect(text).toContain("native sockets: unreadable");
    expect(text).toContain("push: unreadable");
  });
});
