// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the page on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
/** The Capacitor App listeners the page registered, by event name. */
const appListeners = vi.hoisted(() => new Map<string, () => void>());
vi.mock("@capacitor/app", () => ({
    App: {
        addListener: vi.fn(async (name: string, fn: () => void) => {
            appListeners.set(name, fn);
            return { remove: vi.fn(async () => { appListeners.delete(name); }) };
        }),
    },
}));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<div class="heading-stub"/>`;
    }
    return { HeadingComponent };
});

import { mount } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";
import { __setPluginMock, __clearPluginMocks } from "../__mocks__/@capacitor/core";
import { OptionsResourcesTopComponent } from "../components/options/resources/options_resources_top_component";
import { fmtBytes } from "../components/options/resources/resources_view";
import type {
    AppNetworkUsage,
    OwnProcessesResult,
    TopNetworkResult,
    TopPeriod,
    TopScreenTimeResult,
} from "../plugins/deviceStatsPlugin";
import type { ShellTop, ShizukuState, ShizukuStatus } from "../plugins/shizukuPlugin";
import { TOP_SHIZUKU_ID, TOP_SHIZUKU_URL, fmtCpuShare } from "../components/options/resources/resources_top_view";
import { t } from "../i18n";
import { Events } from "../constants/events";

/** Owl renders on the next animation frame. */
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };

function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
}

function netApp(over: Partial<AppNetworkUsage> = {}): AppNetworkUsage {
    return {
        uid: 10200, kind: "app", packageName: "org.example.maps", label: "Cartes", icon: null,
        wifiBytes: 5_000_000, mobileBytes: 1_000_000, ...over,
    };
}

function network(period: TopPeriod, apps: AppNetworkUsage[] = [netApp()], over: Partial<TopNetworkResult> = {}): TopNetworkResult {
    return { period, sinceMs: 0, untilMs: 3_600_000, mobile: "all", apps, visibility: "full", ...over };
}

function screen(period: TopPeriod, over: Partial<TopScreenTimeResult> = {}): TopScreenTimeResult {
    return {
        period, sinceMs: 0, untilMs: 3_600_000,
        apps: [{ packageName: "org.example.maps", label: "Cartes", icon: null, foregroundMs: 720_000 }],
        visibility: "full",
        ...over,
    };
}

function own(over: Partial<OwnProcessesResult> = {}): OwnProcessesResult {
    return {
        cores: 8,
        renderer: "unknown",
        processes: [{
            pid: 4242, name: "ca.erplibre.home", self: true, pssKb: 81_920,
            cpuMs: 1_200, cpuPctSinceStart: 0.4, threads: 31,
        }],
        ...over,
    };
}

let native: Record<string, ReturnType<typeof vi.fn>>;

function shizukuState(status: ShizukuStatus): ShizukuState {
    return { inBuild: status !== "removed", status, uid: status === "granted" ? 2000 : null, version: null };
}

function shellTop(over: Partial<ShellTop> = {}): ShellTop {
    return {
        cpuSource: "top", cpuCapacity: 800,
        cpu: [
            { name: "com.exemple.notes", label: "Notes", value: 30, processes: 2 },
            { name: "system_server", label: null, value: 12.5, processes: 1 },
        ],
        ramKind: "PSS",
        ram: [{ name: "system", label: null, value: 250_880, processes: 1 }],
        totalRamKb: 3_145_728, usedRamKb: 2_097_152, ramSumKb: 610_304,
        error: null, names: "read", readAt: 1_000,
        ...over,
    };
}

let shizuku: {
    getShizuku: ReturnType<typeof vi.fn>;
    readTop: ReturnType<typeof vi.fn>;
    addListener: ReturnType<typeof vi.fn>;
};
/** The shizukuState listener the page registered, and its removal. */
let shizukuListener: ((s: ShizukuState) => void) | null;
let shizukuRemoved: ReturnType<typeof vi.fn>;

function makeShizuku(status: ShizukuStatus = "not_installed") {
    shizukuListener = null;
    shizukuRemoved = vi.fn(async () => undefined);
    shizuku = {
        getShizuku: vi.fn(async () => shizukuState(status)),
        readTop: vi.fn(async () => shellTop()),
        addListener: vi.fn(async (_event: string, fn: (s: ShizukuState) => void) => {
            shizukuListener = fn;
            return { remove: shizukuRemoved };
        }),
    };
    __setPluginMock("ShizukuPlugin", shizuku);
}

function makeNative() {
    native = {
        getUsageAccess: vi.fn(async () => ({ granted: true })),
        openUsageAccessSettings: vi.fn(async () => undefined),
        getTopNetwork: vi.fn(async (o: { period: TopPeriod }) => network(o.period)),
        getTopScreenTime: vi.fn(async (o: { period: TopPeriod }) => screen(o.period)),
        getOwnProcesses: vi.fn(async () => own()),
        requestPermissions: vi.fn(async () => ({ bluetooth: "granted", phone: "granted" })),
    };
    __setPluginMock("DeviceStatsPlugin", native);
}

let host: HTMLElement;
let app: { destroy(): void } | null = null;

async function mountPage(env: Record<string, unknown> = {}): Promise<void> {
    const c: any = await mount(OptionsResourcesTopComponent as any, host, { props: {}, env } as any);
    app = { destroy: () => c.__owl__.app.destroy() };
    await settle();
}

/** The section titled by `key`. */
function section(key: string): HTMLElement {
    const s = [...host.querySelectorAll<HTMLElement>(".devtop__section")]
        .find((e) => e.querySelector(".devtop__section-title")!.textContent!.trim() === t(key));
    if (!s) throw new Error(`no section ${key}`);
    return s;
}

const NET = "resources.top.section.network";
const SCREEN = "resources.top.section.screen";
const OWN = "resources.top.section.own";
const SHELL = "resources.top.section.shell";

const squash = (e: Element | null) => e!.textContent!.replace(/\s+/g, " ").trim();
/** Each row of a Shizuku list as « name value count ». */
const shellRows = (list: "cpu" | "ram") =>
    [...section(SHELL).querySelectorAll(`[data-shell-${list}] .devtop__row`)].map((row) =>
        [".devtop__name", ".devtop__value", ".devtop__note"].map((c) => squash(row.querySelector(c))).join(" "));

function buttonByText(root: HTMLElement, text: string): HTMLButtonElement {
    const b = [...root.querySelectorAll<HTMLButtonElement>("button")].find((e) => e.textContent!.trim() === text);
    if (!b) throw new Error(`no button ${text}`);
    return b;
}

/** The value cell of the `.devres__row` labelled `label` inside `root`. */
function rowValue(root: HTMLElement, label: string): HTMLElement {
    const r = [...root.querySelectorAll<HTMLElement>(".devres__row")]
        .find((e) => e.querySelector(".devres__row-label")!.textContent!.trim() === label);
    if (!r) throw new Error(`no row ${label}`);
    return r.querySelector(".devres__row-value") as HTMLElement;
}

beforeEach(() => {
    makeNative();
    makeShizuku();
    appListeners.clear();
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    host = document.createElement("div");
    document.body.appendChild(host);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
});

afterEach(() => {
    app?.destroy();
    app = null;
    host.remove();
    __clearPluginMocks();
    vi.restoreAllMocks();
});

describe("Options › Ressources › Classements page", () => {
    it("without usage access, both rankings explain and offer the setting; the ERPLibre detail still shows (Review Focus 1)", async () => {
        native.getUsageAccess.mockResolvedValue({ granted: false });
        await mountPage();
        for (const key of [NET, SCREEN]) {
            expect(section(key).textContent).toContain(t("resources.top.access_explain"));
            expect(buttonByText(section(key), t("resources.top.access_open"))).toBeTruthy();
        }
        expect(native.getTopNetwork).not.toHaveBeenCalled();
        expect(native.getTopScreenTime).not.toHaveBeenCalled();
        const ownText = section(OWN).textContent!;
        expect(ownText).toContain("ca.erplibre.home (4242)");
        expect(ownText).toContain(fmtBytes(81_920 * 1024));

        buttonByText(section(NET), t("resources.top.access_open")).click();
        await settle();
        expect(native.openUsageAccessSettings).toHaveBeenCalledTimes(1);
    });

    it("a setting that cannot open says where to look", async () => {
        native.getUsageAccess.mockResolvedValue({ granted: false });
        native.openUsageAccessSettings.mockRejectedValue({ code: "no_settings" });
        await mountPage();
        buttonByText(section(SCREEN), t("resources.top.access_open")).click();
        await settle();
        expect(host.textContent).toContain(t("resources.top.access_open_failed"));
    });

    it("coming back from the setting with access granted loads both rankings (Review Focus 2)", async () => {
        native.getUsageAccess.mockResolvedValue({ granted: false });
        await mountPage();
        expect(section(NET).textContent).toContain(t("resources.top.access_explain"));

        native.getUsageAccess.mockResolvedValue({ granted: true });
        appListeners.get("resume")!();
        await settle();
        expect(native.getTopNetwork).toHaveBeenCalledWith({ period: "24h", limit: 20 });
        expect(native.getTopScreenTime).toHaveBeenCalledWith({ period: "24h", limit: 20 });
        const net = section(NET).textContent!;
        expect(net).toContain("Cartes");
        expect(net).toContain(fmtBytes(5_000_000));
        expect(net).toContain(fmtBytes(1_000_000));
        expect(section(SCREEN).textContent).toContain("Cartes");
        expect(host.textContent).not.toContain(t("resources.top.access_explain"));
    });

    it("resume with document.hidden still true re-reads while access is missing", async () => {
        native.getUsageAccess.mockResolvedValue({ granted: false });
        await mountPage();
        expect(section(NET).textContent).toContain(t("resources.top.access_explain"));

        Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
        native.getUsageAccess.mockResolvedValue({ granted: true });
        appListeners.get("resume")!();
        await settle();
        expect(native.getTopNetwork).toHaveBeenCalledTimes(1);
        expect(native.getTopScreenTime).toHaveBeenCalledTimes(1);
        expect(host.textContent).not.toContain(t("resources.top.access_explain"));
    });

    it("resume does nothing once access is granted (no polling)", async () => {
        const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
        await mountPage();
        expect(native.getTopNetwork).toHaveBeenCalledTimes(1);
        appListeners.get("resume")!();
        await settle();
        expect(native.getTopNetwork).toHaveBeenCalledTimes(1);
        const long = setIntervalSpy.mock.calls.filter((c) => (c[1] ?? 0) >= 1_000);
        expect(long).toEqual([]);
    });

    it("a late answer of the previous period is dropped (Review Focus 5)", async () => {
        const first = deferred<TopNetworkResult>();
        native.getTopNetwork.mockImplementationOnce(() => first.promise);
        native.getTopNetwork.mockImplementationOnce(async (o: { period: TopPeriod }) =>
            network(o.period, [netApp({ label: "Nouvelle" })]));
        await mountPage();

        buttonByText(host, t("resources.top.period_1h")).click();
        await settle();
        expect(native.getTopNetwork).toHaveBeenLastCalledWith({ period: "1h", limit: 20 });

        first.resolve(network("24h", [netApp({ label: "Ancienne" })]));
        await settle();
        const net = section(NET).textContent!;
        expect(net).toContain("Nouvelle");
        expect(net).not.toContain("Ancienne");
        expect(buttonByText(host, t("resources.top.period_1h")).getAttribute("aria-pressed")).toBe("true");
        expect(buttonByText(host, t("resources.top.period_24h")).getAttribute("aria-pressed")).toBe("false");
    });

    it("loading, empty and error states", async () => {
        native.getTopNetwork.mockImplementationOnce(() => new Promise(() => undefined));
        native.getTopScreenTime.mockRejectedValueOnce(new Error("read_failed"));
        await mountPage();
        expect(section(NET).textContent).toContain(t("resources.top.loading"));
        expect(section(SCREEN).textContent).toContain(t("resources.top.error", { message: "read_failed" }));

        native.getTopNetwork.mockResolvedValueOnce(network("24h", []));
        host.querySelector<HTMLButtonElement>(".devtop__refresh")!.click();
        await settle();
        expect(section(NET).textContent).toContain(t("resources.top.empty"));
        expect(section(SCREEN).textContent).toContain("Cartes");

        native.getTopScreenTime.mockRejectedValueOnce({ code: "no_usage_access", message: "no_usage_access" });
        host.querySelector<HTMLButtonElement>(".devtop__refresh")!.click();
        await settle();
        expect(section(SCREEN).textContent).toContain(t("resources.top.access_explain"));
        expect(section(NET).textContent).toContain(t("resources.top.access_explain"));
    });

    it("mobile data on Android 7–9 asks READ_PHONE_STATE, not a 0 (Review Focus 4)", async () => {
        native.getTopNetwork.mockResolvedValueOnce(
            network("24h", [netApp({ mobileBytes: null })], { mobile: "needs_permission" }),
        );
        await mountPage();
        const line = rowValue(section(NET), t("resources.top.mobile_data"));
        expect(line.textContent).toContain(t("resources.permission_required"));
        expect(line.querySelector(".devres__grant")).toBeTruthy();
        const mobileCell = section(NET).querySelector(".devtop__figure--mobile")!;
        expect(mobileCell.textContent).toContain("—");
        expect(mobileCell.textContent).not.toContain(fmtBytes(0));

        line.querySelector<HTMLButtonElement>(".devres__grant")!.click();
        await settle();
        expect(native.requestPermissions).toHaveBeenCalledWith({ permissions: ["phone"] });
        expect(native.getTopNetwork).toHaveBeenCalledTimes(2);
        expect(section(NET).textContent).toContain(fmtBytes(1_000_000));
    });

    it("unnamed rows read by kind, icons render as images (Review Focus 4)", async () => {
        native.getTopNetwork.mockResolvedValueOnce(network("24h", [
            netApp({ uid: -5, kind: "tethering", label: null, packageName: null, icon: null }),
            netApp({ uid: 10200, kind: "app", label: "Cartes", icon: "data:image/png;base64,AAAA" }),
        ]));
        await mountPage();
        const net = section(NET);
        const names = [...net.querySelectorAll(".devtop__name")].map((e) => e.textContent!.trim());
        expect(names).toEqual([t("resources.top.label.tethering"), "Cartes"]);
        const imgs = net.querySelectorAll<HTMLImageElement>("img.devtop__icon");
        expect(imgs.length).toBe(1);
        expect(imgs[0].getAttribute("src")).toBe("data:image/png;base64,AAAA");
        expect(net.querySelectorAll(".devtop__icon--none").length).toBe(1);
    });

    it("without Shizuku, the section shows the card with TODO [18], and no read", async () => {
        await mountPage();
        const shell = section(SHELL);
        const card = shell.querySelector("[data-shizuku-card]");
        expect(card).not.toBeNull();
        expect(squash(card)).toContain(t("security.shizuku.status.not_installed"));
        expect(squash(card)).toContain(t("security.shizuku.card.todo", { todo: "18" }));
        expect(shizuku.readTop).not.toHaveBeenCalled();
        // The section comes before ERPLibre's processes
        const titles = [...host.querySelectorAll(".devtop__section-title")].map(squash);
        expect(titles.indexOf(t(SHELL))).toBe(titles.indexOf(t(OWN)) - 1);
        host.querySelector<HTMLButtonElement>(".devtop__refresh")!.click();
        await settle();
        expect(shizuku.readTop).not.toHaveBeenCalled();
    });

    it("granted reads memory and CPU at each refresh, apart from the rankings", async () => {
        makeShizuku("granted");
        await mountPage();
        expect(shizuku.readTop).toHaveBeenCalledTimes(1);
        const shell = section(SHELL);
        expect(shell.querySelector("[data-shizuku-card]")).toBeNull();
        expect(squash(shell.querySelector("[data-shell-cpu-source]"))).toBe(t("resources.top.shell.source.top"));
        expect(shellRows("cpu")).toEqual([
            `Notes ${fmtCpuShare(30)} ${t("resources.top.shell.processes", { count: 2 })}`,
            `system_server ${fmtCpuShare(12.5)} ${t("resources.top.shell.processes", { count: 1 })}`,
        ]);
        expect(squash(shell.querySelector("[data-shell-ram-kind]"))).toBe(t("resources.top.shell.ram_kind.PSS"));
        expect(squash(shell.querySelector("[data-shell-ram-total]"))).toBe(t("resources.top.shell.ram_total", {
            used: fmtBytes(2_097_152 * 1024), total: fmtBytes(3_145_728 * 1024),
        }));
        expect(shellRows("ram")).toEqual([`system ${fmtBytes(250_880 * 1024)} ${t("resources.top.shell.processes", { count: 1 })}`]);

        host.querySelector<HTMLButtonElement>(".devtop__refresh")!.click();
        await settle();
        expect(shizuku.readTop).toHaveBeenCalledTimes(2);
        app?.destroy();

        // A reading that never answers leaves the other lists shown
        makeShizuku("granted");
        shizuku.readTop.mockImplementation(() => new Promise(() => undefined));
        await mountPage();
        expect(section(NET).textContent).toContain("Cartes");
        expect(section(SCREEN).textContent).toContain("Cartes");
        expect(section(OWN).textContent).toContain("ca.erplibre.home (4242)");
        expect(section(SHELL).textContent).toContain(t("resources.top.loading"));
    });

    it("memory and CPU readings are not logged", async () => {
        makeShizuku("granted");
        const scanJournal = {
            record: vi.fn(async () => true), recordAudit: vi.fn(async () => true),
            recordShellPorts: vi.fn(async () => true), recordShellAudit: vi.fn(async () => true),
        };
        await mountPage({ scanJournal });
        expect(shizuku.readTop).toHaveBeenCalledTimes(1);
        host.querySelector<HTMLButtonElement>(".devtop__refresh")!.click();
        await settle();
        expect(shizuku.readTop).toHaveBeenCalledTimes(2);
        for (const fn of Object.values(scanJournal)) expect(fn).not.toHaveBeenCalled();
    });

    it("a late answer of an older read is dropped", async () => {
        makeShizuku("granted");
        const first = deferred<ShellTop>();
        shizuku.readTop.mockImplementationOnce(() => first.promise);
        shizuku.readTop.mockImplementationOnce(async () => shellTop({ cpu: [{ name: "nouveau", label: null, value: 5, processes: 1 }] }));
        await mountPage();
        host.querySelector<HTMLButtonElement>(".devtop__refresh")!.click();
        await settle();
        expect(shizuku.readTop).toHaveBeenCalledTimes(2);
        first.resolve(shellTop({ cpu: [{ name: "ancien", label: null, value: 5, processes: 1 }] }));
        await settle();
        const cpu = shellRows("cpu").join(" ");
        expect(cpu).toContain("nouveau");
        expect(cpu).not.toContain("ancien");
    });

    it("the hidden apps row and the capacity line", async () => {
        makeShizuku("granted");
        shizuku.readTop.mockResolvedValue(shellTop({
            names: "option_off",
            cpu: [{ name: "", label: null, value: 30, processes: 3 }, { name: "system_server", label: null, value: 12.5, processes: 1 }],
        }));
        await mountPage();
        const shell = section(SHELL);
        expect(shellRows("cpu")[0]).toBe(
            `${t("resources.top.shell.hidden")} ${fmtCpuShare(30)} ${t("resources.top.shell.processes", { count: 3 })}`);
        expect(squash(shell.querySelector("[data-shell-capacity]"))).toBe(t("resources.top.shell.capacity", { cores: 8 }));
        // With the option off, the page's partial line opens the option
        expect(host.querySelector(".devtop__partial")?.textContent).toContain(t("resources.top.option_off"));
    });

    it("a reading without source says it is unread", async () => {
        makeShizuku("granted");
        shizuku.readTop.mockResolvedValue(shellTop({
            cpuSource: null, cpuCapacity: null, cpu: [], ramKind: null, ram: [], totalRamKb: null, usedRamKb: null,
            ramSumKb: 0, error: "Can't find service: meminfo",
        }));
        await mountPage();
        const shell = section(SHELL);
        expect([...shell.querySelectorAll("[data-shell-unread]")].map(squash))
            .toEqual([t("resources.top.shell.unread"), t("resources.top.shell.unread")]);
        expect(shell.querySelector("[data-shell-capacity]")).toBeNull();
        expect(shell.querySelector("[data-shell-ram-total]")).toBeNull();

        // A source that lists nothing says so, not « unread »
        app?.destroy();
        makeShizuku("granted");
        shizuku.readTop.mockResolvedValue(shellTop({ cpuSource: "cpuinfo", cpuCapacity: null, cpu: [], ram: [] }));
        await mountPage();
        expect(squash(section(SHELL).querySelector("[data-shell-cpu-source]"))).toBe(t("resources.top.shell.source.cpuinfo"));
        expect(squash(section(SHELL).querySelector("[data-shell-cpu-none]"))).toBe(t("resources.top.shell.cpu_none"));
        expect(squash(section(SHELL).querySelector("[data-shell-ram-none]"))).toBe(t("resources.top.shell.ram_none"));
        expect(section(SHELL).querySelector("[data-shell-unread]")).toBeNull();
    });

    it("a rejected Shizuku reading says so", async () => {
        makeShizuku("granted");
        shizuku.readTop.mockRejectedValue(Object.assign(new Error("read_failed"), { code: "read_failed" }));
        await mountPage();
        expect(section(SHELL).textContent).toContain(t("resources.top.error", { message: "read_failed" }));
        expect(section(NET).textContent).toContain("Cartes");
    });

    it("follows the Shizuku state while mounted, and reads once it is granted", async () => {
        makeShizuku("not_running");
        await mountPage();
        expect(shizuku.readTop).not.toHaveBeenCalled();
        shizukuListener!(shizukuState("granted"));
        await settle();
        expect(shizuku.readTop).toHaveBeenCalledTimes(1);
        expect(section(SHELL).querySelector("[data-shizuku-card]")).toBeNull();
        expect(shellRows("cpu").length).toBe(2);
        // Granted again: no second reading
        shizukuListener!(shizukuState("granted"));
        await settle();
        expect(shizuku.readTop).toHaveBeenCalledTimes(1);
        shizukuListener!(shizukuState("not_running"));
        await settle();
        expect(section(SHELL).querySelector("[data-shizuku-card]")).not.toBeNull();
        app!.destroy();
        app = null;
        await settle();
        expect(shizukuRemoved).toHaveBeenCalledTimes(1);
    });

    it("states that third-party processes are hidden and how the renderer is counted", async () => {
        native.getOwnProcesses.mockResolvedValueOnce(own({
            renderer: "separate",
            processes: [{
                pid: 4242, name: "ca.erplibre.home", self: true, pssKb: null,
                cpuMs: 1_200, cpuPctSinceStart: 0.4, threads: 31,
            }],
        }));
        await mountPage();
        const text = section(OWN).textContent!;
        expect(text).toContain(t("resources.top.third_party_hidden"));
        expect(text).toContain(t("resources.top.renderer.separate"));
        expect(rowValue(section(OWN), t("resources.top.own.memory")).textContent!.trim())
            .toBe(t("resources.unavailable"));
    });

    it("the Refresh button reads everything again", async () => {
        await mountPage();
        host.querySelector<HTMLButtonElement>(".devtop__refresh")!.click();
        await settle();
        expect(native.getOwnProcesses).toHaveBeenCalledTimes(2);
        expect(native.getUsageAccess).toHaveBeenCalledTimes(2);
    });

    it("leaving the page removes the resume listener", async () => {
        await mountPage();
        expect(appListeners.has("resume")).toBe(true);
        app!.destroy();
        app = null;
        await settle();
        expect(appListeners.size).toBe(0);
    });

    it("says the list is partial when the option is off", async () => {
        await mountPage();
        expect(host.querySelector(".devtop__partial")).toBeNull();
        expect(host.textContent).not.toContain(t("resources.top.option_off"));
        app?.destroy();

        native.getTopScreenTime.mockImplementation(async (o: { period: TopPeriod }) => screen(o.period, { visibility: "option_off" }));
        const bus = new EventTarget();
        const urls: string[] = [];
        bus.addEventListener(Events.ROUTER_NAVIGATION, (e) => { urls.push((e as CustomEvent<{ url: string }>).detail.url); });
        await mountPage({ eventBus: bus });
        const line = host.querySelector<HTMLElement>(".devtop__partial");
        expect(line?.textContent).toContain(t("resources.top.option_off"));
        line!.querySelector("button")!.click();
        expect(urls).toEqual(["/options#permissions"]);
    });

    it("web shows the native-only notice and calls nothing", async () => {
        vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
        await mountPage();
        expect(host.textContent).toContain(t("resources.native_only"));
        for (const fn of Object.values(native)) expect(fn).not.toHaveBeenCalled();
        for (const fn of Object.values(shizuku)) expect(fn).not.toHaveBeenCalled();
        expect(appListeners.size).toBe(0);
    });
});

describe("Options › Ressources › Classements, Shizuku anchor", () => {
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
        await mountPage();
        expect(section(SHELL).id).toBe(TOP_SHIZUKU_ID);
        expect(scrolled).toEqual([]);
    });

    it("opened at its anchor, brings the Shizuku section up, outlines it and gives it the focus", async () => {
        history.replaceState(null, "", TOP_SHIZUKU_URL);
        await mountPage();
        const shell = section(SHELL);
        expect(scrolled[0]).toBe(shell);
        expect(shell.classList.contains("devres__anchor--flash")).toBe(true);
        expect(document.activeElement).toBe(shell);
        expect(location.hash).toBe("");
    });
});
