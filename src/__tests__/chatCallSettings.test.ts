// @vitest-environment jsdom
/**
 * « Paramètres de l'appel », mounted on the real Owl: the audio outputs
 * Telecom lists during a call, the « Toujours sonner » switch kept in the
 * chat settings, and the ICE servers of the running call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the sheet on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));

import { EventBus, mount } from "@odoo/owl";
import { ChatCallSettingsComponent } from "../components/chat/chat_call_settings_component";
import { Events } from "../constants/events";
import { translations as fr } from "../i18n/fr";
import { CHAT_SETTINGS_KEY, chatSettings } from "../services/chat/chatSettings";
import { asService, callSnap, fakeCalls, type FakeCalls } from "./setup/fakeCallService";

let host: HTMLElement;
let bus: EventBus;
let calls: FakeCalls;
let store: Record<string, string>;
let closed: number;
let destroy: (() => void) | null;

/** Owl renders on the next animation frame. */
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

async function mountSheet() {
    const c = await mount(ChatCallSettingsComponent, host, {
        env: { eventBus: bus, syncService: { chat: { calls: asService(calls) } } },
        props: { onClose: () => closed++ },
    } as unknown as Parameters<typeof mount>[2]);
    destroy = () => (c as unknown as { __owl__: { app: { destroy(): void } } }).__owl__.app.destroy();
    await flush();
}

const q = (sel: string) => host.querySelector<HTMLElement>(sel);

beforeEach(() => {
    store = { app_lang: "fr" };
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => store[k] ?? null,
        setItem: (k: string, v: string) => { store[k] = v; },
        removeItem: (k: string) => { delete store[k]; },
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    bus = new EventBus();
    calls = fakeCalls();
    closed = 0;
    destroy = null;
});

afterEach(() => {
    destroy?.();
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("call settings", () => {
    it("always-ring toggle persists alwaysRingCalls", async () => {
        await mountSheet();
        const toggle = q(".chat-call-settings__always-ring input") as HTMLInputElement;
        expect(q(".chat-call-settings__always-ring")!.textContent).toContain(fr["chat.call_always_ring"]);
        expect(toggle.checked).toBe(false);
        toggle.click();
        await flush();
        expect(chatSettings().alwaysRingCalls).toBe(true);
        expect(JSON.parse(store[CHAT_SETTINGS_KEY]!).alwaysRingCalls).toBe(true);
        toggle.click();
        await flush();
        expect(chatSettings().alwaysRingCalls).toBe(false);
    });

    it("without a call, no audio output nor ICE server is listed", async () => {
        await mountSheet();
        expect(q(".chat-call-settings__routes-idle")!.textContent).toBe(fr["chat.call_routes_idle"]);
        expect(q(".chat-call-settings__route")).toBeNull();
        expect(q(".chat-call-settings__ice")).toBeNull();
    });

    it("during a call, lists Telecom's outputs, marks the current one and asks for another", async () => {
        calls.snapshot = callSnap({ phase: "active", everActive: true, selfSessionId: 3 });
        calls.endpoints = [
            { id: "e1", kind: "earpiece", name: "" },
            { id: "e2", kind: "speaker", name: "" },
            { id: "e3", kind: "bluetooth", name: "Casque" },
        ];
        calls.endpoint = "e1";
        await mountSheet();
        const routes = [...host.querySelectorAll<HTMLElement>(".chat-call-settings__route")];
        expect(routes.map((r) => r.textContent!.trim())).toEqual([
            fr["chat.call_route_earpiece"], fr["chat.call_route_speaker"], "Casque",
        ]);
        expect(routes.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
        routes[1].click();
        expect(calls.requestEndpoint).toHaveBeenCalledWith("e2");
        calls.endpoint = "e2";
        bus.trigger(Events.CALL_CHANGED);
        await flush();
        expect([...host.querySelectorAll<HTMLElement>(".chat-call-settings__route")].map((r) => r.getAttribute("aria-checked")))
            .toEqual(["false", "true", "false"]);
    });

    it("names the server's ICE servers of the call, or Odoo's default Google STUN", async () => {
        calls.snapshot = callSnap({ phase: "active", everActive: true, selfSessionId: 3 });
        await mountSheet();
        expect(q(".chat-call-settings__ice")!.textContent).toContain(fr["chat.call_ice"]);
        expect(q(".chat-call-settings__ice")!.textContent).toContain(fr["chat.call_ice_default"]);
        calls.ice = [{ urls: ["stun:stun.example.com:3478", "turn:turn.example.com:3478"] }, { urls: "turns:turn.example.com:5349" }];
        bus.trigger(Events.CALL_CHANGED);
        await flush();
        expect([...host.querySelectorAll(".chat-call-settings__ice li")].map((li) => li.textContent)).toEqual([
            "stun:stun.example.com:3478", "turn:turn.example.com:3478", "turns:turn.example.com:5349",
        ]);
    });

    it("closes from its button", async () => {
        await mountSheet();
        q(".chat-call-settings .chat-menu__close")!.click();
        await vi.waitFor(() => expect(closed).toBe(1));
    });
});
