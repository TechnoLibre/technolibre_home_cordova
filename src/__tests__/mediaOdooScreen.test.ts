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
const notes = vi.hoisted(() => ({
    checkPermissions: vi.fn(async () => ({ display: "prompt" })),
    requestPermissions: vi.fn(async () => ({ display: "denied" })),
}));
vi.mock("@capacitor/local-notifications", () => ({ LocalNotifications: notes }));

import { EventBus, mount } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";
import { t } from "../i18n";
import { translations as en } from "../i18n/en";
import { translations as fr } from "../i18n/fr";
import { Events } from "../constants/events";
import { MediaOdooComponent } from "../components/media/odoo/media_odoo_component";
import { SharingNotAppliedError, SharingNotConfirmedError, type AlbumOdooView, type MediaOdooEvent, type SendPlan } from "../services/media/odoo/mediaOdooService";
import type { MediaServer } from "../services/media/odoo/mediaOdooServers";
import type { AlbumSummary, FileState } from "../services/media/odoo/albumSyncState";
import type { MediaAlbum, MediaRoot, MediaTrack } from "../services/media/mediaLibraryStore";
import type { Application } from "../models/application";
import type { RemoteLink } from "../services/media/odoo/mediaRemoteStore";
import { OdooRpcError } from "../services/odoo/odooRpcClient";

const GIB = 1_073_741_824;
const ALBUM: MediaAlbum = {
    id: "a1", rootId: "r1", relPath: "Live", name: "Live", trackCount: 2, audioCount: 2, videoCount: 0, durationMs: 0,
    artist: null, coverUri: null, signature: "", searchText: "", updatedAt: "",
};
const ROOT: MediaRoot = { id: "r1", kind: "saf", uri: "content://tree/root", name: "Music", writable: true, addedAt: "", scannedAt: null, scanError: null };

function app(over: Partial<Application> = {}): Application {
    return {
        url: "https://odoo.example.test", username: "alice", password: "", database: "db1", odooVersion: "18.0",
        autoSync: false, pollIntervalMinutes: 5, ntfyUrl: "", ntfyTopic: "", ntfyToken: "", authMode: "apikey", uid: 7,
        apiKey: "k-invented", keyExpiry: "2099-01-01", reconfirmDeadline: "", deviceUuid: "dev-1", deviceName: "", keyState: "", ...over,
    };
}

function server(state: MediaServer["state"] = "ready", over: Partial<MediaServer> = {}): MediaServer {
    const a = app();
    return {
        key: "https://odoo.example.test|alice|db1", app: a, creds: { odooUrl: a.url, username: a.username, password: "", database: "db1" },
        state, renewSoon: false, label: "odoo.example.test · alice", ...over,
    };
}

const SUM = (over: Partial<AlbumSummary> = {}): AlbumSummary => ({
    label: "not_on_odoo", synced: 0, toSend: 2, toDownload: 0, conflicts: 0, removedInOdoo: 0, unchecked: 0, refused: 0, sendBytes: 2 * GIB, downloadBytes: 0, ...over,
});

const local = (name: string, sha: string | null = "a".repeat(64), size = GIB) => ({ name, uri: `content://tree/root/document/${name}`, size, mtime: 1, sha256: sha });
const file = (name: string, status: FileState["status"], sha: string | null = "a".repeat(64)): FileState => ({
    key: name.toLowerCase(), status, local: local(name, sha), remote: null, removal: null,
    refusal: status === "refused" ? "bad_name" : null,
});

const LINK: RemoteLink = {
    id: "l1", server: "https://odoo.example.test|alice|db1", remoteId: 12, remoteUuid: "u", albumId: "a1", rootId: "r1", relPath: "Live",
    name: "Live", isOwner: true, sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" }, lastState: null,
    remoteWriteDate: null, lastRemovalId: 0, gone: null, sharingUnconfirmed: false, updatedAt: "",
};

function view(over: Partial<AlbumOdooView> = {}): AlbumOdooView {
    return {
        server: server(), album: ALBUM, tracks: [] as MediaTrack[], link: null, state: null,
        files: [file("01.mp3", "to_send"), file("02.mp3", "to_send")], summary: SUM(), sameName: null,
        space: { used: 9 * GIB, quota: 10 * GIB }, ...over,
    };
}

