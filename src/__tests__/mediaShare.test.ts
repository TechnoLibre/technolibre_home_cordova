// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the import screen on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static props = ["*"];
        static template = xml`<h1 class="heading-stub" t-esc="props.title"/>`;
    }
    return { HeadingComponent };
});

import { EventBus, mount } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";
import { MediaImportComponent } from "../components/media/import/media_import_component";
import { t } from "../i18n";
import { MediaImportService } from "../services/media/mediaImportService";
import { SHARE_ROUTE, droppedText, receiveMediaShare, watchMediaShares } from "../services/media/mediaShare";
import type {
    ImportResult,
    ImportTarget,
    MediaImportPluginApi,
    MediaShareEvent,
    PendingShare,
} from "../plugins/mediaImportPlugin";
import type { ScanState, ScanSummary } from "../services/media/mediaLibraryService";
import type { MediaAlbum, MediaRoot } from "../services/media/mediaLibraryStore";

const NOW = "2026-01-01T00:00:00.000Z";
const IDLE: ScanState = { phase: "idle", rootName: null, folders: 0, files: 0, tagsDone: 0, tagsTotal: 0 };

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

const FIRST: PendingShare = {
    sourceId: "share-0123456789abcdef",
    files: [{ index: 0, name: "01 Intro.mp3", size: 1_048_576, mime: "audio/mpeg" }],
    dropped: 0,
};
const SECOND: PendingShare = {
    sourceId: "share-fedcba9876543210",
    files: [
        { index: 0, name: "02 Song.ogg", size: 2_048, mime: "audio/ogg" },
        { index: 1, name: "clip.mp4", size: 4_096, mime: "video/mp4" },
    ],
    dropped: 0,
};

/** A plugin whose takePendingShare hands out `shares` in turn, then null; finish() ends the copy under way. */
function fakePlugin(shares: (PendingShare | null)[]) {
    const queue = [...shares];
    let finish: (r: ImportResult) => void = () => {};
    const plugin = {
        pickFiles: vi.fn(async () => ({ source: null })),
        freeSpace: vi.fn(async (_o: { rootUri: string }): Promise<{ bytes: number | null }> => ({ bytes: 5_368_709_120 })),
        importFiles: vi.fn(
            (o: { importId: string; sourceId: string; indexes?: number[]; target: ImportTarget }) =>
                new Promise<ImportResult>((res) => {
                    finish = (r) => res({ ...r, importId: o.importId });
                }),
        ),
        cancelImport: vi.fn(async (_o: { importId: string }): Promise<void> => {}),
        forgetSource: vi.fn(async (_o: { sourceId: string }): Promise<void> => {}),
        takePendingShare: vi.fn(async (): Promise<{ share: PendingShare | null }> => ({ share: queue.shift() ?? null })),
        addListener: vi.fn(async (_e: "importProgress" | "mediaShare", _fn: (x: never) => void) => ({
            remove: async () => {},
        })),
    } satisfies MediaImportPluginApi;
    return Object.assign(plugin, { finish: (r: ImportResult) => finish(r) });
}

function fakeLibrary() {
    return {
        state: vi.fn((): ScanState => IDLE),
        subscribe: vi.fn((_fn: (s: ScanState) => void) => () => {}),
        rescanAll: vi.fn(async (): Promise<ScanSummary> => ({ roots: 1, albums: 1, failed: [] })),
    };
}

let host: HTMLElement;
let app: { destroy(): void } | null;

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 4; i++) await flush();
};
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const fileNames = () => [...host.querySelectorAll("#media-import-files .media-import__name")].map((e) => e.textContent);

async function mountShareScreen(plugin: ReturnType<typeof fakePlugin>) {
    window.history.pushState({}, "", SHARE_ROUTE);
    const store = {
        listRoots: vi.fn(async (): Promise<MediaRoot[]> => [R]),
        rootAlbums: vi.fn(async (_id: string): Promise<MediaAlbum[]> => [AA]),
        getAlbum: vi.fn(async (_id: string): Promise<MediaAlbum | null> => null),
    };
    const library = fakeLibrary();
    const service = new MediaImportService(plugin, library, store);
    const router = { getRouteParams: (_path: string) => new Map<string, string>() };
    const env = { mediaImport: service, mediaLibrary: library, eventBus: new EventBus(), router };
    const c = await mount(MediaImportComponent, host, { env, props: {} });
    app = { destroy: () => c.__owl__.app.destroy() };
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
});

