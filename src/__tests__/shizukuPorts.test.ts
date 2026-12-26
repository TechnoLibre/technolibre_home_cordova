// @vitest-environment jsdom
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
vi.mock("@capacitor/app", () => ({
    App: { addListener: vi.fn(async () => ({ remove: vi.fn(async () => undefined) })) },
}));

import { App } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";
import { __clearPluginMocks, __setPluginMock } from "../__mocks__/@capacitor/core";
import {
    buildShellFindings,
    connectionLine,
    connectionRows,
    ownerLabel,
    shellTitle,
    sourceLabel,
} from "../components/options/security/shell_ports_check";
import {
    OptionsSecurityPortsComponent,
    PORTS_SHIZUKU_ID,
    SECURITY_PORTS_SHIZUKU_URL,
} from "../components/options/security/options_security_ports_component";
import { PERMISSIONS_OPTIONS_ROUTE } from "../components/options/security/device_check";
import type { ScanRule } from "../plugins/securityPlugin";
import type { AppSockets, ShellNames, ShellPorts, ShellSocket, ShizukuState, ShizukuStatus } from "../plugins/shizukuPlugin";
import { FEATURE_TREE, type FeatureNode } from "../data/featureCatalog";
import { translations as fr } from "../i18n/fr";
import { translations as en } from "../i18n/en";
import { t } from "../i18n";

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };
const tr = (key: string, params?: Record<string, string | number>) => t(key, params);

const sock = (over: Partial<ShellSocket> = {}): ShellSocket => ({
    proto: "tcp", address: "0.0.0.0", port: 5555, portText: "5555", state: "LISTEN", uid: 2000, owner: "system",
    name: "shell", label: null, program: "", exposure: "all", exposed: true, rule: "adb", service: "adb tcpip", ...over,
});
const app = (over: Partial<AppSockets> = {}): AppSockets => ({
    owner: "package", name: "com.exemple.notes", label: null, uids: [10123], listening: 0, exposed: 0, unknown: 0,
    established: 0, remotes: 0, internet: 0, unnamed: 0, ports: [], ...over,
});
const reading = (over: Partial<ShellPorts> = {}): ShellPorts => ({
    source: "ss", error: null, names: "read", sockets: [], apps: [], unnamed: 0, truncated: false, incomplete: false,
    readAt: 1_000, ...over,
});
const LOOPBACK_UDP = sock({
    proto: "udp", address: "127.0.0.1", port: 8080, portText: "8080", state: "UNCONN", uid: 10123, owner: "package",
    name: "com.exemple.notes", label: "Notes", exposure: "loopback", exposed: false, rule: null, service: null,
});

