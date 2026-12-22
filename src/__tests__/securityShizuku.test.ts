// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

// The suite's Owl stub renders nothing: this file mounts the page on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<h1 class="heading-stub" t-esc="props.title"/>`;
    }
    return { HeadingComponent };
});

import { App } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";
import { __clearPluginMocks, __setPluginMock } from "../__mocks__/@capacitor/core";
import {
    OptionsSecurityShizukuComponent,
    SHIZUKU_STEPS,
} from "../components/options/security/options_security_shizuku_component";
import { ShizukuCard } from "../components/options/security/shizuku_card";
import { shizukuLine } from "../components/options/security/shizuku_check";
import type { ShizukuView } from "../components/options/security/shizuku_check";
import { SECURITY_SHIZUKU_ROUTE, SECURITY_TOOLS } from "../components/options/security/options_security_component";
import type { ShizukuState, ShizukuStatus } from "../plugins/shizukuPlugin";
import { FEATURE_TREE, type FeatureNode } from "../data/featureCatalog";
import { translations as fr } from "../i18n/fr";
import { translations as en } from "../i18n/en";
import { t } from "../i18n";

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };

const ROUTES = readFileSync("src/js/routes.ts", "utf8");

const STATUSES: ShizukuStatus[] = ["removed", "not_installed", "not_running", "unsupported", "not_granted", "denied", "granted"];

const state = (status: ShizukuStatus, over: Partial<ShizukuState> = {}): ShizukuState => ({
    inBuild: status !== "removed", status, uid: status === "granted" ? 2000 : null,
    version: status === "granted" ? 13 : null, ...over,
});

type Listener = (s: ShizukuState) => void;

let shizuku: {
    getShizuku: ReturnType<typeof vi.fn>;
    requestShizuku: ReturnType<typeof vi.fn>;
    openShizuku: ReturnType<typeof vi.fn>;
    addListener: ReturnType<typeof vi.fn>;
};
let listeners: Map<string, Listener>;
let removed: ReturnType<typeof vi.fn>;
let host: HTMLElement;
let owlApp: { destroy(): void } | null = null;
let urls: string[];

function env(): { eventBus: EventTarget } {
    const eventBus = new EventTarget();
    eventBus.addEventListener("routernav", (e) => urls.push((e as CustomEvent).detail.url));
    return { eventBus };
}

async function mountPage(s: ShizukuState | Error = state("not_granted"), native = true): Promise<void> {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(native);
    if (s instanceof Error) shizuku.getShizuku.mockRejectedValue(s);
    else shizuku.getShizuku.mockResolvedValue(s);
    const owl = new App(OptionsSecurityShizukuComponent, { env: env(), props: {} });
    await owl.mount(host);
    owlApp = owl;
    await settle();
}

async function mountCard(s: ShizukuView, todo: "18" | "19"): Promise<void> {
    const owl = new App(ShizukuCard, { env: env(), props: { state: s, todo } });
    await owl.mount(host);
    owlApp = owl;
    await settle();
}

const text = (el: Element | null) => el!.textContent!.replace(/\s+/g, " ").trim();
const status = () => text(host.querySelector("[data-shizuku-status]"));

beforeEach(() => {
    listeners = new Map();
    removed = vi.fn(async () => undefined);
    shizuku = {
        getShizuku: vi.fn(),
        requestShizuku: vi.fn(async () => state("granted")),
        openShizuku: vi.fn(async () => undefined),
        addListener: vi.fn(async (event: string, fn: Listener) => {
            listeners.set(event, fn);
            return { remove: removed };
        }),
    };
    __setPluginMock("ShizukuPlugin", shizuku);
    urls = [];
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    owlApp?.destroy();
    owlApp = null;
    host.remove();
    __clearPluginMocks();
    vi.restoreAllMocks();
});