afterEach(() => {
    app?.destroy();
    app = null;
    host.remove();
    window.history.pushState({}, "", "/");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const EVENT: MediaShareEvent = { sourceId: FIRST.sourceId, count: 1, dropped: 0 };

describe("media share", () => {
    it("a share opens the import screen in share mode", async () => {
        const navigate = vi.fn();
        receiveMediaShare(EVENT, { navigate, currentPath: () => "/notes" });
        expect(navigate).toHaveBeenCalledWith(SHARE_ROUTE);
        expect(SHARE_ROUTE).toBe("/media/import/share");

        const plugin = fakePlugin([FIRST]);
        await mountShareScreen(plugin);
        expect(plugin.takePendingShare).toHaveBeenCalledTimes(1);
        expect(plugin.pickFiles).not.toHaveBeenCalled();
        expect($("#media-import-pick")).toBeNull();
        expect($(".heading-stub")!.textContent).toBe(t("media.share.title"));
        expect($("#media-import-intro")).toBeNull();
        expect(fileNames()).toEqual(["01 Intro.mp3"]);
        expect($("#media-share-notice")).toBeNull();
        expect($("#media-target-album")).not.toBeNull();
    });

    it("a share on the share screen reloads it instead of stacking", async () => {
        const plugin = fakePlugin([FIRST, SECOND]);
        await mountShareScreen(plugin);
        expect(fileNames()).toEqual(["01 Intro.mp3"]);
        const navigate = vi.fn();
        receiveMediaShare({ sourceId: SECOND.sourceId, count: 2, dropped: 0 }, {
            navigate,
            currentPath: () => `${SHARE_ROUTE}/`,
        });
        await settle();
        expect(navigate).not.toHaveBeenCalled();
        expect(plugin.takePendingShare).toHaveBeenCalledTimes(2);
        expect(fileNames()).toEqual(["02 Song.ogg", "clip.mp4"]);
        expect(plugin.forgetSource).toHaveBeenCalledWith({ sourceId: FIRST.sourceId });
        app?.destroy();
        app = null;
        await settle();
        expect(plugin.forgetSource).toHaveBeenLastCalledWith({ sourceId: SECOND.sourceId });
        // the screen gone, a share navigates again
        receiveMediaShare(EVENT, { navigate, currentPath: () => SHARE_ROUTE });
        expect(navigate).toHaveBeenCalledWith(SHARE_ROUTE);
    });

    it("dropped files are said", async () => {
        expect(droppedText(0)).toBe("");
        expect(droppedText(3)).toBe(t("media.share.dropped", { count: 3 }));
        const plugin = fakePlugin([{ ...FIRST, dropped: 3 }]);
        await mountShareScreen(plugin);
        expect($("#media-share-dropped")!.textContent).toBe(t("media.share.dropped", { count: 3 }));
    });

    it("a share no longer pending is said, and so is one without a file", async () => {
        const gone = fakePlugin([]);
        await mountShareScreen(gone);
        expect($("#media-share-notice")!.textContent).toBe(t("media.share.expired"));
        expect($("#media-import-files")).toBeNull();
        expect($("#media-import-start")).toBeNull();
        app?.destroy();
        app = null;

        const empty = fakePlugin([{ ...FIRST, files: [] }]);
        await mountShareScreen(empty);
        expect($("#media-share-notice")!.textContent).toBe(t("media.share.refused"));
        expect(empty.forgetSource).toHaveBeenCalledWith({ sourceId: FIRST.sourceId });
    });

    it("a share during a copy is loaded once the copy ends", async () => {
        const plugin = fakePlugin([FIRST, SECOND]);
        await mountShareScreen(plugin);
        const album = $<HTMLSelectElement>("#media-target-album")!;
        album.value = AA.id;
        album.dispatchEvent(new Event("change", { bubbles: true }));
        await settle();
        $<HTMLButtonElement>("#media-import-start")!.click();
        await settle();
        expect(plugin.importFiles.mock.calls[0][0].sourceId).toBe(FIRST.sourceId);
        receiveMediaShare({ sourceId: SECOND.sourceId, count: 2, dropped: 0 }, { navigate: vi.fn(), currentPath: () => SHARE_ROUTE });
        await settle();
        expect(plugin.takePendingShare).toHaveBeenCalledTimes(1);
        expect($("#media-import-progress")).not.toBeNull();
        plugin.finish({ importId: "", relPath: "Album A", createdFolder: false, saved: [], skipped: [], cancelled: false });
        await settle();
        expect(plugin.takePendingShare).toHaveBeenCalledTimes(2);
        expect(fileNames()).toEqual(["02 Song.ogg", "clip.mp4"]);
    });

    it("one watcher at a time, removed by its own handle only", () => {
        const a = vi.fn();
        const b = vi.fn();
        const stopA = watchMediaShares(a);
        const stopB = watchMediaShares(b);
        stopA();
        const navigate = vi.fn();
        receiveMediaShare(EVENT, { navigate, currentPath: () => SHARE_ROUTE });
        expect(b).toHaveBeenCalledTimes(1);
        expect(a).not.toHaveBeenCalled();
        expect(navigate).not.toHaveBeenCalled();
        stopB();
    });
});