describe("buildShellFindings", () => {
    it("a failed, truncated or missing reading never says that no app listens", () => {
        const failed = buildShellFindings(reading({ source: null, error: "error: closed" }), tr);
        expect(failed).toEqual([{
            id: "shell_failed", status: "unknown", textKey: "security.ports.shell.failed", textParams: { error: "error: closed" },
        }]);
        expect(buildShellFindings(reading({ source: null, error: "", sockets: [sock()] }), tr).map((f) => f.id))
            .toEqual(["shell_failed"]);

        const truncated = buildShellFindings(reading({ truncated: true }), tr);
        expect(truncated.map((f) => [f.id, f.status])).toEqual([["shell_truncated", "unknown"]]);

        // /proc/net served, one of its files refused
        const incomplete = buildShellFindings(reading({ source: "proc", incomplete: true }), tr);
        expect(incomplete).toEqual([{ id: "shell_incomplete", status: "unknown", textKey: "security.ports.shell.incomplete" }]);

        const off = buildShellFindings(reading({ names: "option_off" }), tr);
        expect(off[0]).toMatchObject({
            id: "shell_names", status: "unknown", textKey: "security.ports.shell.names.option_off",
            link: { url: PERMISSIONS_OPTIONS_ROUTE },
        });
        const unread = buildShellFindings(reading({ names: "unread" }), tr)[0];
        expect(unread).toMatchObject({ id: "shell_names", textKey: "security.ports.shell.names.unread" });
        expect(unread.link).toBeUndefined();

        const unnamed = buildShellFindings(reading({ unnamed: 2 }), tr);
        expect(unnamed).toEqual([{
            id: "shell_unnamed", status: "unknown", textKey: "security.ports.shell.unnamed_other", textParams: { count: 2 },
        }]);
        expect(buildShellFindings(reading({ unnamed: 1 }), tr)[0].textKey).toBe("security.ports.shell.unnamed_one");

        for (const partial of [failed, truncated, incomplete, unnamed]) expect(partial.some((f) => f.status === "ok")).toBe(false);
        expect(buildShellFindings(reading(), tr)).toEqual([{ id: "shell_none", status: "ok", textKey: "security.ports.shell.none" }]);
    });

    it("orders and words each listening socket", () => {
        const fs = buildShellFindings(reading({ sockets: [sock(), LOOPBACK_UDP] }), tr);
        expect(fs.map((f) => [f.id, f.status])).toEqual([["shell_0", "fix"], ["shell_1", "review"]]);
        expect(fs[0]).toMatchObject({
            textKey: "security.ports.shell.socket.exposed_risk",
            textParams: { proto: "TCP", port: "5555", address: t("security.ports.shell.address_all"), rule: t("security.scan.rule.adb") },
        });
        expect(fs[1]).toMatchObject({
            textKey: "security.ports.shell.socket.local",
            textParams: { app: "Notes", proto: "UDP", port: "8080", address: "127.0.0.1" },
        });
        expect(fs[1].textParams?.rule).toBeUndefined();
        expect(shellTitle(fs[0], tr)).toBe(t("security.ports.shell.owner.system", { name: "shell" }));
        expect(shellTitle(fs[1], tr)).toBe("Notes");
        const local = buildShellFindings(reading({ sockets: [sock({ exposed: false, exposure: "loopback" })] }), tr)[0];
        expect(local.textKey).toBe("security.ports.shell.socket.local_risk");
        const exposed = buildShellFindings(reading({ sockets: [sock({ rule: null })] }), tr)[0];
        expect(exposed).toMatchObject({ status: "review", textKey: "security.ports.shell.socket.exposed" });
        expect(shellTitle({ id: "shell_none", status: "ok", textKey: "x" }, tr)).toBe(t("security.ports.heading.shell_none"));
    });

    it("never reads a socket of unknown exposure as local", () => {
        const unknown = sock({ address: "fe80::1", exposure: "link-local", exposed: null, rule: null, port: 8081, portText: "8081" });
        const fs = buildShellFindings(reading({ sockets: [unknown] }), tr);
        expect(fs).toEqual([expect.objectContaining({ id: "shell_0", status: "unknown", textKey: "security.ports.shell.socket.unknown" })]);
        expect(fs.some((f) => f.id === "shell_none")).toBe(false);
        // A rule native gives as for an exposed port keeps it to fix
        const ftp = buildShellFindings(reading({ sockets: [sock({ ...unknown, rule: "ftp" })] }), tr)[0];
        expect(ftp).toMatchObject({ status: "fix", textKey: "security.ports.shell.socket.unknown_risk" });
        expect(ftp.textParams?.rule).toBe(t("security.scan.rule.ftp"));
    });

    it("names an owner by label, then name, then uid", () => {
        expect(ownerLabel({ owner: "package", name: "com.exemple.notes", label: "Notes" }, tr)).toBe("Notes");
        expect(ownerLabel({ owner: "package", name: "com.exemple.notes", label: null }, tr)).toBe("com.exemple.notes");
        expect(ownerLabel({ owner: "system", name: "", label: null, uid: 2950 }, tr))
            .toBe(t("security.ports.shell.owner.system_unnamed", { uid: "2950" }));
        expect(ownerLabel({ owner: "unknown", name: "", label: null, uid: 10999 }, tr))
            .toBe(t("security.ports.shell.owner.unknown", { uid: "10999" }));
        expect(ownerLabel({ owner: "unknown", name: "", label: null, uids: [] }, tr)).toBe(t("security.ports.shell.owner.unknown_none"));
        expect(ownerLabel({ owner: "unknown", name: "", label: null, uid: null }, tr)).toBe(t("security.ports.shell.owner.unknown_none"));
        expect(ownerLabel({ owner: "removed", name: "", label: null }, tr)).toBe(t("security.ports.shell.owner.removed"));
        expect(ownerLabel({ owner: "tethering", name: "", label: null }, tr)).toBe(t("security.ports.shell.owner.tethering"));
    });

    it("connections per app", () => {
        const rows = connectionRows(reading({
            apps: [app({ name: "org.exemple.cartes", established: 0 }), app({ established: 1 }),
                app({ owner: "system", name: "root", uids: [0], established: 3, remotes: 2, internet: 1 })],
        }));
        expect(rows.map((a) => [a.name, a.established])).toEqual([["root", 3], ["com.exemple.notes", 1]]);
    });

    it("words a connection line with a plural for each count", () => {
        expect(connectionLine(app({ established: 1, remotes: 1, internet: 0 }), tr)).toBe(t("security.ports.shell.connections.line", {
            connections: t("security.ports.shell.connections.count_one", { count: 1 }),
            hosts: t("security.ports.shell.connections.hosts_one", { count: 1 }),
            internet: 0,
        }));
        expect(connectionLine(app({ established: 3, remotes: 2, internet: 1 }), tr)).toBe(t("security.ports.shell.connections.line", {
            connections: t("security.ports.shell.connections.count_other", { count: 3 }),
            hosts: t("security.ports.shell.connections.hosts_other", { count: 2 }),
            internet: 1,
        }));
        expect(fr["security.ports.shell.connections.count_one"]).toBe("1 connexion");
        expect(fr["security.ports.shell.connections.hosts_one"]).toBe("1 hôte");
    });

    it("names the source by its tool and a wildcard address in words", () => {
        expect(sourceLabel("ss")).toBe("ss");
        expect(sourceLabel("netstat")).toBe("netstat");
        expect(sourceLabel("proc")).toBe("/proc/net");
        expect(sourceLabel(null)).toBeNull();
        for (const address of ["*", "::", "0.0.0.0"]) {
            const f = buildShellFindings(reading({ sockets: [sock({ address, exposure: "all" })] }), tr)[0];
            expect(f.textParams?.address).toBe(t("security.ports.shell.address_all"));
        }
        const linkLocal = buildShellFindings(reading({ sockets: [sock({ address: "fe80::1", exposure: "link-local" })] }), tr)[0];
        expect(linkLocal.textParams?.address).toBe("fe80::1");
    });
});

