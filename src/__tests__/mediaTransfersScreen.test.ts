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
import { MediaTransfersComponent, batchesOf } from "../components/media/transfers/media_transfers_component";
import type { TransferJobInfo } from "../plugins/mediaSyncPlugin";
import type { MediaOdooEvent } from "../services/media/odoo/mediaOdooService";

const S1 = "https://odoo.example.test|alice|db1";
const GIB = 1_073_741_824;

function job(over: Partial<TransferJobInfo>): TransferJobInfo {
    return {
        id: "j1", batchId: "b1", direction: "up", server: S1, albumId: 12, albumName: "Live", localAlbumId: "a1",
        name: "01.mp3", uri: null, size: 100, mtime: 1, confirmed: 0, state: "queued", reason: null, trackId: null,
        savedName: null, relPath: null, sha256: null, upload: null, processed: false, extra: null, updatedAt: 0, ...over,
    };
}

let host: HTMLElement;
let destroy: (() => void) | null;
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 6; i++) await flush();
};
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

function fakeOdoo(jobs: TransferJobInfo[]) {
    const listeners = new Set<(e: MediaOdooEvent) => void>();
    return {
        listeners,
        nativeAvailable: vi.fn(async () => true),
        jobs: vi.fn(async () => jobs),
        pause: vi.fn(async () => {}),
        resume: vi.fn(async () => {}),
        cancel: vi.fn(async () => {}),
        retry: vi.fn(async () => {}),
        clearFinished: vi.fn(async () => {}),
        emit: (e: MediaOdooEvent) => { for (const l of listeners) l(e); },
    };
}

async function mountScreen(odoo: ReturnType<typeof fakeOdoo>) {
    const env = { eventBus: new EventBus(), mediaOdoo: odoo, router: { getRouteParams: () => new Map() } };
    const c = await mount(MediaTransfersComponent, host, { env, props: {} });
    destroy = () => c.__owl__.app.destroy();
    await settle();
}

beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "app_lang" ? "fr" : null), setItem: () => {}, removeItem: () => {} });
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    host = document.createElement("div");
    document.body.appendChild(host);
    destroy = null;
});

afterEach(() => {
    destroy?.();
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("transfers page", () => {
    it("has its route", () => {
        const routes = readFileSync(resolve(__dirname, "../js/routes.ts"), "utf8");
        expect(routes).toContain('{ pathname: "/media/transfers", component: MediaTransfersComponent }');
        expect(routes.indexOf('"/media/transfers"')).toBeLessThan(routes.indexOf('{ pathname: "/media", '));
    });

    it("groups jobs by batch with counts and bytes", () => {
        const b = batchesOf([
            job({ id: "1", state: "done", size: 100 }),
            job({ id: "2", state: "running", size: 300, confirmed: 50 }),
            job({ id: "3", state: "skipped", reason: "name_taken", size: 10 }),
            job({ id: "4", state: "failed", reason: "gone", size: 10 }),
            job({ id: "5", batchId: "b2", direction: "down", albumName: "Other", state: "done", size: 7 }),
        ]);
        expect(b).toHaveLength(2);
        expect(b[0]).toMatchObject({ batchId: "b1", direction: "up", albumName: "Live", done: 1, skipped: 1, failed: 1, total: 4, bytes: 420, confirmed: 150, state: "running" });
        expect(b[1]).toMatchObject({ batchId: "b2", state: "done", total: 1 });
    });

    it("shows used and quota of a stopped batch", async () => {
        const odoo = fakeOdoo([job({ state: "quota_exceeded", reason: "quota_exceeded", extra: { used: 10 * GIB, quota: 10 * GIB } })]);
        await mountScreen(odoo);
        expect($("#media-transfer-b1")!.textContent).toContain("Votre espace dans Odoo est plein : 10,0 Gio sur 10,0 Gio");
        $<HTMLButtonElement>("#media-transfer-b1-retry")!.click();
        await settle();
        expect(odoo.retry).toHaveBeenCalledWith("b1", S1);
    });

    it("key_needed after a failed renewal says to pair again", async () => {
        const odoo = fakeOdoo([job({ state: "key_needed", reason: "refused" })]);
        await mountScreen(odoo);
        odoo.emit({ kind: "key", data: { server: S1, refused: true } });
        await settle();
        expect($("#media-transfer-b1")!.textContent).toContain("Clé d'appairage refusée : appairez de nouveau cet appareil");
    });

    it("pause, resume and cancel act on one batch, cancel asks first", async () => {
        const odoo = fakeOdoo([job({ state: "running" }), job({ id: "x", batchId: "b2", state: "paused" })]);
        await mountScreen(odoo);
        $<HTMLButtonElement>("#media-transfer-b1-pause")!.click();
        await settle();
        expect(odoo.pause).toHaveBeenCalledWith("b1");
        $<HTMLButtonElement>("#media-transfer-b2-resume")!.click();
        await settle();
        expect(odoo.resume).toHaveBeenCalledWith("b2", S1);
        $<HTMLButtonElement>("#media-transfer-b1-cancel")!.click();
        await settle();
        expect(odoo.cancel).not.toHaveBeenCalled();
        $<HTMLButtonElement>("#media-transfer-cancel-confirm")!.click();
        await settle();
        expect(odoo.cancel).toHaveBeenCalledWith("b1");
    });

    it("finished batches can be cleared", async () => {
        const odoo = fakeOdoo([job({ state: "done" })]);
        await mountScreen(odoo);
        expect($("#media-transfer-b1-pause")).toBeNull();
        $<HTMLButtonElement>("#media-transfer-b1-clear")!.click();
        await settle();
        expect(odoo.clearFinished).toHaveBeenCalledWith("b1");
        expect(odoo.jobs).toHaveBeenCalledTimes(2);
    });

    it("progress events update the bars without a reload", async () => {
        const odoo = fakeOdoo([job({ state: "running", size: 100, confirmed: 0 })]);
        await mountScreen(odoo);
        odoo.emit({ kind: "progress", data: { jobId: "j1", batchId: "b1", server: S1, albumId: 12, state: "running", name: "01.mp3", confirmed: 60, size: 100, done: 0, total: 1 } });
        await settle();
        expect($<HTMLProgressElement>("#media-transfer-b1 progress")!.value).toBe(60);
        expect(odoo.jobs).toHaveBeenCalledTimes(1);
    });

    it("a removed build reads Retiré de cette version", async () => {
        const odoo = fakeOdoo([]);
        odoo.nativeAvailable.mockResolvedValue(false);
        await mountScreen(odoo);
        expect(host.textContent).toContain("Retiré de cette version");
        expect(odoo.jobs).not.toHaveBeenCalled();
    });
});
