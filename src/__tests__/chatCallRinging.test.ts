// @vitest-environment jsdom
/**
 * The ringing overlay of the root, mounted on the real Owl: it shows while
 * a call rings and for an invitation that arrived during another call;
 * Answer answers and opens the call screen, Decline declines; while it
 * shows, it holds the focus and Android's back does nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the overlay on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));

import { EventBus, mount } from "@odoo/owl";
import { ChatCallRingingComponent } from "../components/chat/chat_call_ringing_component";
import { isBackBlocked } from "../js/backGuard";
import { Events } from "../constants/events";
import { translations as fr } from "../i18n/fr";
import { asService, callSnap, fakeCalls, setCall, type FakeCalls } from "./setup/fakeCallService";

let host: HTMLElement;
let bus: EventBus;
let calls: FakeCalls;
let navigated: string[];
let destroy: (() => void) | null;

/** Owl renders on the next animation frame. */
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

async function mountOverlay() {
    const c = await mount(ChatCallRingingComponent, host, {
        env: { eventBus: bus, syncService: { chat: { calls: asService(calls) } } },
    } as unknown as Parameters<typeof mount>[2]);
    destroy = () => (c as unknown as { __owl__: { app: { destroy(): void } } }).__owl__.app.destroy();
    await flush();
}

const overlay = () => host.querySelector<HTMLElement>(".chat-call-ringing");

beforeEach(() => {
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => (k === "app_lang" ? "fr" : null),
        setItem: () => {},
        removeItem: () => {},
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    bus = new EventBus();
    navigated = [];
    bus.addEventListener(Events.ROUTER_NAVIGATION, (ev: Event) => navigated.push((ev as CustomEvent).detail.url));
    calls = fakeCalls();
    destroy = null;
});

afterEach(() => {
    destroy?.();
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("ringing overlay", () => {
    it("Answer calls answer, Decline calls decline", async () => {
        await mountOverlay();
        expect(overlay()).toBeNull();
        setCall(calls, bus, callSnap({ phase: "ringing", invitingSessionId: 9 }));
        await flush();
        expect(overlay()!.getAttribute("role")).toBe("alertdialog");
        expect(overlay()!.querySelector(".chat-call-ringing__text")!.textContent).toBe(
            fr["chat.call_incoming"].replace("{name}", "Alice Roy"));
        overlay()!.querySelector<HTMLElement>(".chat-call-ringing__answer")!.click();
        expect(calls.answer).toHaveBeenCalledTimes(1);
        expect(navigated).toEqual(["/chat/call"]);
        overlay()!.querySelector<HTMLElement>(".chat-call-ringing__decline")!.click();
        expect(calls.decline).toHaveBeenCalledTimes(1);
        setCall(calls, bus, { phase: "joining" });
        await flush();
        expect(overlay()).toBeNull();
    });

    it("takes the focus from the composer while it rings, then gives it back and lets back act", async () => {
        const composer = document.createElement("textarea");
        document.body.appendChild(composer);
        composer.focus();
        await mountOverlay();
        setCall(calls, bus, callSnap({ phase: "ringing", invitingSessionId: 9 }));
        await flush();
        expect(overlay()!.contains(document.activeElement)).toBe(true);
        expect(isBackBlocked()).toBe(true);
        // A render while it still rings keeps one hold
        bus.trigger(Events.CALL_CHANGED);
        await flush();
        expect(overlay()!.contains(document.activeElement)).toBe(true);
        setCall(calls, bus, { phase: "idle" });
        await flush();
        expect(overlay()).toBeNull();
        expect(document.activeElement).toBe(composer);
        expect(isBackBlocked()).toBe(false);
        composer.remove();
    });

    it("unmounted while it rings, it lets back act", async () => {
        await mountOverlay();
        setCall(calls, bus, callSnap({ phase: "ringing", invitingSessionId: 9 }));
        await flush();
        expect(isBackBlocked()).toBe(true);
        destroy!();
        destroy = null;
        expect(isBackBlocked()).toBe(false);
    });

    it("a silent invitation says so", async () => {
        await mountOverlay();
        setCall(calls, bus, callSnap({ phase: "ringing", invitingSessionId: 9, silent: true }));
        await flush();
        expect(overlay()!.querySelector(".chat-call-ringing__silent")!.textContent).toBe(fr["chat.call_silent"]);
    });

    it("an invitation during another call names the caller and the conversation", async () => {
        calls.snapshot = callSnap({ phase: "active", everActive: true, selfSessionId: 3 });
        await mountOverlay();
        expect(overlay()).toBeNull();
        calls.busy = { configId: "a", channelId: 8, name: "Bob", channelName: "Équipe" };
        bus.trigger(Events.CALL_CHANGED);
        await flush();
        expect(overlay()!.querySelector(".chat-call-ringing__text")!.textContent).toBe(
            fr["chat.call_busy_invite"].replace("{name}", "Bob").replace("{channel}", "Équipe"));
        overlay()!.querySelector<HTMLElement>(".chat-call-ringing__answer")!.click();
        expect(calls.answer).toHaveBeenCalledTimes(1);
    });
});