// ── The page ─────────────────────────────────────────────────────────────────

type Listener = (s: ShizukuState) => void;

let shizuku: {
    getShizuku: ReturnType<typeof vi.fn>;
    readPorts: ReturnType<typeof vi.fn>;
    addListener: ReturnType<typeof vi.fn>;
};
let listeners: Map<string, Listener>;
let removed: ReturnType<typeof vi.fn>;
let host: HTMLElement;
let owlApp: { destroy(): void } | null = null;
let urls: string[];

const state = (status: ShizukuStatus): ShizukuState => ({
    inBuild: status !== "removed", status, uid: status === "granted" ? 2000 : null, version: status === "granted" ? 13 : null,
});

async function mountPage(s: ShizukuStatus = "granted", env: Record<string, unknown> = {}): Promise<void> {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    shizuku.getShizuku.mockResolvedValue(state(s));
    const eventBus = new EventTarget();
    eventBus.addEventListener("routernav", (e) => urls.push((e as CustomEvent).detail.url));
    const owl = new App(OptionsSecurityPortsComponent, { env: { eventBus, ...env }, props: {} });
    await owl.mount(host);
    owlApp = owl;
    await settle();
}

const section = () => host.querySelector<HTMLElement>('[data-section="shell"]')!;
const text = (el: Element | null) => el!.textContent!.replace(/\s+/g, " ").trim();
const readButton = () => section().querySelector<HTMLButtonElement>("[data-shell-read]");
const shellIds = () => [...section().querySelectorAll<HTMLElement>("[data-finding]")].map((c) => c.dataset.finding);

const GRANTED_READING = reading({
    sockets: [sock(), LOOPBACK_UDP],
    apps: [app({ owner: "system", name: "shell", uids: [2000], listening: 1, exposed: 1 }),
        app({ label: "Notes", listening: 1, established: 3, remotes: 2, internet: 1 })],
});

