// @vitest-environment jsdom
/**
 * The developer page of the realtime buses (/options/chat-buses), mounted
 * on the real Owl: one block per account with its state and why its bus is
 * kept, its events newest first, the native sockets, the copy of the
 * masked diagnostic, and its row behind developer mode.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the page on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<h1 class="heading-stub" t-esc="props.title"/>`;
    }
    return { HeadingComponent };
});
const sockets = vi.hoisted(() => ({
    state: { listeners: "ready", routed: [] as string[], native: [] as { id: string; open: boolean; queueSize: number }[] },
}));
vi.mock("../plugins/chatSocketPlugin", () => ({
    nativeSocketState: async () => sockets.state,
}));
const watch = vi.hoisted(() => ({
    status: null as null | { handedOver: boolean; accounts: { configId: string; state: string; socket: string; floor: number; ringing: number }[] },
}));
vi.mock("../plugins/callPlugin", () => ({
    callNative: { watchStatus: async () => {
        if (!watch.status) throw new Error("ErplibreCall.watchStatus: unimplemented");
        return watch.status;
    } },
}));

import { EventBus, mount } from "@odoo/owl";
import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";
import { BUSES_REFRESH_MS, OptionsChatBusesComponent } from "../components/options/chat_buses/options_chat_buses_component";
import { developerTools } from "../components/options/developer/options_developer_component";
import { DeveloperGateComponent, gateDeveloperRoutes } from "../components/options/developer/developer_gate_component";
import { OPTIONS_ROWS } from "../components/options/optionsRegistry";
import { StorageConstants } from "../constants/storage";
import { translations as fr } from "../i18n/fr";
import { idleDiagnostics, type BusEvent } from "../services/chat/chatBus";
import type { BusDiagnosticsRow } from "../services/chat/chatService";
import { lockDevMode, resetDevModeSession } from "../services/options/devMode";

const A = "https://odoo.example.org|alice|db1";
const B = "https://erp.example.net|bob|db2";
const NOW = Date.parse("2026-06-01T12:00:00Z");

let host: HTMLElement;
let app: { destroy(): void } | null;
let rows: BusDiagnosticsRow[];
let active: boolean;

/** Owl renders on the next animation frame. */
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

const fakeChat = () => ({
    busDiagnostics: vi.fn(async (_opts?: { relist?: boolean }) => rows),
    appState: { isActive: () => active, callKeep: () => new Set<string>() },
});

async function mountPage(page: unknown = OptionsChatBusesComponent, chat = fakeChat()) {
    const c = await mount(page as typeof OptionsChatBusesComponent, host, {
        env: { eventBus: new EventBus(), syncService: { chat } },
    } as unknown as Parameters<typeof mount>[2]);
    app = { destroy: () => (c as unknown as { __owl__: { app: { destroy(): void } } }).__owl__.app.destroy() };
    await flush();
    await flush();
    return chat;
}

const block = (configId: string) => host.querySelector<HTMLElement>(`[data-config-id="${configId}"]`)!;
const fact = (configId: string, key: string) => block(configId).querySelector<HTMLElement>(`[data-fact="${key}"]`)!.textContent!.trim();

beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => (k === "app_lang" ? "fr" : null),
        setItem: () => {},
        removeItem: () => {},
    });
    (SecureStoragePlugin as unknown as { _store: Map<string, string> })._store.clear();
    (SecureStoragePlugin as unknown as { _store: Map<string, string> })._store.set(StorageConstants.DEV_MODE_UNLOCKED_KEY, "true");
    resetDevModeSession();
    sockets.state = { listeners: "ready", routed: [A], native: [{ id: A, open: true, queueSize: 0 }] };
    watch.status = { handedOver: true, accounts: [{ configId: B, state: "native", socket: "open", floor: 120, ringing: 1 }] };
    active = true;
    rows = [
        {
            configId: A, label: "odoo", kept: "call",
            diag: {
                ...idleDiagnostics(), state: "open", url: "wss://odoo.example.org/websocket?version=18.0-7",
                openedAt: NOW - 12_000, lastFrameAt: NOW - 3_000, lastFrameId: 1234, frames: 56, reconnects: 2,
            },
        },
        { configId: B, label: "erp", kept: null, diag: idleDiagnostics() },
    ];
    host = document.createElement("div");
    document.body.appendChild(host);
    app = null;
});

