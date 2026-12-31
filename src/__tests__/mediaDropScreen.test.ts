// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The suite's Owl stub renders nothing: this file mounts the drop screen on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<div class="heading-stub"/>`;
    }
    return { HeadingComponent };
});

type Listener = (s: DropState) => void;
const drop = vi.hoisted(() => ({
    listeners: [] as ((s: never) => void)[],
    available: vi.fn(async () => ({ available: true })),
    start: vi.fn(),
    stop: vi.fn(async () => {}),
    addListener: vi.fn(),
}));
const awake = vi.hoisted(() => ({
    isEnabled: vi.fn(async () => ({ enabled: false })),
    setEnabled: vi.fn(async (o: { enabled: boolean }) => ({ enabled: o.enabled })),
    setBrightness: vi.fn(async () => {}),
}));
const qr = vi.hoisted(() => ({
    renderQr: vi.fn(async (text: string) => ({ ok: true, dataUrl: `data:image/png;base64,${btoa(text)}`, version: 3 })),
}));
vi.mock("../plugins/mediaDropPlugin", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../plugins/mediaDropPlugin")>()),
    MediaDrop: drop,
}));
vi.mock("../plugins/keepAwakePlugin", () => ({ KeepAwakePlugin: awake }));
vi.mock("../services/card/qrImage", () => qr);

import { EventBus, mount } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";
import { t } from "../i18n";
import { Events } from "../constants/events";
import { MediaDropComponent } from "../components/media/drop/media_drop_component";
import type { DropOpened, DropState } from "../plugins/mediaDropPlugin";
import { refusedText, stopText } from "../services/media/mediaDrop";
import { formatBytes } from "../utils/formatBytes";
import type { MediaAlbum, MediaRoot } from "../services/media/mediaLibraryStore";

const NOW = "2026-01-01T00:00:00.000Z";
const FP = Array.from({ length: 32 }, (_, i) => (0xa0 + i).toString(16).toUpperCase()).join(":");

const R: MediaRoot = {
    id: "saf-0123456789abcdef",
    kind: "saf",
    uri: "content://com.example.docs/tree/R",
    name: "R",
    writable: true,
    addedAt: NOW,
    scannedAt: NOW,
    scanError: null,
};
const AA: MediaAlbum = {
    id: "aa0000000000000000000000",
    rootId: R.id,
    relPath: "Album A",
    name: "Album A",
    trackCount: 1,
    audioCount: 1,
    videoCount: 0,
    durationMs: 0,
    artist: null,
    coverUri: null,
    signature: "s",
    searchText: "album a",
    updatedAt: NOW,
};

function opened(over: Partial<DropOpened> = {}): DropOpened {
    return {
        url: "https://192.0.2.10:8743/",
        code: "123456",
        fingerprint: FP,
        ssid: null,
        album: "Album A",
        relPath: "Album A",
        closesAt: Date.now() + 600_000,
        maxFileBytes: 4_294_967_295,
        maxBatchBytes: 17_179_869_184,
        freeBytes: null,
        vpn: false,
        kind: "media",
        ...over,
    };
}

let host: HTMLElement;
let app: { destroy(): void } | null;
let navigations: string[];

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 4; i++) await flush();
};
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

function fakeImport(albumId: string | null = null) {
    return {
        targets: vi.fn(async () => [{ root: R, albums: [AA] }]),
        freeSpace: vi.fn(async (_r: MediaRoot): Promise<number | null> => null),
        albumAfterRescan: vi.fn(async (_rootId: string, _relPath: string): Promise<string | null> => albumId),
    };
}

async function mountScreen(mediaImport = fakeImport(), routeId: string | null = AA.id) {
    const eventBus = new EventBus();
    eventBus.addEventListener(Events.ROUTER_NAVIGATION, (e: Event) => {
        if (e instanceof CustomEvent) navigations.push(String(e.detail.url));
    });
    const env = {
        mediaImport,
        eventBus,
        router: { getRouteParams: () => new Map(routeId === null ? [] : [["id", routeId]]) },
    };
    const c = await mount(MediaDropComponent, host, { env, props: {} });
    app = { destroy: () => c.__owl__.app.destroy() };
    await settle();
    return mediaImport;
}

