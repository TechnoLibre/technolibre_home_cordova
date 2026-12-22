// @vitest-environment jsdom
/**
 * The call screen (/chat/call), mounted on the real Owl: the call's name
 * and status, the other participants with their mute and their link's
 * quality, the mute, audio output and hang-up controls, the reconnecting
 * banner, and what it shows once the call is over.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the screen on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<h1 class="heading-stub" t-esc="props.title"/>`;
    }
    return { HeadingComponent };
});

import { EventBus, mount } from "@odoo/owl";
import { ChatCallComponent, QUALITY_GOOD_PACKETS, qualityOf } from "../components/chat/chat_call_component";
import { Events } from "../constants/events";
import { translations as fr } from "../i18n/fr";
import type { PeerStats } from "../services/chat/call/callMesh";
import { asService, callSnap, fakeCalls, rtcSession, setCall, type FakeCalls } from "./setup/fakeCallService";

let host: HTMLElement;
let bus: EventBus;
let calls: FakeCalls;
let navigated: string[];
let screen: { pollQuality(): Promise<void> } | null;
let destroy: (() => void) | null;

/** Owl renders on the next animation frame. */
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

async function mountScreen() {
    const c = await mount(ChatCallComponent, host, {
        env: { eventBus: bus, syncService: { chat: { calls: asService(calls) } } },
    } as unknown as Parameters<typeof mount>[2]);
    screen = c as unknown as { pollQuality(): Promise<void> };
    destroy = () => (c as unknown as { __owl__: { app: { destroy(): void } } }).__owl__.app.destroy();
    await flush();
}

const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const stats = (inPackets: number): PeerStats => ({ ice: "connected", inPackets, inEnergy: 0, outPackets: 0, lost: 0 });

beforeEach(() => {
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => (k === "app_lang" ? "fr" : null),
        setItem: () => {},
        removeItem: () => {},
    });
    window.history.replaceState({}, "", "/chat/call");
    host = document.createElement("div");
    document.body.appendChild(host);
    bus = new EventBus();
    navigated = [];
    bus.addEventListener(Events.ROUTER_NAVIGATION, (ev: Event) => navigated.push((ev as CustomEvent).detail.url));
    calls = fakeCalls(callSnap({ phase: "active", everActive: true, selfSessionId: 3, remoteIds: [4] }));
    calls.rosters.set("a/5", [rtcSession(3, "Moi"), rtcSession(4, "Alice Roy")]);
    screen = null;
    destroy = null;
});

afterEach(() => {
    destroy?.();
    host.remove();
    window.history.replaceState({}, "", "/");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("call screen", () => {
    it("shows the call's name, the duration and the other participants", async () => {
        await mountScreen();
        expect(q(".heading-stub")!.textContent).toBe(fr["chat.call_title"]);
        expect(q(".chat-call__name")!.textContent).toBe("Alice Roy");
        expect(q(".chat-call__status")!.textContent).toBe("0:00");
        const people = [...host.querySelectorAll<HTMLElement>(".chat-call__person")];
        expect(people.map((p) => p.querySelector(".chat-call__person-name")!.textContent)).toEqual(["Alice Roy"]);
        expect(people[0].querySelector(".chat-call__person-muted")).toBeNull();
        calls.rosters.set("a/5", [rtcSession(3, "Moi"), rtcSession(4, "Alice Roy", { isSelfMuted: true })]);
        bus.trigger(Events.CALL_CHANGED);
        await flush();
        expect(q(".chat-call__person-muted")!.getAttribute("aria-label")).toBe(fr["chat.call_person_muted"]);
    });

    it("mute toggles setMuted and the label", async () => {
        await mountScreen();
        const mute = () => q(".chat-call__mute")!;
        expect(mute().textContent).toContain(fr["chat.call_mute"]);
        // The label names what a tap does: a pressed state on top would contradict it
        expect(mute().hasAttribute("aria-pressed")).toBe(false);
        mute().click();
        expect(calls.setMuted).toHaveBeenCalledWith(true);
        setCall(calls, bus, { muted: true });
        await flush();
        expect(mute().textContent).toContain(fr["chat.call_unmute"]);
        expect(mute().hasAttribute("aria-pressed")).toBe(false);
        mute().click();
        expect(calls.setMuted).toHaveBeenLastCalledWith(false);
    });

    it("reconnecting shows the banner", async () => {
        await mountScreen();
        // The live region is there before the banner, so a screen reader announces the banner as it appears
        const region = q(".chat-call__banner-region")!;
        expect(region.getAttribute("role")).toBe("status");
        expect(q(".chat-call__banner")).toBeNull();
        setCall(calls, bus, { phase: "reconnecting", busDown: true });
        await flush();
        expect(q(".chat-call__banner-region")).toBe(region);
        expect(region.querySelector(".chat-call__banner")!.textContent).toBe(fr["chat.call_reconnecting"]);
        setCall(calls, bus, { phase: "active", busDown: false });
        await flush();
        expect(q(".chat-call__banner")).toBeNull();
        expect(q(".chat-call__banner-region")).toBe(region);
    });

    it("rates each peer's link from its packets between two reads", async () => {
        expect(qualityOf(undefined, stats(500))).toBeNull();
        expect(qualityOf(stats(100), stats(100 + QUALITY_GOOD_PACKETS))).toBe("good");
        expect(qualityOf(stats(100), stats(100 + QUALITY_GOOD_PACKETS - 1))).toBe("poor");
        await mountScreen();
        calls.stats = new Map([[4, stats(100)]]);
        await screen!.pollQuality();
        await flush();
        expect(q(".chat-call__person-quality")).toBeNull();
        calls.stats = new Map([[4, stats(100 + QUALITY_GOOD_PACKETS)]]);
        await screen!.pollQuality();
        await flush();
        expect(q(".chat-call__person-quality")!.textContent).toBe(fr["chat.call_quality_good"]);
    });

    it("hang up ends the call; the audio output opens the call settings", async () => {
        await mountScreen();
        q(".chat-call__route")!.click();
        await flush();
        expect(q(".chat-call-settings")).not.toBeNull();
        q(".chat-call__hangup")!.click();
        expect(calls.hangup).toHaveBeenCalledTimes(1);
    });

    it("once the call is over, says so and leads back to its conversation", async () => {
        await mountScreen();
        setCall(calls, bus, { phase: "idle", configId: null, channelId: null, cause: "local" });
        await flush();
        expect(q(".chat-call__none")!.textContent).toBe(fr["chat.call_ended"]);
        expect(q(".chat-call__mute")).toBeNull();
        q(".chat-call__back")!.click();
        expect(navigated).toEqual(["/chat/a/5"]);
    });
});
