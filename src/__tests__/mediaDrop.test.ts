// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: the unmount case mounts the drop screen on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<div class="heading-stub"/>`;
    }
    return { HeadingComponent };
});

const drop = vi.hoisted(() => ({
    available: vi.fn(async () => ({ available: true })),
    start: vi.fn(),
    stop: vi.fn(async () => {}),
    addListener: vi.fn(async () => ({ remove: async () => {} })),
}));
const awake = vi.hoisted(() => ({
    isEnabled: vi.fn(async () => ({ enabled: false })),
    setEnabled: vi.fn(async (o: { enabled: boolean }) => ({ enabled: o.enabled })),
    setBrightness: vi.fn(async () => {}),
}));
vi.mock("../plugins/mediaDropPlugin", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../plugins/mediaDropPlugin")>()),
    MediaDrop: drop,
}));
vi.mock("../plugins/keepAwakePlugin", () => ({ KeepAwakePlugin: awake }));
vi.mock("../services/card/qrImage", () => ({
    renderQr: vi.fn(async (text: string) => ({ ok: true, dataUrl: `data:image/png;base64,${btoa(text)}`, version: 3 })),
}));

import { EventBus, mount } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";
import { t } from "../i18n";
import { MediaDropComponent } from "../components/media/drop/media_drop_component";
import { DROP_STOP_REASONS, type DropOpened, type DropRefusedReason } from "../plugins/mediaDropPlugin";
import { IMPORT_SKIP_REASONS } from "../plugins/mediaImportPlugin";
import {
    codeText,
    fingerprintLines,
    holdScreen,
    refusedText,
    remainingText,
    stopText,
} from "../services/media/mediaDrop";
import { skipText } from "../services/media/mediaImportService";
import type { MediaAlbum, MediaRoot } from "../services/media/mediaLibraryStore";

const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).toUpperCase().padStart(2, "0")).join(":");

describe("drop page texts", () => {
    it("codeText groups by three", () => {
        expect(codeText("123456")).toBe("123 456");
        expect(codeText("000042")).toBe("000 042");
    });

    it("fingerprintLines gives four lines of eight", () => {
        const lines = fingerprintLines(FP);
        expect(lines).toHaveLength(4);
        for (const line of lines) expect(line.split(":")).toHaveLength(8);
        expect(lines[0]).toBe("00:01:02:03:04:05:06:07");
        expect(lines[3]).toBe("18:19:1A:1B:1C:1D:1E:1F");
        expect(lines.join(":")).toBe(FP);
    });

    it("remainingText counts down and floors at zero", () => {
        expect(remainingText(600_000, 0)).toBe("10:00");
        expect(remainingText(61_000, 0)).toBe("1:01");
        expect(remainingText(5_500, 0)).toBe("0:06");
        expect(remainingText(1_000, 1_000)).toBe("0:00");
        expect(remainingText(1_000, 9_000)).toBe("0:00");
    });

    it("stopText has a text for every reason", () => {
        expect(DROP_STOP_REASONS).toContain("left_app");
        const seen = new Set<string>();
        for (const r of DROP_STOP_REASONS) {
            const text = stopText(r);
            expect(text, r).not.toBe("");
            expect(text, r).not.toContain("media.drop");
            seen.add(text);
        }
        expect(seen.size).toBe(DROP_STOP_REASONS.length);
    });

    it("refusedText has a text for every refused reason", () => {
        const reasons: DropRefusedReason[] = [...IMPORT_SKIP_REASONS, "name_invalid", "cut"];
        for (const r of reasons) {
            const text = refusedText(r);
            expect(text, r).not.toBe("");
            expect(text, r).not.toContain("media.");
        }
        expect(refusedText("not_media")).toBe(skipText("not_media"));
        expect(refusedText("cut")).toBe(t("media.drop.refused.cut"));
        expect(refusedText("name_invalid")).toBe(t("media.drop.refused.name_invalid"));
    });

    it("holdScreen turns the flag on only when it was off and gives back only that", async () => {
        const off = { isEnabled: vi.fn(async () => ({ enabled: false })), setEnabled: vi.fn(async () => ({})) };
        const release = await holdScreen(off);
        expect(off.setEnabled.mock.calls).toEqual([[{ enabled: true }]]);
        await release();
        await release();
        expect(off.setEnabled.mock.calls).toEqual([[{ enabled: true }], [{ enabled: false }]]);

        const on = { isEnabled: vi.fn(async () => ({ enabled: true })), setEnabled: vi.fn(async () => ({})) };
        const keep = await holdScreen(on);
        await keep();
        expect(on.setEnabled).not.toHaveBeenCalled();
    });
});

const NOW = "2026-01-01T00:00:00.000Z";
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
const OPENED: DropOpened = {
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
};

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 4; i++) await flush();
};

describe("drop screen lifetime", () => {
    let host: HTMLElement;

    beforeEach(() => {
        vi.stubGlobal("localStorage", {
            getItem: (k: string) => (k === "app_lang" ? "fr" : null),
            setItem: () => {},
            removeItem: () => {},
        });
        vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
        host = document.createElement("div");
        document.body.appendChild(host);
        drop.start.mockReset().mockResolvedValue(OPENED);
        drop.stop.mockClear();
        awake.setEnabled.mockClear();
    });

    afterEach(() => {
        host.remove();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("leaving the screen stops the page", async () => {
        const mediaImport = {
            targets: vi.fn(async () => [{ root: R, albums: [AA] }]),
            freeSpace: vi.fn(async () => null),
            albumAfterRescan: vi.fn(async () => null),
        };
        const env = {
            mediaImport,
            mediaLibrary: { rescanAll: vi.fn(async () => ({ roots: 1, albums: 1, failed: [] })) },
            eventBus: new EventBus(),
            router: { getRouteParams: () => new Map([["id", AA.id]]) },
        };
        const c = await mount(MediaDropComponent, host, { env, props: {} });
        await settle();
        host.querySelector<HTMLButtonElement>("#media-drop-open")!.click();
        await settle();
        expect(host.querySelector("#media-drop-code")!.textContent).toBe("123 456");
        expect(awake.setEnabled.mock.calls).toEqual([[{ enabled: true }]]);

        const order: string[] = [];
        drop.stop.mockImplementation(async () => {
            order.push("stop");
        });
        awake.setEnabled.mockImplementation(async (o: { enabled: boolean }) => {
            order.push(`screen ${o.enabled}`);
            return { enabled: o.enabled };
        });
        c.__owl__.app.destroy();
        await settle();
        expect(drop.stop).toHaveBeenCalledTimes(1);
        expect(order).toEqual(["stop", "screen false"]);
    });
});