describe("OptionsSecurityShizukuComponent", () => {
    it("names each status, and unreadable when the state does not come", async () => {
        for (const s of STATUSES) {
            await mountPage(state(s));
            expect(status(), s).toBe(t(`security.shizuku.status.${s}`));
            owlApp!.destroy();
            owlApp = null;
        }
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await mountPage(new Error("gone"));
        expect(status()).toBe(t("security.shizuku.status.unread"));
        expect(text(host.querySelector(".heading-stub"))).toBe(t("security.shizuku.title"));
        expect(text(host.querySelector(".guide__lead"))).toBe(t("security.shizuku.intro"));
    });

    it("asks the permission only when it can be granted", async () => {
        await mountPage(state("not_granted"));
        expect(host.querySelector("[data-shizuku-open]")).toBeNull();
        host.querySelector<HTMLButtonElement>("[data-shizuku-request]")!.click();
        await settle();
        expect(shizuku.requestShizuku).toHaveBeenCalledTimes(1);
        expect(status()).toBe(t("security.shizuku.status.granted"));
        expect(host.querySelector("[data-shizuku-request]")).toBeNull();
        expect(text(host.querySelector("[data-shizuku-uid]"))).toBe(t("security.shizuku.uid.shell"));
        owlApp!.destroy();
        owlApp = null;
        for (const s of ["granted", "removed", "not_installed"] as const) {
            await mountPage(state(s));
            expect(host.querySelector("[data-shizuku-request]"), s).toBeNull();
            expect(host.querySelector("[data-shizuku-open]"), s).toBeNull();
            owlApp!.destroy();
            owlApp = null;
        }
        for (const s of ["denied", "not_running", "unsupported"] as const) {
            await mountPage(state(s));
            expect(host.querySelector("[data-shizuku-request]"), s).toBeNull();
            host.querySelector<HTMLButtonElement>("[data-shizuku-open]")!.click();
            await settle();
            owlApp!.destroy();
            owlApp = null;
        }
        expect(shizuku.openShizuku).toHaveBeenCalledTimes(3);
    });

    it("says when the request or the opening fails", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        shizuku.requestShizuku.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "not_running" }));
        await mountPage(state("not_granted"));
        host.querySelector<HTMLButtonElement>("[data-shizuku-request]")!.click();
        await settle();
        expect(host.textContent).toContain(t("security.shizuku.request_failed"));
        owlApp!.destroy();
        owlApp = null;
        shizuku.openShizuku.mockRejectedValueOnce(new Error("x"));
        await mountPage(state("not_running"));
        host.querySelector<HTMLButtonElement>("[data-shizuku-open]")!.click();
        await settle();
        expect(host.textContent).toContain(t("security.shizuku.open_failed"));
    });

    it("names the user Shizuku runs as", async () => {
        await mountPage(state("granted", { uid: 0 }));
        expect(text(host.querySelector("[data-shizuku-uid]"))).toBe(t("security.shizuku.uid.root"));
        owlApp!.destroy();
        owlApp = null;
        await mountPage(state("granted", { uid: 1000 }));
        expect(text(host.querySelector("[data-shizuku-uid]"))).toBe(t("security.shizuku.uid.other", { uid: 1000 }));
        owlApp!.destroy();
        owlApp = null;
        await mountPage(state("not_granted"));
        expect(host.querySelector("[data-shizuku-uid]")).toBeNull();
    });

    it("follows the state while mounted", async () => {
        await mountPage(state("not_running"));
        expect(shizuku.addListener).toHaveBeenCalledWith("shizukuState", expect.any(Function));
        listeners.get("shizukuState")!(state("not_granted"));
        await settle();
        expect(status()).toBe(t("security.shizuku.status.not_granted"));
        expect(host.querySelector("[data-shizuku-request]")).not.toBeNull();
        owlApp!.destroy();
        owlApp = null;
        await settle();
        expect(removed).toHaveBeenCalledTimes(1);
    });

    it("removed from this build says so and offers nothing", async () => {
        await mountPage({ inBuild: false, status: "removed", uid: null, version: null });
        expect(status()).toBe(t("security.shizuku.status.removed"));
        expect(host.textContent).toContain(t("security.shizuku.todo"));
        expect(host.querySelectorAll("button")).toHaveLength(0);
        expect(host.querySelector("[data-shizuku-step]")).toBeNull();
    });

    it("says how to start it and why the device check flags debugging", async () => {
        await mountPage(state("not_installed"));
        const steps = [...host.querySelectorAll<HTMLElement>("[data-shizuku-step]")];
        const order = ["install", "developer", "debugging", "pair", "start", "grant"];
        expect(SHIZUKU_STEPS).toEqual(order);
        expect(steps.map((s) => s.dataset.shizukuStep)).toEqual(order);
        expect(steps.map((s) => text(s))).toEqual(order.map((id) => t(`security.shizuku.steps.step.${id}`)));
        expect(host.textContent).toContain(t("security.shizuku.steps.title"));
        expect(text(host.querySelector("[data-shizuku-debugging]"))).toBe(t("security.shizuku.debugging_note"));
        expect(text(host.querySelector("[data-shizuku-android17]"))).toBe(t("security.shizuku.android17"));
        expect(text(host.querySelector("[data-shizuku-todo]"))).toBe(t("security.shizuku.todo"));
    });

    it("off Android reads nothing", async () => {
        await mountPage(state("granted"), false);
        expect(shizuku.getShizuku).not.toHaveBeenCalled();
        expect(shizuku.addListener).not.toHaveBeenCalled();
        expect(text(host.querySelector(".security__native-only"))).toBe(t("security.shizuku.native_only"));
        expect(host.querySelector("[data-shizuku-status]")).toBeNull();
    });
});