function remoteState(owner: { isOwner: boolean; right: "read" | "add" }) {
    return {
        album: {
            id: 12, uuid: "u", name: "Live", owner: { id: 5, name: "Alice Example" }, isOwner: owner.isOwner,
            sharing: { scope: "users" as const, userIds: [] as number[], right: owner.right, mode: "on_demand" as const },
            trackCount: 0, totalSize: 0, hasCover: false, writeDate: "", deleted: false, follow: null,
        },
        tracks: [], removals: [], removalsTruncated: false, space: { used: 0, quota: 0 },
    };
}

let host: HTMLElement;
let destroy: (() => void) | null;
let navigations: string[];
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 6; i++) await flush();
};
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

function fakeOdoo(v: AlbumOdooView | (() => AlbumOdooView) = view(), servers: MediaServer[] = [server()]) {
    const next = typeof v === "function" ? v : () => v;
    const plan = (vv: AlbumOdooView, resend: string[] = []): SendPlan => {
        const files = vv.files.filter((f) => f.status === "to_send" || f.status === "unchecked" || (f.status === "removed_in_odoo" && resend.includes(f.local?.name ?? "")));
        return {
            files: files.map((f) => ({ uri: f.local!.uri, name: f.local!.name, size: f.local!.size, mtime: 1, sha256: f.local!.sha256, meta: null })),
            skipped: [], bytes: files.reduce((n, f) => n + (f.local?.size ?? 0), 0),
        };
    };
    return {
        listeners: new Set<(e: MediaOdooEvent) => void>(),
        nativeAvailable: vi.fn(async () => true),
        servers: vi.fn(async () => servers),
        view: vi.fn(async (_id: string, _s: MediaServer) => next()),
        hashAlbum: vi.fn(async () => {}),
        cancelHashing: vi.fn(),
        planSend: vi.fn(plan),
        send: vi.fn(async (_id: string, _s: MediaServer, _c: unknown, _r?: string[]) => ({ batchId: "b1", plan: plan(next()), started: true })),
        share: vi.fn(async (_s: MediaServer, l: RemoteLink, sharing: RemoteLink["sharing"]) => ({ ...l, sharing })),
        deleteLocal: vi.fn(async () => {}),
        searchUsers: vi.fn(async () => []),
        download: vi.fn(async () => ({ batchId: "b2", files: 3, bytes: 30, skipped: [], started: true })),
    };
}

async function mountPage(odoo = fakeOdoo(), root: MediaRoot = ROOT) {
    const eventBus = new EventBus();
    eventBus.addEventListener(Events.ROUTER_NAVIGATION, (e: Event) => {
        if (e instanceof CustomEvent) navigations.push(String(e.detail.url));
    });
    const mediaLibrary = { rescanRoot: vi.fn(async () => ({})) };
    const env = {
        eventBus,
        mediaOdoo: odoo,
        mediaLibrary,
        mediaLibraryStore: { getAlbum: vi.fn(async () => ALBUM), getRoot: vi.fn(async () => root) },
        router: { getRouteParams: () => new Map([["id", "a1"]]) },
    };
    const c = await mount(MediaOdooComponent, host, { env, props: {} });
    destroy = () => c.__owl__.app.destroy();
    await settle();
    return { odoo, mediaLibrary };
}

beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "app_lang" ? "fr" : null), setItem: () => {}, removeItem: () => {} });
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    host = document.createElement("div");
    document.body.appendChild(host);
    destroy = null;
    navigations = [];
    notes.checkPermissions.mockClear();
    notes.requestPermissions.mockClear();
});