afterEach(() => {
    app?.destroy();
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("realtime buses page", () => {
    it("one block per account with its state and kept reason", async () => {
        await mountPage();
        expect(host.querySelector(".heading-stub")!.textContent).toBe(fr["options.chat_buses"]);
        expect(block(A).querySelector("h2")!.textContent).toBe("odoo");
        expect(fact(A, "state")).toBe(fr["chat_buses.state_open"]);
        expect(fact(A, "kept")).toBe(fr["chat_buses.kept_call"]);
        expect(fact(A, "url")).toBe("wss://odoo.example.org/websocket?version=18.0-7");
        expect(fact(A, "frames")).toBe("56");
        expect(fact(A, "reconnects")).toBe("2");
        expect(fact(A, "last_frame")).toContain("1234");
        expect(fact(B, "state")).toBe(fr["chat_buses.state_stopped"]);
        expect(fact(B, "kept")).toBe(fr["chat_buses.kept_no"]);
        expect(host.querySelector(".chat-buses__app")!.textContent).toContain(fr["chat_buses.app_foreground"]);
    });

    it("background and foreground events show in order", async () => {
        const events: BusEvent[] = [
            { at: NOW - 30_000, kind: "background" },
            { at: NOW - 20_000, kind: "close", detail: "1006 timeout" },
            { at: NOW - 10_000, kind: "foreground" },
        ];
        rows[0].diag.events = events;
        await mountPage();
        const items = [...block(A).querySelectorAll<HTMLElement>("[data-event]")];
        // Newest first
        expect(items.map((li) => li.dataset.event)).toEqual(["foreground", "close", "background"]);
        expect(items[1].textContent).toContain("1006 timeout");
        expect(items[0].textContent).toContain(fr["chat_buses.event_foreground"]);
    });

    it("shows the native sockets and refreshes each second while mounted", async () => {
        // Real timers: jsdom draws Owl's frames on setInterval, which a fake would stop
        const chat = await mountPage();
        expect(host.querySelector(".chat-buses__native")!.textContent).toContain(fr["chat_buses.socket_open"]);
        expect(chat.busDiagnostics.mock.calls[0]).toEqual([{ relist: true }]);
        const calls = chat.busDiagnostics.mock.calls.length;
        await new Promise((r) => setTimeout(r, BUSES_REFRESH_MS + 100));
        expect(chat.busDiagnostics.mock.calls.length).toBe(calls + 1);
        expect(chat.busDiagnostics.mock.calls[calls]).toEqual([{ relist: false }]);
        app!.destroy();
        app = null;
        await new Promise((r) => setTimeout(r, BUSES_REFRESH_MS + 100));
        expect(chat.busDiagnostics.mock.calls.length).toBe(calls + 1);
    });

    it("copies the diagnostic with the server addresses masked", async () => {
        const writeText = vi.fn(async (_: string) => {});
        vi.stubGlobal("navigator", { clipboard: { writeText } });
        await mountPage();
        host.querySelector<HTMLButtonElement>(".chat-buses__copy")!.click();
        await flush();
        expect(writeText).toHaveBeenCalledTimes(1);
        const text = writeText.mock.calls[0][0];
        expect(text).toContain("account 1");
        expect(text).not.toContain("example.org");
        expect(text).not.toContain("alice");
        expect(host.querySelector(".chat-buses__copied")!.textContent).toBe(fr["chat_buses.copied"]);
    });

    it("shows the native call watch of each voice account, and says when it is unreadable", async () => {
        await mountPage();
        const section = host.querySelector<HTMLElement>(".chat-buses__call-watch")!;
        expect(section.querySelector("h2")!.textContent).toBe(fr["chat_buses.watch_title"]);
        const line = section.querySelector("li")!.textContent!;
        expect(line).toContain("erp");
        expect(line).toContain(fr["chat_buses.watch_state_native"]);
        expect(line).toContain(fr["chat_buses.watch_socket_open"]);
        expect(line).toContain("120");
        app!.destroy();
        app = null;
        watch.status = null;
        await mountPage();
        expect(host.querySelector(".chat-buses__call-watch li")!.textContent).toBe(fr["chat_buses.watch_unreadable"]);
    });

    it("copies the call watch in the diagnostic, its accounts masked", async () => {
        const writeText = vi.fn(async (_: string) => {});
        vi.stubGlobal("navigator", { clipboard: { writeText } });
        await mountPage();
        host.querySelector<HTMLButtonElement>(".chat-buses__copy")!.click();
        await flush();
        const text = writeText.mock.calls[0][0];
        expect(text).toContain("call watch: handed over");
        expect(text).toContain("account 2: native, socket open, bus id 120, ringing 1");
        expect(text).not.toContain("example.net");
        expect(text).not.toContain("bob");
    });

    it("the row is listed by developerTools and hidden with developer mode off", async () => {
        const row = developerTools().find((r) => r.id === "chat-buses")!;
        expect(row).toMatchObject({ kind: "route", url: "/options/chat-buses", debugOnly: true, purposeKey: "options.purpose.chat-buses" });
        expect(OPTIONS_ROWS.filter((r) => r.icon === row.icon)).toHaveLength(1);
        const [route] = gateDeveloperRoutes([{ pathname: "/options/chat-buses", component: OptionsChatBusesComponent }]);
        expect(Object.getPrototypeOf(route.component)).toBe(DeveloperGateComponent);
        await lockDevMode(new EventBus());
        const chat = await mountPage(route.component);
        expect(host.querySelector(".chat-buses")).toBeNull();
        expect(chat.busDiagnostics).not.toHaveBeenCalled();
    });
});