describe("ShizukuCard", () => {
    it("the card links to the guide and hides once granted", async () => {
        await mountCard(state("not_running"), "19");
        expect(host.textContent).toContain(t("security.shizuku.status.not_running"));
        expect(host.textContent).toContain(t("security.shizuku.card.todo", { todo: "19" }));
        host.querySelector<HTMLButtonElement>("[data-shizuku-guide]")!.click();
        expect(urls).toEqual([SECURITY_SHIZUKU_ROUTE]);
        expect(text(host.querySelector("[data-shizuku-guide]"))).toBe(`${t("security.shizuku.card.guide")} ›`);
        owlApp!.destroy();
        owlApp = null;
        await mountCard(state("granted"), "18");
        expect(host.innerHTML).toBe("");
    });

    it("removed from the build shows its line and the TODO entry only", async () => {
        await mountCard(state("removed"), "18");
        expect(host.textContent).toContain(t("security.shizuku.status.removed"));
        expect(host.textContent).toContain(t("security.shizuku.card.todo", { todo: "18" }));
        expect(host.querySelector("[data-shizuku-guide]")).toBeNull();
    });

    it("an unreadable state says so and still links to the guide", async () => {
        await mountCard(null, "18");
        expect(host.textContent).toContain(t("security.shizuku.status.unread"));
        expect(host.querySelector("[data-shizuku-guide]")).not.toBeNull();
    });
});

describe("Shizuku wiring", () => {
    it("lists the guide after the app audit, routes it before /options", () => {
        expect(SECURITY_TOOLS.map((tool) => tool.id)).toEqual(
            ["practices", "device", "network", "servers", "app", "ports", "lan", "audit", "shizuku", "log", "hibp", "lost"],
        );
        expect(SECURITY_TOOLS.find((tool) => tool.id === "shizuku")).toMatchObject({
            url: SECURITY_SHIZUKU_ROUTE, icon: "power", titleKey: "security.shizuku.title", textKey: "security.tools.shizuku",
        });
        expect(SECURITY_SHIZUKU_ROUTE).toBe("/options/security/shizuku");
        const at = ROUTES.indexOf('{ pathname: "/options/security/shizuku", component: OptionsSecurityShizukuComponent }');
        expect(at).toBeGreaterThan(0);
        expect(at).toBeLessThan(ROUTES.indexOf('{ pathname: "/options", '));
    });

    it("lists the page in the catalog", () => {
        const walk = (ns: FeatureNode[], id: string): FeatureNode | undefined =>
            ns.map((n) => (n.id === id ? n : walk(n.children ?? [], id))).find(Boolean);
        const node = walk(FEATURE_TREE, "security.shizuku")!;
        expect(node.permissions).toEqual(["shizuku"]);
        expect(node.files).toContain("src/components/options/security/options_security_shizuku_component.ts");
        expect(node.files).toContain("android/app/src/noshizuku/java/ca/erplibre/home/ShizukuBridge.java");
        expect(node.tests).toContain("src/__tests__/securityShizuku.test.ts");
    });

    it("maps each status to its line and its action", () => {
        expect(STATUSES.map((s) => shizukuLine(state(s)).action)).toEqual(
            [null, null, "open", "open", "request", "open", null],
        );
        expect(shizukuLine(null)).toEqual({ key: "security.shizuku.status.unread", action: null });
    });

    it("has every key in French and in English", () => {
        const keys = new Set<string>();
        for (const s of STATUSES) keys.add(shizukuLine(state(s)).key);
        keys.add(shizukuLine(null).key);
        for (const id of SHIZUKU_STEPS) keys.add(`security.shizuku.steps.step.${id}`);
        for (const k of ["title", "intro", "status_title", "reading", "request", "request_failed", "open", "open_failed",
            "steps.title", "debugging_note", "android17", "todo", "card.todo", "card.guide", "native_only",
            "uid.shell", "uid.root", "uid.other"]) keys.add(`security.shizuku.${k}`);
        keys.add("security.tools.shizuku");
        for (const k of keys) {
            expect(fr[k], `fr ${k}`).toBeTruthy();
            expect(en[k], `en ${k}`).toBeTruthy();
        }
    });

    it("names the pairing-code menu as Android shows it, in each language", () => {
        const pair = "security.shizuku.steps.step.pair";
        expect(fr[pair]).toContain("« Associer l'appareil avec un code d'association »");
        expect(en[pair]).toContain("« Pair device with pairing code »");
        for (const dict of [fr, en]) expect(dict[pair]).toMatch(/\b6\b/);
        expect(fr["security.shizuku.steps.step.install"]).toContain("root n'est pas nécessaire");
        expect(en["security.shizuku.steps.step.install"]).toContain("Root is not needed");
    });
});
