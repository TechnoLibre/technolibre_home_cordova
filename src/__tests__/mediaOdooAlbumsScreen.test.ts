// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<div class="heading-stub"/>`;
    }
    return { HeadingComponent };
});

import { EventBus, mount } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";
import { t } from "../i18n";
import { Events } from "../constants/events";
import { MediaOdooAlbumsComponent } from "../components/media/odoo_albums/media_odoo_albums_component";
import type { MediaServer } from "../services/media/odoo/mediaOdooServers";
import type { RemoteAlbum } from "../services/media/odoo/mediaOdooApi";
import type { DownloadTarget, ServerAlbum } from "../services/media/odoo/mediaOdooService";
import type { MediaRoot } from "../services/media/mediaLibraryStore";
import type { Application } from "../models/application";

const GIB = 1_073_741_824;
const MIB = 1_048_576;
const ROOT: MediaRoot = { id: "r1", kind: "saf", uri: "content://tree/root", name: "Music", writable: true, addedAt: "", scannedAt: null, scanError: null };

function app(): Application {
    return {
        url: "https://odoo.example.test", username: "alice", password: "", database: "db1", odooVersion: "18.0",
        autoSync: false, pollIntervalMinutes: 5, ntfyUrl: "", ntfyTopic: "", ntfyToken: "", authMode: "apikey", uid: 7,
        apiKey: "k-invented", keyExpiry: "2099-01-01", reconfirmDeadline: "", deviceUuid: "dev-1", deviceName: "", keyState: "",
    };
}

const S1 = "https://odoo.example.test|alice|db1";
const S2 = "https://other.example.test|alice|db1";

function server(state: MediaServer["state"] = "ready", key = S1): MediaServer {
    return { key, app: app(), creds: { odooUrl: "", username: "", password: "", database: "" }, state, renewSoon: false, label: key.split("|")[0] };
}

function remote(id: number, over: Partial<RemoteAlbum> = {}, key = S1): ServerAlbum {
    return {
        id, uuid: `u-${id}`, name: `Album ${id}`, owner: { id: 5, name: "Alice Example" }, isOwner: true,
        sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" }, trackCount: 3, totalSize: 2 * GIB,
        hasCover: false, writeDate: "", deleted: false, follow: null, ...over, server: key,
    };
}

function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
}

function pick(key: string): void {
    const sel = $<HTMLSelectElement>("#media-odoo-server")!;
    sel.value = key;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
}

let host: HTMLElement;
let destroy: (() => void) | null;
let navigations: string[];
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 6; i++) await flush();
};
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

function fakeOdoo(targets: DownloadTarget[] = [{ kind: "new", rootId: "r1", rootName: "Music", folder: "Album 30" }]) {
    return {
        listeners: new Set(),
        nativeAvailable: vi.fn(async () => true),
        servers: vi.fn(async () => [server()]),
        remoteAlbums: vi.fn(async (_s: MediaServer): Promise<Array<{ remote: ServerAlbum; link: null; summary: unknown }>> => [
            { remote: remote(30), link: null, summary: null },
            { remote: remote(31, { name: "Shared", isOwner: false, owner: { id: 6, name: "Bob Example" } }), link: null, summary: { label: "up_to_date" as const, synced: 3, toSend: 0, toDownload: 0, conflicts: 0, removedInOdoo: 0, unchecked: 0, refused: 0, sendBytes: 0, downloadBytes: 0 } },
        ]),
        downloadTargets: vi.fn(async (_s: MediaServer, _r: ServerAlbum) => targets),
        download: vi.fn(async (_s: MediaServer, _r: ServerAlbum, _t: DownloadTarget) => ({ batchId: "b1", files: 3, bytes: 2 * GIB, skipped: [], started: true })),
    };
}

async function mountScreen(odoo = fakeOdoo(), free: number | null = 10 * GIB) {
    const eventBus = new EventBus();
    eventBus.addEventListener(Events.ROUTER_NAVIGATION, (e: Event) => {
        if (e instanceof CustomEvent) navigations.push(String(e.detail.url));
    });
    const mediaImport = { freeSpace: vi.fn(async () => free) };
    const env = {
        eventBus, mediaOdoo: odoo, mediaImport,
        mediaLibraryStore: { getRoot: vi.fn(async () => ROOT) },
        router: { getRouteParams: () => new Map() },
    };
    const c = await mount(MediaOdooAlbumsComponent, host, { env, props: {} });
    destroy = () => c.__owl__.app.destroy();
    await settle();
    return { odoo, mediaImport };
}

beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "app_lang" ? "fr" : null), setItem: () => {}, removeItem: () => {} });
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    host = document.createElement("div");
    document.body.appendChild(host);
    destroy = null;
    navigations = [];
});

afterEach(() => {
    destroy?.();
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("Albums on Odoo screen", () => {
    it("has its route before /media and a button on the albums screen", () => {
        const routes = readFileSync(resolve(__dirname, "../js/routes.ts"), "utf8");
        expect(routes.indexOf('"/media/odoo"')).toBeGreaterThan(0);
        expect(routes.indexOf('"/media/odoo"')).toBeLessThan(routes.indexOf('{ pathname: "/media", '));
        const albums = readFileSync(resolve(__dirname, "../components/media/albums/media_albums_component.ts"), "utf8");
        expect(albums).toContain('data-testid="media-albums-odoo"');
    });

    it("lists the albums with owner, tracks, size and label", async () => {
        await mountScreen();
        const row = $("#media-odoo-album-31")!;
        expect(row.textContent).toContain("Shared");
        expect(row.textContent).toContain("Bob Example");
        expect(row.textContent).toContain("3");
        expect(row.textContent).toContain("2,0 Gio");
        expect(row.textContent).toContain("À jour");
        expect($("#media-odoo-album-30")!.textContent).toContain("Sur Odoo");
    });

    it("the free space of the chosen root is shown against the bytes to fetch", async () => {
        const { mediaImport } = await mountScreen(fakeOdoo(), 2 * GIB + 512 * MIB - 1);
        $<HTMLButtonElement>("#media-odoo-album-open-30")!.click();
        await settle();
        expect(mediaImport.freeSpace).toHaveBeenCalledWith(ROOT);
        expect(host.textContent).toContain("Pas assez d'espace libre sur ce dossier");
        destroy?.();
        host.textContent = "";
        await mountScreen(fakeOdoo(), 2 * GIB + 512 * MIB);
        $<HTMLButtonElement>("#media-odoo-album-open-30")!.click();
        await settle();
        expect(host.textContent).not.toContain("Pas assez d'espace libre sur ce dossier");
    });

    it("downloads into the chosen target", async () => {
        const targets: DownloadTarget[] = [
            { kind: "same_name", albumId: "a1", rootName: "Music", name: "Album 30" },
            { kind: "new", rootId: "r1", rootName: "Music", folder: "Album 30" },
        ];
        const odoo = fakeOdoo(targets);
        await mountScreen(odoo);
        $<HTMLButtonElement>("#media-odoo-album-open-30")!.click();
        await settle();
        const second = $<HTMLInputElement>("#media-odoo-target-1")!;
        second.checked = true;
        second.dispatchEvent(new Event("change", { bubbles: true }));
        await settle();
        $<HTMLButtonElement>("#media-odoo-download-go")!.click();
        await settle();
        expect(odoo.download).toHaveBeenCalledWith(expect.objectContaining({ state: "ready", key: S1 }), expect.objectContaining({ id: 30, server: S1 }), targets[1]);
        expect(host.textContent).toContain("3 fichiers en file de téléchargement");
    });

    it("a list answered for a server left is dropped", async () => {
        const odoo = fakeOdoo();
        odoo.servers.mockResolvedValue([server("ready", S1), server("ready", S2)]);
        const late = deferred<Array<{ remote: ServerAlbum; link: null; summary: unknown }>>();
        odoo.remoteAlbums.mockImplementationOnce(() => late.promise);
        odoo.remoteAlbums.mockImplementationOnce(async (s) => [{ remote: remote(50, { name: "Other" }, s.key), link: null, summary: null }]);
        await mountScreen(odoo);
        pick(S2);
        await settle();
        late.resolve([{ remote: remote(30), link: null, summary: null }]);
        await settle();
        expect($("#media-odoo-album-50")).not.toBeNull();
        expect($("#media-odoo-album-30")).toBeNull();
    });

    it("an album opened then a server switch: the targets are dropped and nothing downloads through the new server", async () => {
        const odoo = fakeOdoo();
        odoo.servers.mockResolvedValue([server("ready", S1), server("ready", S2)]);
        odoo.remoteAlbums.mockImplementation(async (s) => [{ remote: remote(30, {}, s.key), link: null, summary: null }]);
        const late = deferred<DownloadTarget[]>();
        odoo.downloadTargets.mockImplementationOnce(() => late.promise);
        await mountScreen(odoo);
        $<HTMLButtonElement>("#media-odoo-album-open-30")!.click();
        await settle();
        pick(S2);
        await settle();
        $<HTMLButtonElement>("#media-odoo-album-open-30")!.click();
        await settle();
        late.resolve([{ kind: "new", rootId: "r1", rootName: "Stale", folder: "Stale folder" }]);
        await settle();
        expect(host.textContent).not.toContain("Stale folder");
        expect(odoo.downloadTargets).toHaveBeenLastCalledWith(expect.objectContaining({ key: S2 }), expect.objectContaining({ id: 30, server: S2 }));
        $<HTMLButtonElement>("#media-odoo-download-go")!.click();
        await settle();
        expect(odoo.download).toHaveBeenCalledTimes(1);
        expect(odoo.download).toHaveBeenCalledWith(expect.objectContaining({ key: S2 }), expect.objectContaining({ server: S2 }), expect.anything());
    });

    it("an album listed by another server than the one chosen is not downloaded", async () => {
        const odoo = fakeOdoo();
        odoo.servers.mockResolvedValue([server("ready", S1), server("ready", S2)]);
        odoo.remoteAlbums.mockImplementation(async () => [{ remote: remote(30, {}, S1), link: null, summary: null }]);
        await mountScreen(odoo);
        pick(S2);
        await settle();
        $<HTMLButtonElement>("#media-odoo-album-open-30")!.click();
        await settle();
        expect(odoo.downloadTargets).not.toHaveBeenCalled();
        expect(odoo.download).not.toHaveBeenCalled();
    });

    it("a download answering after a server switch writes nothing on the album opened there", async () => {
        const odoo = fakeOdoo();
        odoo.servers.mockResolvedValue([server("ready", S1), server("ready", S2)]);
        odoo.remoteAlbums.mockImplementation(async (s: MediaServer) => [{ remote: remote(s.key === S1 ? 30 : 70, {}, s.key), link: null, summary: null }]);
        const answer = deferred<{ batchId: string; files: number; bytes: number; skipped: never[]; started: boolean }>();
        odoo.download.mockImplementationOnce(() => answer.promise);
        await mountScreen(odoo);
        $<HTMLButtonElement>("#media-odoo-album-open-30")!.click();
        await settle();
        $<HTMLButtonElement>("#media-odoo-download-go")!.click();
        await settle();
        pick(S2);
        await settle();
        $<HTMLButtonElement>("#media-odoo-album-open-70")!.click();
        await settle();
        answer.resolve({ batchId: "b1", files: 3, bytes: 1, skipped: [], started: true });
        await settle();
        expect($("#media-odoo-download-title")!.textContent).toContain("Album 70");
        expect($("#media-odoo-status")!.textContent).toBe("");
        expect($<HTMLButtonElement>("#media-odoo-download-go")!.disabled).toBe(false);
    });

    it("no writable root says how to add one", async () => {
        await mountScreen(fakeOdoo([]));
        $<HTMLButtonElement>("#media-odoo-album-open-30")!.click();
        await settle();
        expect(host.textContent).toContain(t("media.import.no_target"));
        expect($("#media-odoo-download-go")).toBeNull();
    });

    it("a password server shows the pairing message and lists nothing", async () => {
        const odoo = fakeOdoo();
        odoo.servers.mockResolvedValue([server("needs_pairing")]);
        await mountScreen(odoo);
        expect(host.textContent).toContain(t("media.odoo.pair_required"));
        expect(odoo.remoteAlbums).not.toHaveBeenCalled();
    });
});
