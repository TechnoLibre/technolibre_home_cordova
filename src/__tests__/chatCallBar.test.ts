// @vitest-environment jsdom
/**
 * The call bar of the root, mounted on the real Owl: shown during a call
 * outside the call screen, hidden while it rings and on /chat/call; a tap
 * opens the call screen; its mute and hang-up reach the call service; the
 * call's messages show under it for a while.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the bar on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));

import { EventBus, mount } from "@odoo/owl";
import { CALL_BAR_SHOWN, ChatCallBarComponent } from "../components/chat/chat_call_bar_component";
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

async function mountBar() {
    const c = await mount(ChatCallBarComponent, host, {
        env: { eventBus: bus, syncService: { chat: { calls: asService(calls) } } },
    } as unknown as Parameters<typeof mount>[2]);
    destroy = () => (c as unknown as { __owl__: { app: { destroy(): void } } }).__owl__.app.destroy();
    await flush();
}

const bar = () => host.querySelector<HTMLElement>(".chat-call-bar");

beforeEach(() => {
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => (k === "app_lang" ? "fr" : null),
        setItem: () => {},
        removeItem: () => {},
    });
    window.history.replaceState({}, "", "/chat");
    host = document.createElement("div");
    document.body.appendChild(host);
    bus = new EventBus();
    navigated = [];
    bus.addEventListener(Events.ROUTER_NAVIGATION, (ev: Event) => {
        const url = (ev as CustomEvent).detail.url as string;
        navigated.push(url);
        window.history.pushState({}, "", url);
    });
    calls = fakeCalls();
    destroy = null;
});

afterEach(() => {
    destroy?.();
    host.remove();
    document.body.classList.remove(CALL_BAR_SHOWN);
    window.history.replaceState({}, "", "/");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("call bar", () => {
    it("hidden on /chat/call and while ringing, shown otherwise; tap navigates", async () => {
        await mountBar();
        expect(bar()).toBeNull();
        setCall(calls, bus, callSnap({ phase: "ringing", invitingSessionId: 9 }));
        await flush();
        expect(bar()).toBeNull();
        setCall(calls, bus, { phase: "waiting", invitingSessionId: null });
        await flush();
        expect(bar()).not.toBeNull();
        expect(bar()!.querySelector(".chat-call-bar__name")!.textContent).toBe("Alice Roy");
        expect(bar()!.querySelector(".chat-call-bar__status")!.textContent).toBe(fr["chat.call_calling"]);
        bar()!.querySelector<HTMLElement>(".chat-call-bar__open")!.click();
        await flush();
        expect(navigated).toEqual(["/chat/call"]);
        expect(bar()).toBeNull();
        // Back from the call screen: the bar shows again
        window.history.pushState({}, "", "/chat/a/5");
        window.dispatchEvent(new PopStateEvent("popstate"));
        await flush();
        expect(bar()).not.toBeNull();
        setCall(calls, bus, { phase: "idle" });
        await flush();
        expect(bar()).toBeNull();
    });

    it("shows the duration once a peer is up; mute and hang up reach the call service", async () => {
        await mountBar();
        setCall(calls, bus, callSnap({ phase: "active", everActive: true, selfSessionId: 3, remoteIds: [4] }));
        await flush();
        expect(bar()!.querySelector(".chat-call-bar__status")!.textContent).toBe("0:00");
        const mute = bar()!.querySelector<HTMLElement>(".chat-call-bar__mute")!;
        expect(mute.getAttribute("aria-label")).toBe(fr["chat.call_mute"]);
        // The label names what a tap does: a pressed state on top would contradict it
        expect(mute.hasAttribute("aria-pressed")).toBe(false);
        mute.click();
        expect(calls.setMuted).toHaveBeenCalledWith(true);
        setCall(calls, bus, { muted: true });
        await flush();
        expect(bar()!.querySelector(".chat-call-bar__mute")!.getAttribute("aria-label")).toBe(fr["chat.call_unmute"]);
        expect(bar()!.querySelector(".chat-call-bar__mute")!.hasAttribute("aria-pressed")).toBe(false);
        bar()!.querySelector<HTMLElement>(".chat-call-bar__hangup")!.click();
        expect(calls.hangup).toHaveBeenCalledTimes(1);
    });

    it("a missed call names its caller in a message; ✕ closes it", async () => {
        await mountBar();
        setCall(calls, bus, callSnap({ phase: "ringing", invitingSessionId: 9, name: "Bob" }));
        await flush();
        setCall(calls, bus, { phase: "idle", name: "", configId: null, channelId: null, cause: "missed" });
        bus.trigger(Events.CALL_NOTICE, { what: "missed", name: "Bob" });
        await flush();
        const notice = host.querySelector<HTMLElement>(".chat-call-notice")!;
        expect(notice.textContent).toContain(fr["chat.call_missed"].replace("{name}", "Bob"));
        notice.querySelector<HTMLElement>(".chat-call-notice__close")!.click();
        await flush();
        expect(host.querySelector(".chat-call-notice")).toBeNull();
        bus.trigger(Events.CALL_NOTICE, { what: "mic_denied" });
        await flush();
        expect(host.querySelector(".chat-call-notice")!.textContent).toContain(fr["chat.call_mic_denied"]);
    });

    it("a missed call without a name names no one, not the call shown before", async () => {
        await mountBar();
        setCall(calls, bus, callSnap({ phase: "active", everActive: true, selfSessionId: 3, name: "Bob" }));
        await flush();
        setCall(calls, bus, { phase: "idle", name: "", configId: null, channelId: null, cause: "local" });
        // An answer to a call already over: the service names it when it knows the conversation, else nothing
        bus.trigger(Events.CALL_NOTICE, { what: "missed" });
        await flush();
        expect(host.querySelector(".chat-call-notice__text")!.textContent).toBe(fr["chat.call_missed_unnamed"]);
        bus.trigger(Events.CALL_NOTICE, { what: "missed", name: "Carol" });
        await flush();
        expect(host.querySelector(".chat-call-notice__text")!.textContent).toBe(
            fr["chat.call_missed"].replace("{name}", "Carol"));
    });

    it("a call already running elsewhere says so under the bar", async () => {
        await mountBar();
        bus.trigger(Events.CALL_NOTICE, { what: "already_in_call" });
        await flush();
        expect(host.querySelector(".chat-call-notice__text")!.textContent).toBe(fr["chat.call_already_running"]);
    });

    it("reserves its height on the body only while it shows", async () => {
        const marked = () => document.body.classList.contains(CALL_BAR_SHOWN);
        await mountBar();
        expect(marked()).toBe(false);
        setCall(calls, bus, callSnap({ phase: "ringing", invitingSessionId: 9 }));
        await flush();
        expect(marked()).toBe(false);
        setCall(calls, bus, { phase: "active", everActive: true, selfSessionId: 3, invitingSessionId: null });
        await flush();
        expect(marked()).toBe(true);
        // On the call screen the bar hides, and the screen starts at the top again
        bar()!.querySelector<HTMLElement>(".chat-call-bar__open")!.click();
        await flush();
        expect(marked()).toBe(false);
        window.history.pushState({}, "", "/chat/a/5");
        window.dispatchEvent(new PopStateEvent("popstate"));
        await flush();
        expect(marked()).toBe(true);
        setCall(calls, bus, { phase: "idle" });
        await flush();
        expect(marked()).toBe(false);
        setCall(calls, bus, { phase: "active" });
        await flush();
        expect(marked()).toBe(true);
        destroy!();
        destroy = null;
        expect(marked()).toBe(false);
    });

    it("a build without calls shows nothing", async () => {
        const c = await mount(ChatCallBarComponent, host, {
            env: { eventBus: bus, syncService: { chat: { calls: null } } },
        } as unknown as Parameters<typeof mount>[2]);
        destroy = () => (c as unknown as { __owl__: { app: { destroy(): void } } }).__owl__.app.destroy();
        await flush();
        expect(host.querySelector(".chat-call-bar")).toBeNull();
    });
});