async function openPage(): Promise<void> {
    $<HTMLButtonElement>("#media-drop-open")!.click();
    await settle();
}

async function emit(s: Omit<DropState, "closesAt" | "received"> & Partial<DropState>): Promise<void> {
    const event: DropState = { closesAt: Date.now() + 600_000, received: 0, ...s };
    for (const fn of drop.listeners) (fn as Listener)(event);
    await settle();
}

beforeEach(() => {
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => (k === "app_lang" ? "fr" : null),
        setItem: () => {},
        removeItem: () => {},
    });
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    host = document.createElement("div");
    document.body.appendChild(host);
    app = null;
    navigations = [];
    drop.listeners = [];
    drop.available.mockReset().mockResolvedValue({ available: true });
    drop.start.mockReset().mockResolvedValue(opened());
    drop.stop.mockReset().mockResolvedValue(undefined);
    drop.addListener.mockReset().mockImplementation(async (_e: string, fn: (s: never) => void) => {
        drop.listeners.push(fn);
        return { remove: async () => {} };
    });
    awake.isEnabled.mockClear();
    awake.setEnabled.mockClear();
    qr.renderQr.mockClear();
});

afterEach(() => {
    window.history.pushState({}, "", "/");
    app?.destroy();
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("media drop screen", () => {
    it("has its routes, the album's one included", () => {
        const dir = dirname(fileURLToPath(import.meta.url));
        const routes = readFileSync(resolve(dir, "../js/routes.ts"), "utf-8");
        expect(routes).toContain('{ pathname: "/media/drop/album/:id", component: MediaDropComponent }');
        expect(routes).toContain('{ pathname: "/media/drop", component: MediaDropComponent }');
        expect(routes).toContain('{ pathname: "/media/drop/photos", component: MediaDropComponent }');
    });

    it("a removed build says so and offers nothing", async () => {
        drop.available.mockResolvedValue({ available: false });
        await mountScreen();
        expect($("#media-drop-removed")!.textContent).toBe(t("media.drop.removed"));
        expect($("#media-drop-open")).toBeNull();
        expect($("#media-target")).toBeNull();
        expect(drop.start).not.toHaveBeenCalled();
    });

    it("before opening, the screen explains the internal web server, then the fingerprint check", async () => {
        await mountScreen();
        expect($("#media-drop-explain")!.textContent).toBe(t("media.drop.explain"));
        expect($("#media-drop-intro")!.textContent).toBe(t("media.drop.intro"));
        await openPage();
        expect($("#media-drop-explain")).toBeNull();
    });

    it("no Wi-Fi is said", async () => {
        drop.start.mockRejectedValue({ code: "not_wifi" });
        await mountScreen();
        await openPage();
        expect($("#media-drop-not-wifi")!.textContent).toBe(t("media.drop.not_wifi"));
        expect($("#media-drop-code")).toBeNull();
        expect($<HTMLButtonElement>("#media-drop-open")!.disabled).toBe(false);
        expect(awake.setEnabled).not.toHaveBeenCalled();
    });

    it("a VPN opens the page with a warning", async () => {
        drop.start.mockResolvedValue(opened({ vpn: true }));
        await mountScreen();
        await openPage();
        expect($("#media-drop-code")!.textContent).toBe("123 456");
        expect($("#media-drop-vpn")!.textContent).toBe(t("media.drop.vpn_warning"));
        expect($("#media-drop-not-wifi")).toBeNull();
    });

    it("an opened page shows address, code, QR and fingerprint", async () => {
        drop.start.mockResolvedValue(opened({ ssid: "Réseau test" }));
        await mountScreen();
        expect($<HTMLSelectElement>("#media-target-album")!.disabled).toBe(true);
        await openPage();
        expect(drop.start).toHaveBeenCalledWith({ target: { rootUri: R.uri, relPath: "Album A" }, lang: "fr" });
        expect($("#media-drop-url")!.textContent).toBe("https://192.0.2.10:8743/");
        expect($("#media-drop-code")!.textContent).toBe("123 456");
        const img = $<HTMLImageElement>("#media-drop-qr")!;
        expect(qr.renderQr.mock.calls).toEqual([["https://192.0.2.10:8743/"]]);
        expect(img.getAttribute("src")).toBe(`data:image/png;base64,${btoa("https://192.0.2.10:8743/")}`);
        expect(atob(img.getAttribute("src")!.split(",")[1])).not.toContain("123456");
        expect(img.getAttribute("alt")).toBe("https://192.0.2.10:8743/");
        const lines = [...host.querySelectorAll("#media-drop-fingerprint .media-drop__fp-line")].map((el) => el.textContent);
        expect(lines).toHaveLength(4);
        expect(lines.join(":")).toBe(FP);
        expect($("#media-drop-ssid")!.textContent).toBe(t("media.drop.network", { ssid: "Réseau test" }));
        expect($("#media-drop-remaining")!.textContent).toMatch(/10:00|9:5\d/);
        expect($("#media-drop-vpn")).toBeNull();
        expect($("#media-drop-open")).toBeNull();
        expect(awake.setEnabled.mock.calls).toEqual([[{ enabled: true }]]);
    });

    it("events move the status and the received count", async () => {
        await mountScreen();
        await openPage();
        await emit({ state: "waiting" });
        expect($("#media-drop-status")!.textContent).toBe(t("media.drop.waiting"));
        await emit({ state: "connected" });
        expect($("#media-drop-status")!.textContent).toBe(t("media.drop.connected"));
        await emit({ state: "receiving", name: "01 Intro.mp3", bytes: 1_048_576, size: 2_097_152 });
        expect($("#media-drop-status")!.textContent).toBe(t("media.drop.receiving", {
            name: "01 Intro.mp3",
            done: formatBytes(1_048_576, "fr"),
            size: formatBytes(2_097_152, "fr"),
        }));
        await emit({ state: "saved", name: "01 Intro.mp3", savedAs: "01 Intro (2).mp3", size: 2_097_152, received: 1 });
        expect($("#media-drop-received")!.textContent).toBe(t("media.drop.received", { count: 1 }));
        await emit({ state: "refused", name: "x.mp3", reason: "not_media", received: 1 });
        expect($("#media-drop-status")!.textContent).toBe(`x.mp3 — ${refusedText("not_media")}`);
        expect($("#media-drop-received")!.textContent).toBe(t("media.drop.received", { count: 1 }));
    });

    it("a stop reason is shown and a rescan runs when files were received", async () => {
        const mediaImport = await mountScreen(fakeImport(AA.id));
        await openPage();
        await emit({ state: "saved", name: "01 Intro.mp3", savedAs: "01 Intro.mp3", size: 10, received: 1 });
        await emit({ state: "stopped", reason: "idle", received: 1 });
        expect($("#media-drop-stopped")!.textContent).toBe(stopText("idle"));
        expect($("#media-drop-code")).toBeNull();
        expect(mediaImport.albumAfterRescan.mock.calls).toEqual([[R.id, "Album A"]]);
        expect(awake.setEnabled.mock.calls).toEqual([[{ enabled: true }], [{ enabled: false }]]);
        $<HTMLButtonElement>("#media-drop-open-album")!.click();
        expect(navigations).toEqual([`/media/album/${AA.id}`]);
        expect($("#media-drop-open")).not.toBeNull();
    });

    it("a stop without a file received runs no rescan", async () => {
        const mediaImport = await mountScreen();
        await openPage();
        await emit({ state: "stopped", reason: "too_many_codes" });
        expect($("#media-drop-stopped")!.textContent).toBe(stopText("too_many_codes"));
        expect(mediaImport.albumAfterRescan).not.toHaveBeenCalled();
        expect($("#media-drop-open-album")).toBeNull();
    });

    it("Stop calls stop", async () => {
        await mountScreen();
        await openPage();
        $<HTMLButtonElement>("#media-drop-stop")!.click();
        await settle();
        expect(drop.stop).toHaveBeenCalledTimes(1);
    });
});

describe("media drop screen: where to receive", () => {
    const noRoots = () => ({ ...fakeImport(), targets: vi.fn(async () => []) });
    const photosOpened = () => opened({ album: "Pictures/ERPLibre", relPath: "Pictures/ERPLibre", kind: "photos" });

    it("without a writable root, the photo album is chosen and opens", async () => {
        drop.start.mockResolvedValue(photosOpened());
        await mountScreen(noRoots(), null);
        expect($<HTMLInputElement>("#media-drop-dest-photos")!.checked).toBe(true);
        expect($("#media-drop-no-target")).toBeNull();
        expect($("#media-target")).toBeNull();
        await openPage();
        expect(drop.start.mock.calls[0][0]).toEqual({ target: { photos: true }, lang: "fr" });
        expect($("#media-drop-receives")!.textContent).toBe(t("media.drop.receives", { album: "Pictures/ERPLibre" }));
        expect($("#media-drop-accepts")!.textContent).toBe(t("media.drop.accepts.photos"));
    });

    it("a music or video album without a writable root says so and offers the roots page", async () => {
        await mountScreen(noRoots(), null);
        $<HTMLInputElement>("#media-drop-dest-album")!.click();
        await settle();
        expect($("#media-drop-no-target")!.textContent).toBe(t("media.import.no_target"));
        expect($("#media-drop-open")).toBeNull();
        $<HTMLButtonElement>("#media-drop-open-roots")!.click();
        expect(navigations).toEqual(["/options/media"]);
    });

    it("with a writable root, a music or video album comes first and the photo album can be chosen", async () => {
        drop.start.mockResolvedValue(photosOpened());
        await mountScreen(fakeImport(), null);
        expect($("#media-drop-dest")).not.toBeNull();
        expect($<HTMLInputElement>("#media-drop-dest-album")!.checked).toBe(true);
        expect($("#media-target")).not.toBeNull();
        expect($("#media-drop-dest-photos-hint")!.textContent).toBe(t("media.drop.dest.photos_hint"));
        $<HTMLInputElement>("#media-drop-dest-photos")!.click();
        await settle();
        expect($("#media-target")).toBeNull();
        expect($<HTMLButtonElement>("#media-drop-open")!.disabled).toBe(false);
        await openPage();
        expect(drop.start.mock.calls[0][0].target).toEqual({ photos: true });
    });

    it("an album's route locks the album: no choice of destination", async () => {
        await mountScreen();
        expect($("#media-drop-dest")).toBeNull();
        await openPage();
        expect(drop.start.mock.calls[0][0].target).toEqual({ rootUri: R.uri, relPath: "Album A" });
        expect($("#media-drop-accepts")!.textContent).toBe(t("media.drop.accepts.media"));
    });

    it("the gallery's route locks the photo album, and received photos open the gallery", async () => {
        window.history.pushState({}, "", "/media/drop/photos");
        drop.start.mockResolvedValue(photosOpened());
        const mediaImport = await mountScreen(fakeImport(), null);
        expect($("#media-drop-dest")).toBeNull();
        expect($("#media-target")).toBeNull();
        expect($("#media-drop-photos-note")!.textContent).toBe(t("media.drop.dest.photos_hint"));
        await openPage();
        expect(drop.start.mock.calls[0][0].target).toEqual({ photos: true });
        await emit({ state: "saved", name: "IMG_1.jpg", savedAs: "IMG_1.jpg", size: 10, received: 1 });
        await emit({ state: "stopped", reason: "closed_by_page", received: 1 });
        expect(mediaImport.albumAfterRescan).not.toHaveBeenCalled();
        expect($("#media-drop-open-album")).toBeNull();
        $<HTMLButtonElement>("#media-drop-open-gallery")!.click();
        expect(navigations).toEqual(["/applications/gallery"]);
    });

    it("a refused photo and a refused storage grant are said", async () => {
        window.history.pushState({}, "", "/media/drop/photos");
        drop.start.mockRejectedValueOnce({ code: "storage_denied" });
        await mountScreen(noRoots(), null);
        await openPage();
        expect($("#media-drop-error")!.textContent).toBe(t("media.drop.storage_denied"));
        drop.start.mockResolvedValue(photosOpened());
        await openPage();
        await emit({ state: "refused", name: "song.mp3", reason: "not_image" });
        expect($("#media-drop-status")!.textContent).toBe(`song.mp3 — ${refusedText("not_image")}`);
        expect(refusedText("not_image")).toBe(t("media.drop.refused.not_image"));
    });
});