afterEach(() => {
    destroy?.();
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("media Odoo page", () => {
    it("has its route before the album's", () => {
        const routes = readFileSync(resolve(__dirname, "../js/routes.ts"), "utf8");
        const odoo = routes.indexOf('"/media/album/:id/odoo"');
        expect(odoo).toBeGreaterThan(0);
        expect(odoo).toBeLessThan(routes.indexOf('"/media/album/:id"'));
        const album = readFileSync(resolve(__dirname, "../components/media/album/media_album_component.ts"), "utf8");
        expect(album).toContain('data-testid="media-album-odoo"');
    });

    it("a password server shows the pairing message and no action", async () => {
        const odoo = fakeOdoo(view(), [server("needs_pairing")]);
        await mountPage(odoo);
        expect($("#media-odoo-pair")!.textContent).toBe(t("media.odoo.pair_required"));
        expect($("#media-odoo-send")).toBeNull();
        expect(odoo.view).not.toHaveBeenCalled();
    });

    it("a server without the module says so", async () => {
        await mountPage(fakeOdoo(view(), [server("no_module")]));
        expect(host.textContent).toContain(t("media.odoo.no_module"));
        expect($("#media-odoo-send")).toBeNull();
    });

    it("a removed build reads Retiré de cette version", async () => {
        const odoo = fakeOdoo();
        odoo.nativeAvailable.mockResolvedValue(false);
        await mountPage(odoo);
        expect($("#media-odoo-removed")!.textContent).toBe("Retiré de cette version");
        expect(odoo.servers).not.toHaveBeenCalled();
    });

    it("the state label and counts come from the summary", async () => {
        await mountPage(fakeOdoo(view({ summary: SUM({ label: "added_here", synced: 3, toSend: 2 }) })));
        expect($("#media-odoo-label")!.textContent).toBe("2 ajoutés ici");
        expect($("#media-odoo-counts")!.textContent).toContain("3 à jour");
        expect($("#media-odoo-server")!.textContent).toContain("odoo.example.test · alice");
    });

    it("the first send opens the share sheet; a linked album sends at once", async () => {
        const odoo = fakeOdoo();
        await mountPage(odoo);
        $<HTMLButtonElement>("#media-odoo-send")!.click();
        await settle();
        expect($("#media-share-confirm")).not.toBeNull();
        expect(odoo.send).not.toHaveBeenCalled();
        $<HTMLButtonElement>("#media-share-confirm")!.click();
        await settle();
        expect(odoo.send).toHaveBeenCalledWith("a1", expect.objectContaining({ state: "ready" }),
            { sharing: { scope: "devices", userIds: [], right: "read", mode: "on_demand" } }, undefined);
        destroy?.();
        host.innerHTML = "";
        const linked = fakeOdoo(view({ link: LINK, state: remoteState({ isOwner: true, right: "read" }), summary: SUM({ label: "added_here" }) }));
        await mountPage(linked);
        $<HTMLButtonElement>("#media-odoo-send")!.click();
        await settle();
        expect($("#media-share-confirm")).toBeNull();
        expect(linked.send).toHaveBeenCalledWith("a1", expect.anything(), { link: LINK }, undefined);
    });

    it("the remote album of the same name is offered", async () => {
        const mine = { ...remoteState({ isOwner: true, right: "read" }).album, sharing: { scope: "devices" as const, userIds: [], right: "read" as const, mode: "on_demand" as const } };
        const odoo = fakeOdoo(view({ sameName: mine }));
        await mountPage(odoo);
        const same = $<HTMLButtonElement>("#media-odoo-send-same")!;
        expect(same.textContent).toBe("Envoyer dans l'album « Live » déjà sur Odoo");
        same.click();
        await settle();
        expect(odoo.send).toHaveBeenCalledWith("a1", expect.anything(), { linkTo: 12 }, undefined);
    });

    it("space shows before sending, with a warning over the quota", async () => {
        const odoo = fakeOdoo();
        await mountPage(odoo);
        expect($("#media-odoo-space")!.textContent).toContain("9,0 Gio sur 10,0 Gio");
        expect(host.textContent).toContain("Il manque 1,0 Gio dans Odoo");
        expect($<HTMLButtonElement>("#media-odoo-send")!.disabled).toBe(false);
    });

    it("files are checked on open under 1 GiB unhashed, by a button above", async () => {
        const small = fakeOdoo(view({ files: [file("a.mp3", "to_send", null)].map((f) => ({ ...f, local: local("a.mp3", null, 1000) })) }));
        await mountPage(small);
        expect(small.hashAlbum).toHaveBeenCalledTimes(1);
        destroy?.();
        host.innerHTML = "";
        const big = fakeOdoo(view({ files: [file("a.mp3", "to_send", null), file("b.mp3", "to_send", null)] }));
        await mountPage(big);
        expect(big.hashAlbum).not.toHaveBeenCalled();
        $<HTMLButtonElement>("#media-odoo-check")!.click();
        await settle();
        expect(big.hashAlbum).toHaveBeenCalledTimes(1);
        expect(big.view).toHaveBeenCalledTimes(2);
    });

    it("a removed-in-Odoo file offers resend or delete here, and delete asks first", async () => {
        const odoo = fakeOdoo(view({ link: LINK, state: remoteState({ isOwner: true, right: "read" }), files: [file("x.mp3", "removed_in_odoo")], summary: SUM({ label: "removed_in_odoo", removedInOdoo: 1, toSend: 0 }) }));
        const { mediaLibrary } = await mountPage(odoo);
        $<HTMLButtonElement>("#media-odoo-delete-0")!.click();
        await settle();
        expect($("#media-odoo-delete-confirm")).not.toBeNull();
        $<HTMLButtonElement>("#media-odoo-delete-cancel")!.click();
        await settle();
        expect(odoo.deleteLocal).not.toHaveBeenCalled();
        $<HTMLButtonElement>("#media-odoo-delete-0")!.click();
        await settle();
        $<HTMLButtonElement>("#media-odoo-delete-confirm")!.click();
        await settle();
        expect(odoo.deleteLocal).toHaveBeenCalledWith("content://tree/root/document/x.mp3");
        expect(mediaLibrary.rescanRoot).toHaveBeenCalledWith("r1");
        $<HTMLButtonElement>("#media-odoo-resend-0")!.click();
        await settle();
        expect(odoo.send).toHaveBeenCalledWith("a1", expect.anything(), { link: LINK }, ["x.mp3"]);
    });

    it("lists the files Odoo never takes, with their reason", async () => {
        const v = view({ link: LINK, state: remoteState({ isOwner: true, right: "read" }), files: [file("b:c.mp3", "refused")],
            summary: SUM({ label: "up_to_date", toSend: 0, refused: 1, sendBytes: 0 }) });
        await mountPage(fakeOdoo(v));
        expect($("#media-odoo-refused")!.textContent).toContain("b:c.mp3 — Odoo refuse ce nom de fichier");
        expect($("#media-odoo-label")!.textContent).toBe("À jour");
    });

    it("delete here is offered only on a writable tree album", async () => {
        const v = view({ link: LINK, state: remoteState({ isOwner: true, right: "read" }), files: [file("x.mp3", "removed_in_odoo")] });
        await mountPage(fakeOdoo(v), { ...ROOT, kind: "mediastore", writable: false });
        expect($("#media-odoo-resend-0")).not.toBeNull();
        expect($("#media-odoo-delete-0")).toBeNull();
    });

    it("progress of this album's transfer is shown, never that of the same id on another server, and links to the transfers page", async () => {
        const odoo = fakeOdoo(view({ link: LINK, state: remoteState({ isOwner: true, right: "read" }) }));
        await mountPage(odoo);
        const progress = (server: string, done: number) => ({
            kind: "progress" as const,
            data: { jobId: "j", batchId: "b1", server, albumId: 12, state: "running" as const, name: "01.mp3", confirmed: 5, size: 10, done, total: 2 },
        });
        for (const l of odoo.listeners) l(progress("https://b.example.test|alice|db1", 2));
        await settle();
        expect($("#media-odoo-progress")).toBeNull();
        for (const l of odoo.listeners) l(progress(LINK.server, 1));
        await settle();
        expect($("#media-odoo-progress")!.textContent).toContain("1 sur 2");
        const views = odoo.view.mock.calls.length;
        const batch = (server: string) => ({ kind: "batch" as const, data: { batchId: "b9", direction: "up" as const, server, albumId: 12, done: 1, skipped: 0, failed: 0 } });
        for (const l of odoo.listeners) l(batch("https://b.example.test|alice|db1"));
        await settle();
        expect(odoo.view.mock.calls.length).toBe(views);
        expect($("#media-odoo-progress")).not.toBeNull();
        $<HTMLButtonElement>("#media-odoo-transfers")!.click();
        await settle();
        expect(navigations).toContain("/media/transfers");
    });

    it("new files on Odoo download into a linked writable album", async () => {
        const st = remoteState({ isOwner: true, right: "read" });
        const odoo = fakeOdoo(view({ link: LINK, state: st, summary: SUM({ label: "newer_on_odoo", toSend: 0, toDownload: 3, downloadBytes: 3 * GIB }) }));
        await mountPage(odoo);
        const btn = $<HTMLButtonElement>("#media-odoo-download")!;
        expect(btn.textContent).toBe("Télécharger les nouveautés (3 fichiers, 3,0\u00a0Gio)");
        btn.click();
        await settle();
        expect(odoo.download).toHaveBeenCalledWith(expect.anything(), { ...st.album, server: "https://odoo.example.test|alice|db1" }, expect.objectContaining({ kind: "linked", albumId: "a1" }));
        destroy?.();
        host.textContent = "";
        await mountPage(fakeOdoo(view({ link: LINK, state: st, summary: SUM({ toDownload: 3 }) })), { ...ROOT, writable: false });
        expect($("#media-odoo-download")).toBeNull();
    });

    it("new files asked for a server left write nothing on the page of the server chosen", async () => {
        const a = server();
        const b = server("ready", { key: "https://b.example.test|alice|db1", label: "b.example.test · alice" });
        const st = remoteState({ isOwner: true, right: "read" }) as unknown as AlbumOdooView["state"];
        const odoo = fakeOdoo(view(), [a, b]);
        odoo.view.mockImplementation(async (_id: string, s: MediaServer) =>
            view({ server: s, link: { ...LINK, server: s.key }, state: st, summary: SUM({ label: "newer_on_odoo", toSend: 0, toDownload: 3 }) }));
        let release!: () => void;
        odoo.download.mockImplementationOnce(async () => {
            await new Promise<void>((r) => { release = r; });
            return { batchId: "b2", files: 3, bytes: 30, skipped: [], started: true };
        });
        await mountPage(odoo);
        $<HTMLButtonElement>("#media-odoo-download")!.click();
        await settle();
        const sel = $<HTMLSelectElement>("#media-odoo-server")!;
        sel.value = b.key;
        sel.dispatchEvent(new Event("change"));
        await settle();
        release();
        await settle();
        expect($("#media-odoo-progress")).toBeNull();
        expect($("#media-odoo-status")!.textContent).toBe("");
    });

    it("a linked album whose sharing a download left unconfirmed shows it before a send or a resend", async () => {
        const shared = remoteState({ isOwner: true, right: "add" });
        shared.album.sharing = { scope: "users", userIds: [5], right: "add", mode: "on_demand" };
        const link = { ...LINK, sharing: shared.album.sharing, sharingUnconfirmed: true };
        const odoo = fakeOdoo(view({
            link, state: shared as unknown as AlbumOdooView["state"], summary: SUM({ label: "added_here" }),
            files: [file("01.mp3", "to_send"), file("old.mp3", "removed_in_odoo")],
        }));
        await mountPage(odoo);
        $<HTMLButtonElement>("#media-odoo-send")!.click();
        await settle();
        expect(odoo.send).not.toHaveBeenCalled();
        expect($("#media-share-title")!.textContent).toBe(t("media.odoo.share.title_same"));
        expect($<HTMLInputElement>("#media-share-scope-users")!.checked).toBe(true);
        $<HTMLButtonElement>("#media-share-confirm")!.click();
        await settle();
        expect(odoo.send).toHaveBeenCalledWith("a1", expect.anything(),
            { linkTo: 12, sharing: { scope: "users", userIds: [5], right: "add", mode: "on_demand" } }, undefined);
        $<HTMLButtonElement>("#media-odoo-resend-0")!.click();
        await settle();
        expect(odoo.send).toHaveBeenCalledTimes(1);
        $<HTMLButtonElement>("#media-share-confirm")!.click();
        await settle();
        expect(odoo.send).toHaveBeenLastCalledWith("a1", expect.anything(),
            { linkTo: 12, sharing: { scope: "users", userIds: [5], right: "add", mode: "on_demand" } }, ["old.mp3"]);
    });

    it("a send the service stops for a sharing found unconfirmed reads the album again, so the next send shows it", async () => {
        const sharing: RemoteLink["sharing"] = { scope: "company", userIds: [], right: "add", mode: "on_demand" };
        const base = remoteState({ isOwner: true, right: "add" });
        const st = { ...base, album: { ...base.album, sharing } } as unknown as AlbumOdooView["state"];
        let link: RemoteLink = { ...LINK, sharing };
        const odoo = fakeOdoo(() => view({ link, state: st, summary: SUM({ label: "added_here" }) }));
        odoo.send.mockImplementationOnce(async () => {
            link = { ...link, sharingUnconfirmed: true };
            throw new SharingNotConfirmedError();
        });
        await mountPage(odoo);
        const views = odoo.view.mock.calls.length;
        $<HTMLButtonElement>("#media-odoo-send")!.click();
        await settle();
        expect(odoo.view.mock.calls.length).toBe(views + 1);
        expect($("#media-odoo-status")!.textContent).toBe(t("media.odoo.share_not_confirmed"));
        $<HTMLButtonElement>("#media-odoo-send")!.click();
        await settle();
        expect(odoo.send).toHaveBeenCalledTimes(1);
        expect($("#media-share-title")!.textContent).toBe(t("media.odoo.share.title_same"));
        expect($<HTMLInputElement>("#media-share-scope-company")!.checked).toBe(true);
    });

    it("a sharing change the server keeps otherwise reads the album again and says so", async () => {
        const odoo = fakeOdoo(view({ link: LINK, state: remoteState({ isOwner: true, right: "read" }) as unknown as AlbumOdooView["state"] }));
        odoo.share.mockRejectedValueOnce(new SharingNotAppliedError());
        await mountPage(odoo);
        $<HTMLButtonElement>("#media-odoo-share")!.click();
        await settle();
        const company = $<HTMLInputElement>("#media-share-scope-company")!;
        company.checked = true;
        company.dispatchEvent(new Event("change", { bubbles: true }));
        await settle();
        const views = odoo.view.mock.calls.length;
        $<HTMLButtonElement>("#media-share-confirm")!.click();
        await settle();
        expect(odoo.share).toHaveBeenCalledTimes(1);
        expect(odoo.view.mock.calls.length).toBe(views + 1);
        expect($("#media-share-confirm")).toBeNull();
        expect($("#media-odoo-status")!.textContent).toBe(t("media.odoo.share_change_not_applied"));
    });

    it("a sharing change Odoo does not keep is not said as a send: no file goes with a change", () => {
        expect(fr["media.odoo.share_change_not_applied"]).not.toContain("envoyé");
        expect(en["media.odoo.share_change_not_applied"]).not.toContain("sent");
        expect(fr["media.odoo.share_change_not_applied"]).not.toBe(fr["media.odoo.share_not_applied"]);
    });

    it("a recipient sees who shares and the right, and cannot change it", async () => {
        await mountPage(fakeOdoo(view({ link: { ...LINK, isOwner: false }, state: remoteState({ isOwner: false, right: "add" }) })));
        expect(host.textContent).toContain("Partagé par Alice Example");
        expect($("#media-odoo-share")).toBeNull();
        expect($("#media-odoo-send")).not.toBeNull();
    });

    it("a recipient with read only gets no send", async () => {
        await mountPage(fakeOdoo(view({ link: { ...LINK, isOwner: false }, state: remoteState({ isOwner: false, right: "read" }) })));
        expect($("#media-odoo-send")).toBeNull();
        expect(host.textContent).toContain(t("media.odoo.recipient_read"));
    });

    it("the owner changes the sharing through the sheet", async () => {
        const odoo = fakeOdoo(view({ link: LINK, state: remoteState({ isOwner: true, right: "read" }) }));
        await mountPage(odoo);
        $<HTMLButtonElement>("#media-odoo-share")!.click();
        await settle();
        const company = $<HTMLInputElement>("#media-share-scope-company")!;
        company.checked = true;
        company.dispatchEvent(new Event("change", { bubbles: true }));
        await settle();
        $<HTMLButtonElement>("#media-share-confirm")!.click();
        await settle();
        expect(odoo.share).toHaveBeenCalledWith(expect.anything(), LINK, { scope: "company", userIds: [], right: "read", mode: "on_demand" });
    });

    it("a refused user is marked in the sheet", async () => {
        const odoo = fakeOdoo();
        odoo.send.mockRejectedValueOnce(new OdooRpcError("x", "odoo.exceptions.UserError", { code: "bad_request", field: "share_user_ids", ids: [9] }));
        await mountPage(odoo);
        $<HTMLButtonElement>("#media-odoo-send")!.click();
        await settle();
        $<HTMLButtonElement>("#media-share-confirm")!.click();
        await settle();
        expect($("#media-share-confirm")).not.toBeNull();
    });

    it("the first send asks for notifications once on Android 13+", async () => {
        const odoo = fakeOdoo(view({ link: LINK, state: remoteState({ isOwner: true, right: "read" }) }));
        await mountPage(odoo);
        $<HTMLButtonElement>("#media-odoo-send")!.click();
        await settle();
        expect(notes.requestPermissions).toHaveBeenCalledTimes(1);
        expect(odoo.send).toHaveBeenCalledTimes(1);
        expect(host.textContent).toContain(t("media.odoo.notify_refused"));
    });
    it("an album of the same name shared beyond my devices shows its sharing and sends only once confirmed", async () => {
        const shared = { ...remoteState({ isOwner: true, right: "add" }).album, sharing: { scope: "users" as const, userIds: [5], right: "add" as const, mode: "on_demand" as const } };
        const odoo = fakeOdoo(view({ sameName: shared }));
        await mountPage(odoo);
        $<HTMLButtonElement>("#media-odoo-send-same")!.click();
        await settle();
        expect(odoo.send).not.toHaveBeenCalled();
        expect($("#media-share-title")!.textContent).toBe(t("media.odoo.share.title_same"));
        expect(host.textContent).toContain(t("media.odoo.share.same_note"));
        expect($<HTMLInputElement>("#media-share-scope-users")!.checked).toBe(true);
        expect($<HTMLInputElement>("#media-share-right-add")!.checked).toBe(true);
        expect($("#media-share-user-5")).not.toBeNull();
        $<HTMLButtonElement>("#media-share-cancel")!.click();
        await settle();
        expect(odoo.send).not.toHaveBeenCalled();
        $<HTMLButtonElement>("#media-odoo-send-same")!.click();
        await settle();
        $<HTMLButtonElement>("#media-share-confirm")!.click();
        await settle();
        expect(odoo.send).toHaveBeenCalledWith("a1", expect.anything(),
            { linkTo: 12, sharing: { scope: "users", userIds: [5], right: "add", mode: "on_demand" } }, undefined);
    });

    it("an answer of a server left is dropped, and a send goes to the server shown", async () => {
        const a = server();
        const b = server("ready", { key: "https://b.example.test|alice|db1", label: "b.example.test · alice" });
        const odoo = fakeOdoo(view(), [a, b]);
        const waiting = new Map<string, (v: AlbumOdooView) => void>();
        odoo.view.mockImplementation((_id: string, s: MediaServer) => new Promise<AlbumOdooView>((ok) => waiting.set(s.key, ok)));
        await mountPage(odoo);
        const sel = $<HTMLSelectElement>("#media-odoo-server")!;
        sel.value = b.key;
        sel.dispatchEvent(new Event("change"));
        await settle();
        waiting.get(b.key)!(view({ server: b, summary: SUM({ label: "up_to_date", toSend: 0 }) }));
        await settle();
        waiting.get(a.key)!(view({ server: a, summary: SUM({ label: "added_here", toSend: 2 }) }));
        await settle();
        expect($("#media-odoo-label")!.textContent).toBe("À jour");
        $<HTMLButtonElement>("#media-odoo-send")!.click();
        await settle();
        $<HTMLButtonElement>("#media-share-confirm")!.click();
        await settle();
        expect(odoo.send.mock.calls[0][1]).toMatchObject({ key: b.key });
    });

    it("a send answering after a server switch writes nothing on the page of the server chosen", async () => {
        const a = server();
        const b = server("ready", { key: "https://b.example.test|alice|db1", label: "b.example.test · alice" });
        const st = remoteState({ isOwner: true, right: "add" }) as unknown as AlbumOdooView["state"];
        const odoo = fakeOdoo(view(), [a, b]);
        odoo.view.mockImplementation(async (_id: string, s: MediaServer) => view({ server: s, link: { ...LINK, server: s.key }, state: st }));
        let release!: () => void;
        odoo.send.mockImplementationOnce(async () => {
            await new Promise<void>((r) => { release = r; });
            return { batchId: "b1", plan: { files: [{ uri: "u", name: "01.mp3", size: 1, mtime: 1, sha256: null, meta: null }], skipped: [], bytes: 1 }, started: true };
        });
        await mountPage(odoo);
        $<HTMLButtonElement>("#media-odoo-send")!.click();
        await settle();
        const sel = $<HTMLSelectElement>("#media-odoo-server")!;
        sel.value = b.key;
        sel.dispatchEvent(new Event("change"));
        await settle();
        const views = odoo.view.mock.calls.length;
        release();
        await settle();
        expect($("#media-odoo-progress")).toBeNull();
        expect($("#media-odoo-status")!.textContent).toBe("");
        expect(odoo.view.mock.calls.length).toBe(views);
        expect($<HTMLButtonElement>("#media-odoo-send")!.disabled).toBe(false);
    });

    it("switching server closes the share sheet", async () => {
        const a = server();
        const b = server("ready", { key: "https://b.example.test|alice|db1", label: "b.example.test · alice" });
        const odoo = fakeOdoo(view(), [a, b]);
        odoo.view.mockImplementation(async (_id: string, s: MediaServer) => view({ server: s }));
        await mountPage(odoo);
        $<HTMLButtonElement>("#media-odoo-send")!.click();
        await settle();
        expect($("#media-share-confirm")).not.toBeNull();
        const sel = $<HTMLSelectElement>("#media-odoo-server")!;
        sel.value = b.key;
        sel.dispatchEvent(new Event("change"));
        await settle();
        expect($("#media-share-confirm")).toBeNull();
        expect(odoo.send).not.toHaveBeenCalled();
        expect(odoo.share).not.toHaveBeenCalled();
    });

    it("a sharing change answering after a server switch writes nothing on the page of the server chosen", async () => {
        const a = server();
        const b = server("ready", { key: "https://b.example.test|alice|db1", label: "b.example.test · alice" });
        const shared = remoteState({ isOwner: true, right: "add" });
        shared.album.sharing = { ...shared.album.sharing, scope: "company" as never };
        const st = shared as unknown as AlbumOdooView["state"];
        const odoo = fakeOdoo(view(), [a, b]);
        odoo.view.mockImplementation(async (_id: string, s: MediaServer) => view({ server: s, link: { ...LINK, server: s.key }, state: st }));
        const answers: Array<(e: unknown) => void> = [];
        odoo.share.mockImplementation(() => new Promise((_ok, no) => answers.push(no)));
        await mountPage(odoo);
        const sel = $<HTMLSelectElement>("#media-odoo-server")!;
        for (const refusal of [
            new OdooRpcError("x", "odoo.exceptions.UserError", { code: "bad_request", field: "share_user_ids", ids: [9] }),
            new Error("down"),
        ]) {
            sel.value = a.key;
            sel.dispatchEvent(new Event("change"));
            await settle();
            $<HTMLButtonElement>("#media-odoo-share")!.click();
            await settle();
            $<HTMLButtonElement>("#media-share-confirm")!.click();
            await settle();
            sel.value = b.key;
            sel.dispatchEvent(new Event("change"));
            await settle();
            const views = odoo.view.mock.calls.length;
            answers.shift()!(refusal);
            await settle();
            expect($("#media-share-confirm")).toBeNull();
            expect($("#media-odoo-status")!.textContent).toBe("");
            expect(odoo.view.mock.calls.length).toBe(views);
        }
        expect(odoo.share).toHaveBeenCalledTimes(2);
    });
});