beforeEach(() => {
    listeners = new Map();
    removed = vi.fn(async () => undefined);
    urls = [];
    shizuku = {
        getShizuku: vi.fn(async () => state("granted")),
        readPorts: vi.fn(async () => GRANTED_READING),
        addListener: vi.fn(async (event: string, fn: Listener) => {
            listeners.set(event, fn);
            return { remove: removed };
        }),
    };
    __setPluginMock("ShizukuPlugin", shizuku);
    __setPluginMock("SecurityPlugin", {
        getScan: vi.fn(async () => ({ scan: null, running: null })),
        getScanCapabilities: vi.fn(async () => ({ scanService: true })),
        addListener: vi.fn(async () => ({ remove: vi.fn(async () => undefined) })),
    });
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

describe("Ports page, Shizuku section", () => {
    it("without Shizuku the section shows the card with TODO [19]", async () => {
        await mountPage("not_installed");
        expect(text(section().querySelector("h2"))).toBe(t("security.ports.shell.title"));
        const card = section().querySelector("[data-shizuku-card]");
        expect(card).not.toBeNull();
        expect(text(card)).toContain(t("security.shizuku.status.not_installed"));
        expect(text(card)).toContain(t("security.shizuku.card.todo", { todo: "19" }));
        expect(readButton()).toBeNull();
        expect(shizuku.readPorts).not.toHaveBeenCalled();
    });

    it("an unreadable state shows the card, never the read button", async () => {
        vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
        shizuku.getShizuku.mockRejectedValue(new Error("x"));
        const owl = new App(OptionsSecurityPortsComponent, { env: { eventBus: new EventTarget() }, props: {} });
        await owl.mount(host);
        owlApp = owl;
        await settle();
        expect(text(section().querySelector("[data-shizuku-card]"))).toContain(t("security.shizuku.status.unread"));
        expect(readButton()).toBeNull();
    });

    it("granted shows the read button and calls readPorts once per click", async () => {
        let answer!: (r: ShellPorts) => void;
        shizuku.readPorts.mockImplementationOnce(() => new Promise<ShellPorts>((r) => { answer = r; }));
        await mountPage("granted");
        expect(section().querySelector("[data-shizuku-card]")).toBeNull();
        expect(shizuku.readPorts).not.toHaveBeenCalled();
        const live = () => text(section().querySelector('[data-shell-live][role="status"]'));
        expect(live()).toBe("");
        readButton()!.focus();
        readButton()!.click();
        await settle();
        // The button stays focusable while reading: aria-disabled, never disabled
        expect(readButton()!.disabled).toBe(false);
        expect(readButton()!.getAttribute("aria-disabled")).toBe("true");
        expect(document.activeElement).toBe(readButton());
        expect(text(readButton())).toBe(t("security.ports.shell.reading"));
        expect(live()).toBe(t("security.ports.shell.reading"));
        readButton()!.click();
        await settle();
        expect(shizuku.readPorts).toHaveBeenCalledTimes(1);
        answer(GRANTED_READING);
        await settle();
        expect(readButton()!.hasAttribute("aria-disabled")).toBe(false);
        expect(text(readButton())).toBe(t("security.ports.shell.read"));
        expect(live()).toBe(t("security.score", { ok: 0, fix: 1, unknown: 0 }));
        expect(shellIds()).toEqual(["shell_0", "shell_1"]);
        expect(text(section().querySelector("[data-shell-source]"))).toBe(t("security.ports.shell.source", { source: "ss" }));
        expect(text(section().querySelector("[data-shell-score]"))).toBe(t("security.score", { ok: 0, fix: 1, unknown: 0 }));
        expect(text(section().querySelector("[data-shell-review]"))).toBe(t("security.review_count", { review: 1 }));
        expect(text(section().querySelector('[data-finding="shell_1"] h3'))).toBe("Notes");
        const rows = [...section().querySelectorAll("[data-shell-app]")].map(text);
        expect(rows).toEqual([`Notes · ${connectionLine(app({ established: 3, remotes: 2, internet: 1 }), tr)}`]);
        readButton()!.click();
        await settle();
        expect(shizuku.readPorts).toHaveBeenCalledTimes(2);
    });

    it("a reading without connections says so", async () => {
        shizuku.readPorts.mockResolvedValue(reading({ source: "proc" }));
        await mountPage("granted");
        readButton()!.click();
        await settle();
        expect(shellIds()).toEqual(["shell_none"]);
        expect(text(section().querySelector("[data-shell-source]"))).toBe(t("security.ports.shell.source", { source: "/proc/net" }));
        expect(text(section().querySelector("[data-shell-connections-none]"))).toBe(t("security.ports.shell.connections.none"));
    });

    it("option off names nobody and links to the option", async () => {
        shizuku.readPorts.mockResolvedValue(reading({
            names: "option_off",
            sockets: [{ ...LOOPBACK_UDP, owner: "unknown", name: "", label: null }],
        }));
        await mountPage("granted");
        readButton()!.click();
        await settle();
        expect(shellIds()).toEqual(["shell_names", "shell_0"]);
        expect(text(section().querySelector('[data-finding="shell_0"] h3'))).toBe(t("security.ports.shell.owner.unknown", { uid: "10123" }));
        expect(section().textContent).not.toContain("com.exemple.notes");
        section().querySelector<HTMLButtonElement>('[data-link="shell_names"]')!.click();
        expect(urls).toEqual([PERMISSIONS_OPTIONS_ROUTE]);
    });

    it("a reading goes to the log once it resolves", async () => {
        const recordShellPorts = vi.fn(async () => true);
        let answer!: (r: ShellPorts) => void;
        shizuku.readPorts.mockImplementationOnce(() => new Promise<ShellPorts>((r) => { answer = r; }));
        await mountPage("granted", { scanJournal: { recordShellPorts } });
        expect(recordShellPorts).not.toHaveBeenCalled();
        readButton()!.click();
        await settle();
        expect(recordShellPorts).not.toHaveBeenCalled();
        answer(GRANTED_READING);
        await settle();
        expect(recordShellPorts).toHaveBeenCalledTimes(1);
        expect(recordShellPorts).toHaveBeenCalledWith(GRANTED_READING);

        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        shizuku.readPorts.mockRejectedValueOnce(Object.assign(new Error("read_failed"), { code: "read_failed" }));
        readButton()!.click();
        await settle();
        expect(recordShellPorts).toHaveBeenCalledTimes(1);
    });

    it("a rejected read says so", async () => {
        shizuku.readPorts.mockRejectedValue(Object.assign(new Error("read_failed"), { code: "read_failed" }));
        await mountPage("granted");
        readButton()!.click();
        await settle();
        expect(text(section().querySelector("[data-shell-failed]"))).toBe(t("security.ports.shell.read_failed"));
        expect(text(section().querySelector("[data-shell-live]"))).toBe(t("security.ports.shell.read_failed"));
        expect(readButton()!.hasAttribute("aria-disabled")).toBe(false);
        expect(shellIds()).toEqual([]);
    });

    it("follows the state while mounted", async () => {
        await mountPage("not_running");
        expect(readButton()).toBeNull();
        listeners.get("shizukuState")!(state("granted"));
        await settle();
        expect(readButton()).not.toBeNull();
        owlApp!.destroy();
        owlApp = null;
        await settle();
        expect(removed).toHaveBeenCalledTimes(1);
    });

    it("off Android reads nothing through Shizuku", async () => {
        vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
        const owl = new App(OptionsSecurityPortsComponent, { env: { eventBus: new EventTarget() }, props: {} });
        await owl.mount(host);
        owlApp = owl;
        await settle();
        expect(shizuku.getShizuku).not.toHaveBeenCalled();
        expect(host.querySelector('[data-section="shell"]')).toBeNull();
    });
});

describe("Ports page, Shizuku anchor", () => {
    let scrolled: Element[];

    beforeEach(() => {
        scrolled = [];
        Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
    });

    afterEach(() => {
        delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
        history.replaceState(null, "", "/");
    });

    it("the Shizuku section carries the anchor the Shizuku page links to", async () => {
        await mountPage("not_installed");
        expect(section().id).toBe(PORTS_SHIZUKU_ID);
        expect(scrolled).toEqual([]);
    });

    it("opened at its anchor, brings the Shizuku section up, outlines it and gives it the focus", async () => {
        history.replaceState(null, "", SECURITY_PORTS_SHIZUKU_URL);
        await mountPage("not_installed");
        expect(scrolled).toEqual([section()]);
        expect(section().classList.contains("security__anchor--flash")).toBe(true);
        expect(document.activeElement).toBe(section());
        expect(location.hash).toBe("");
    });
});

describe("Shizuku ports texts and wiring", () => {
    it("the attribution names Shizuku and TODO [19]", () => {
        for (const dict of [fr, en]) {
            expect(dict["security.ports.attribution"]).toContain("Shizuku");
            expect(dict["security.ports.attribution"]).toContain("TODO › Mobile [19]");
        }
        expect(fr["security.ports.attribution"]).toContain(`« ${fr["security.ports.shell.title"].replace(" (Shizuku)", "")} »`);
        expect(en["security.ports.attribution"]).toContain(`« ${en["security.ports.shell.title"].replace(" (Shizuku)", "")} »`);
    });

    it("has every key in French and in English", () => {
        const keys = new Set<string>();
        const rules: ScanRule[] = ["ftp", "telnet", "smb", "rtsp", "mqtt", "database", "rdp", "adb", "vnc", "odoo_http"];
        const names: ShellNames[] = ["read", "option_off", "unread"];
        for (const source of ["ss", null] as const) {
            for (const name of names) {
                for (const [truncated, incomplete] of [[true, false], [false, true], [false, false]]) {
                    for (const unnamed of [0, 1, 2]) {
                        for (const exposed of [true, false, null]) {
                            for (const rule of [...rules, null]) {
                                for (const sockets of [[], [sock({ exposed, rule })]]) {
                                    for (const f of buildShellFindings(reading({ source, names: name, truncated, incomplete, unnamed, sockets }), tr)) {
                                        keys.add(f.textKey);
                                        if (!/^shell_\d+$/.test(f.id)) keys.add(`security.ports.heading.${f.id}`);
                                        if (f.link) keys.add(f.link.labelKey);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        for (const k of ["title", "read", "reading", "read_failed", "source", "address_all", "connections.title",
            "connections.line", "connections.count_one", "connections.count_other", "connections.hosts_one",
            "connections.hosts_other",
            "connections.none", "owner.system", "owner.system_unnamed", "owner.unknown", "owner.unknown_none",
            "owner.removed", "owner.tethering"]) keys.add(`security.ports.shell.${k}`);
        for (const k of keys) {
            expect(fr[k], `fr ${k}`).toBeTruthy();
            expect(en[k], `en ${k}`).toBeTruthy();
        }
        for (const k of keys) {
            const params = (fr[k].match(/\{\w+\}/g) ?? []).sort();
            expect((en[k].match(/\{\w+\}/g) ?? []).sort(), k).toEqual(params);
        }
    });

    it("lists the new files in the catalog", () => {
        const walk = (ns: FeatureNode[], id: string): FeatureNode | undefined =>
            ns.map((n) => (n.id === id ? n : walk(n.children ?? [], id))).find(Boolean);
        const ports = walk(FEATURE_TREE, "security.ports")!;
        expect(ports.files).toContain("src/components/options/security/shell_ports_check.ts");
        expect(ports.files).toContain("android/app/src/main/java/ca/erplibre/home/PortsMath.java");
        expect(ports.files).toContain("android/app/src/main/java/ca/erplibre/home/NetworkLinks.java");
        expect(ports.tests).toContain("src/__tests__/shizukuPorts.test.ts");
        expect(ports.tests).toContain("android/app/src/test/java/ca/erplibre/home/PortsMathTest.java");
        const shizukuNode = walk(FEATURE_TREE, "security.shizuku")!;
        for (const f of ["ShellRunner.java", "ShellRun.java", "ShellProtocol.java"]) {
            expect(shizukuNode.files).toContain(`android/app/src/main/java/ca/erplibre/home/${f}`);
        }
        expect(shizukuNode.files).toContain("android/app/src/shizuku/java/ca/erplibre/home/ShellService.java");
        for (const f of ["ShellRunTest.java", "ShellProtocolTest.java", "ShizukuPluginSourceTest.java", "FakeShell.java"]) {
            expect(shizukuNode.tests).toContain(`android/app/src/test/java/ca/erplibre/home/${f}`);
        }
        expect(ports.howItWorks?.en).toContain("Shizuku");
        expect(ports.howItWorks?.fr).toContain("Shizuku");
    });
});
