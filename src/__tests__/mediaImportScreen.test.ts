// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The suite's Owl stub renders nothing: this file mounts the import screen on the real Owl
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
import { MediaImportComponent } from "../components/media/import/media_import_component";
import { Events } from "../constants/events";
import { t } from "../i18n";
import { formatBytes } from "../utils/formatBytes";
import { albumIdOf } from "../services/media/mediaIds";
import { MediaImportService, progressText, skipText, validFolderName } from "../services/media/mediaImportService";
import type {
    ImportProgress,
    ImportResult,
    ImportSource,
    ImportTarget,
    MediaImportPluginApi,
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
const S: MediaRoot = { ...R, id: "saf-fedcba9876543210", uri: "content://com.example.docs/tree/S", name: "S" };
const READ_ONLY: MediaRoot = { ...R, id: "saf-1111111111111111", uri: "content://com.example.docs/tree/RO", writable: false };

function album(id: string, relPath: string, rootId = R.id): MediaAlbum {
    return {
        id,
        rootId,
        relPath,
        name: relPath.split("/").pop() || "R",
        trackCount: 1,
        audioCount: 1,
        videoCount: 0,
        durationMs: 0,
        artist: null,
        coverUri: null,
        signature: "s",
        searchText: relPath.toLowerCase(),
        updatedAt: NOW,
    };
}

const AA = album("aa0000000000000000000000", "Album A");
const ROOT_ALBUM = album("r00000000000000000000000", "");
const NESTED = album("ab0000000000000000000000", "Album A/CD 2");

const SOURCE: ImportSource = {
    sourceId: "pick-0123456789abcdef",
    files: [
        { index: 0, name: "01 Intro.mp3", size: 1_048_576, mime: "audio/mpeg" },
        { index: 1, name: "clip.mp4", size: 2_097_152, mime: "video/mp4" },
    ],
};

function result(over: Partial<ImportResult> = {}): ImportResult {
    return { importId: "x", relPath: "Album A", createdFolder: false, saved: [], skipped: [], cancelled: false, ...over };
}

/** A plugin whose importFiles waits until the test calls finish(); emit() sends a progress event. */
function fakePlugin() {
    const listeners: ((p: ImportProgress) => void)[] = [];
    let finish: (r: ImportResult) => void = () => {};
    let fail: (e: unknown) => void = () => {};
    let importId = "";
    const plugin = {
        pickFiles: vi.fn(async (): Promise<{ source: ImportSource | null }> => ({ source: SOURCE })),
        freeSpace: vi.fn(async (_o: { rootUri: string }): Promise<{ bytes: number | null }> => ({ bytes: 5_368_709_120 })),
        importFiles: vi.fn((o: { importId: string; sourceId: string; indexes?: number[]; target: ImportTarget }) => {
            importId = o.importId;
            return new Promise<ImportResult>((res, rej) => {
                finish = (r) => res({ ...r, importId: o.importId });
                fail = rej;
            });
        }),
        cancelImport: vi.fn(async (_o: { importId: string }): Promise<void> => {}),
        forgetSource: vi.fn(async (_o: { sourceId: string }): Promise<void> => {}),
        takePendingShare: vi.fn(async (): Promise<{ share: PendingShare | null }> => ({ share: null })),
        addListener: vi.fn(async (e: "importProgress" | "mediaShare", fn: (x: never) => void) => {
            if (e === "importProgress") listeners.push(fn as (p: ImportProgress) => void);
            return { remove: async () => {} };
        }),
    } satisfies MediaImportPluginApi;
    const emit = (p: Omit<ImportProgress, "importId">): void => {
        for (const fn of listeners) fn({ ...p, importId });
    };
    return { plugin, emit, finish: (r: ImportResult) => finish(r), fail: (e: unknown) => fail(e) };
}

type FakePlugin = ReturnType<typeof fakePlugin>;

function fakeStore(roots: MediaRoot[], albums: MediaAlbum[]) {
    return {
        listRoots: vi.fn(async (): Promise<MediaRoot[]> => [...roots]),
        rootAlbums: vi.fn(async (id: string): Promise<MediaAlbum[]> => albums.filter((a) => a.rootId === id)),
        getAlbum: vi.fn(async (id: string): Promise<MediaAlbum | null> => albums.find((a) => a.id === id) ?? null),
    };
}

function fakeLibrary() {
    const subscribers: ((s: ScanState) => void)[] = [];
    return {
        state: vi.fn((): ScanState => IDLE),
        subscribe: vi.fn((fn: (s: ScanState) => void) => {
            subscribers.push(fn);
            return () => {};
        }),
        rescanAll: vi.fn(async (): Promise<ScanSummary> => ({ roots: 1, albums: 1, failed: [] })),
        push: (s: ScanState) => {
            for (const fn of subscribers) fn(s);
        },
    };
}

let host: HTMLElement;
let app: { destroy(): void } | null;
let navigations: string[];
let routeId: string | null;

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 4; i++) await flush();
};

const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

async function mountScreen(fp: FakePlugin, roots: MediaRoot[], albums: MediaAlbum[], library = fakeLibrary()) {
    const store = fakeStore(roots, albums);
    const service = new MediaImportService(fp.plugin, library, store);
    const eventBus = new EventBus();
    eventBus.addEventListener(Events.ROUTER_NAVIGATION, (e: Event) => {
        if (e instanceof CustomEvent) navigations.push(String(e.detail.url));
    });
    const router = {
        getRouteParams: (_path: string) => new Map(routeId === null ? [] : [["id", routeId]]),
    };
    const env = { mediaImport: service, mediaLibrary: library, eventBus, router };
    const c = await mount(MediaImportComponent, host, { env, props: {} });
    app = { destroy: () => c.__owl__.app.destroy() };
    await settle();
    return { store, library, service };
}

async function choose(selector: string, value: string): Promise<void> {
    const select = $<HTMLSelectElement>(selector)!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
}

async function type(selector: string, value: string): Promise<void> {
    const input = $<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
}

async function pickFiles(): Promise<void> {
    $<HTMLButtonElement>("#media-import-pick")!.click();
    await settle();
}

const startButton = () => $<HTMLButtonElement>("#media-import-start")!;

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
    routeId = null;
});

afterEach(() => {
    app?.destroy();
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("validFolderName mirrors ImportNames.folderName", () => {
    it("refuses rather than changes", () => {
        for (const raw of ["", "  ", ".hidden", ".", "..", "a/b", "Mozart:Requiem", "x".repeat(241), "音".repeat(100), "a\u0007b", "a\uD800b"]) {
            expect(validFolderName(raw), JSON.stringify(raw)).toBeNull();
        }
        expect(validFolderName("x".repeat(240))).toBe("x".repeat(240));
        expect(validFolderName("音".repeat(80))).toBe("音".repeat(80));
        expect(validFolderName(" Album A ")).toBe("Album A");
        expect(validFolderName("é")).toBe("é");
    });
});

describe("media import screen", () => {
    it("no writable folder shows the way to add one", async () => {
        const fp = fakePlugin();
        await mountScreen(fp, [READ_ONLY], [album("b", "X", READ_ONLY.id)]);
        expect($("#media-import-no-target")!.textContent).toBe(t("media.import.no_target"));
        expect($("#media-import-pick")).toBeNull();
        $<HTMLButtonElement>("#media-import-open-roots")!.click();
        expect(navigations).toEqual(["/options/media"]);
    });

    it("off Android says so and calls nothing", async () => {
        vi.spyOn(Capacitor, "getPlatform").mockReturnValue("web");
        const fp = fakePlugin();
        const { store } = await mountScreen(fp, [R], [AA]);
        expect(host.textContent).toContain(t("media.android_only"));
        expect($("#media-import-intro")).toBeNull();
        expect(store.listRoots).not.toHaveBeenCalled();
    });

    it("the screen says what « Copie interne » copies, with or without a target", async () => {
        const fp = fakePlugin();
        await mountScreen(fp, [READ_ONLY], [album("b", "X", READ_ONLY.id)]);
        expect($("#media-import-intro")!.textContent).toBe(t("media.import.explain"));
        app?.destroy();
        app = null;
        host.innerHTML = "";
        await mountScreen(fakePlugin(), [R], [AA]);
        expect($("#media-import-intro")!.textContent).toBe(t("media.import.explain"));
    });

    it("start stays disabled until files and an album are chosen", async () => {
        const fp = fakePlugin();
        await mountScreen(fp, [R, S], [ROOT_ALBUM, NESTED, AA, album("s1", "Films", S.id)]);
        expect(startButton().disabled).toBe(true);
        expect($("#media-target-album")).toBeNull();
        await pickFiles();
        expect($("#media-import-total")!.textContent).toBe(t("media.import.files_other", { count: 2, size: formatBytes(3_145_728, "fr") }));
        const rows = [...host.querySelectorAll("#media-import-files li")].map((li) => li.textContent);
        expect(rows).toEqual([`🎵01 Intro.mp3${formatBytes(1_048_576, "fr")}`, `🎬clip.mp4${formatBytes(2_097_152, "fr")}`]);
        expect(startButton().disabled).toBe(true);
        $<HTMLInputElement>("#media-target-root-0")!.click();
        await settle();
        expect(fp.plugin.freeSpace).toHaveBeenLastCalledWith({ rootUri: R.uri });
        expect($("#media-target-free")!.textContent).toBe(t("media.target.free", { size: formatBytes(5_368_709_120, "fr") }));
        const labels = [...host.querySelectorAll("#media-target-album option")].map((o) => o.textContent);
        expect(labels).toEqual(["—", t("media.target.root_album"), "Album A", "Album A › CD 2", t("media.target.new")]);
        expect($("#media-target-new")!.tagName).toBe("OPTION");
        expect(startButton().disabled).toBe(true);
        await choose("#media-target-album", AA.id);
        expect(startButton().disabled).toBe(false);
        fp.plugin.freeSpace.mockResolvedValueOnce({ bytes: null });
        $<HTMLInputElement>("#media-target-root-1")!.click();
        await settle();
        expect(startButton().disabled).toBe(true);
        expect($("#media-target-free")!.textContent).toBe(t("media.target.free_unknown"));
    });

    it("a new album name the native side would refuse is said before starting", async () => {
        const fp = fakePlugin();
        await mountScreen(fp, [R], [AA]);
        await pickFiles();
        expect($<HTMLInputElement>("#media-target-root-0")!.checked).toBe(true);
        await choose("#media-target-album", "new");
        expect($("#media-target-new-invalid")).toBeNull();
        for (const bad of ["Mozart:Requiem", ".hidden", "音".repeat(100)]) {
            await type("#media-target-new-name", bad);
            expect($("#media-target-new-invalid")!.textContent).toBe(t("media.target.new_invalid"));
            expect($("#media-target-new-name")!.getAttribute("aria-invalid")).toBe("true");
            expect(startButton().disabled).toBe(true);
        }
        await type("#media-target-new-name", " Album B ");
        expect($("#media-target-new-invalid")).toBeNull();
        expect(startButton().disabled).toBe(false);
        startButton().click();
        await settle();
        expect(fp.plugin.importFiles.mock.calls[0][0].target).toEqual({ rootUri: R.uri, newAlbum: "Album B" });
    });

    it("a root without albums offers a new album at once", async () => {
        const fp = fakePlugin();
        await mountScreen(fp, [R], []);
        await pickFiles();
        expect($<HTMLInputElement>("#media-target-new-name")).not.toBeNull();
        expect(startButton().disabled).toBe(true);
    });

    it("progress, cancel and result are shown", async () => {
        const fp = fakePlugin();
        const id = await albumIdOf(R.id, "Album A");
        const indexed = album(id, "Album A");
        const library = fakeLibrary();
        const { store } = await mountScreen(fp, [R], [AA], library);
        await pickFiles();
        await choose("#media-target-album", AA.id);
        startButton().click();
        await settle();
        expect(fp.plugin.importFiles).toHaveBeenCalledTimes(1);
        expect(fp.plugin.importFiles.mock.calls[0][0]).toMatchObject({ sourceId: SOURCE.sourceId, target: { rootUri: R.uri, relPath: "Album A" } });
        expect($("#media-import-start")).toBeNull();
        expect($("#media-import-pick")).toBeNull();
        const event = { index: 0, count: 2, name: "01 Intro.mp3", bytes: 524_288, size: 1_048_576, doneBytes: 786_432, batchBytes: 3_145_728 };
        fp.emit(event);
        await settle();
        const bar = $("#media-import-progress")!;
        expect(bar.getAttribute("value")).toBe("25");
        expect(bar.getAttribute("aria-valuenow")).toBe("25");
        const text = $("#media-import-progress-text")!;
        expect(text.getAttribute("aria-live")).toBe("polite");
        expect(text.textContent).toBe(progressText({ ...event, importId: "" }, "fr"));
        library.push({ ...IDLE, phase: "listing", rootName: "R", folders: 2, files: 5 });
        await settle();
        expect(host.textContent).toContain(t("media.scan.listing", { folders: 2, files: 5 }));
        library.push(IDLE);
        $<HTMLButtonElement>("#media-import-cancel")!.click();
        await settle();
        expect(fp.plugin.cancelImport).toHaveBeenCalledWith({ importId: fp.plugin.importFiles.mock.calls[0][0].importId });
        expect($<HTMLButtonElement>("#media-import-cancel")!.disabled).toBe(true);
        store.getAlbum.mockImplementation(async (x: string) => (x === id ? indexed : null));
        fp.finish(result({
            saved: [{ index: 0, name: "01 Intro.mp3", savedAs: "01 Intro (2).mp3", size: 1_048_576 }],
            skipped: [{ index: 1, name: "clip.mp4", reason: "cancelled" }],
        }));
        await settle();
        const heading = $("#media-import-result h2")!;
        expect(heading.textContent).toBe(t("media.import.done", { saved: 1, skipped: 1 }));
        expect(document.activeElement).toBe(heading);
        expect([...host.querySelectorAll("#media-import-result li")].map((li) => li.textContent))
            .toEqual([`clip.mp4 — ${skipText("cancelled")}`]);
        expect(library.rescanAll).toHaveBeenCalledTimes(1);
        $<HTMLButtonElement>("#media-import-open-album")!.click();
        expect(navigations).toEqual([`/media/album/${id}`]);
        expect($("#media-import-pick")).not.toBeNull();
        expect($("#media-import-files")).toBeNull();
    });

    it("a cancelled copy says so, without an album to open when nothing was saved", async () => {
        const fp = fakePlugin();
        const library = fakeLibrary();
        await mountScreen(fp, [R], [AA], library);
        await pickFiles();
        await choose("#media-target-album", AA.id);
        startButton().click();
        await settle();
        fp.finish(result({ cancelled: true, skipped: [{ index: 0, name: "01 Intro.mp3", reason: "cancelled" }] }));
        await settle();
        expect($("#media-import-result h2")!.textContent).toBe(t("media.import.cancelled"));
        expect($("#media-import-open-album")).toBeNull();
        expect(library.rescanAll).not.toHaveBeenCalled();
    });

    it("a rejection returns to the choice and says why", async () => {
        const fp = fakePlugin();
        await mountScreen(fp, [R], [AA]);
        await pickFiles();
        await choose("#media-target-album", AA.id);
        startButton().click();
        await settle();
        fp.fail(Object.assign(new Error("x"), { code: "denied" }));
        await settle();
        expect($("#media-import-error")!.textContent).toBe(t("media.roots.error.denied"));
        expect(startButton().disabled).toBe(false);
        expect($("#media-import-files")).not.toBeNull();
    });

    it("a missing picker is said", async () => {
        const fp = fakePlugin();
        fp.plugin.pickFiles.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "no_picker" }));
        await mountScreen(fp, [R], [AA]);
        await pickFiles();
        expect($("#media-import-error")!.textContent).toBe(t("media.import.no_picker"));
    });

    it("leaving the screen during a copy cancels it and forgets the source", async () => {
        const fp = fakePlugin();
        await mountScreen(fp, [R], [AA]);
        await pickFiles();
        await choose("#media-target-album", AA.id);
        startButton().click();
        await settle();
        app?.destroy();
        app = null;
        await settle();
        expect(fp.plugin.cancelImport).toHaveBeenCalledTimes(1);
        expect(fp.plugin.forgetSource).toHaveBeenCalledWith({ sourceId: SOURCE.sourceId });
        fp.finish(result({ cancelled: true }));
        await settle();
        expect(navigations).toEqual([]);
    });

    it("the album route preselects that album and locks the choice", async () => {
        routeId = AA.id;
        const fp = fakePlugin();
        await mountScreen(fp, [R, S], [ROOT_ALBUM, AA, album("s1", "Films", S.id)]);
        const select = $<HTMLSelectElement>("#media-target-album")!;
        expect(select.disabled).toBe(true);
        expect(select.value).toBe(AA.id);
        expect([...select.options].map((o) => o.textContent)).toEqual(["—", "Album A"]);
        expect($<HTMLInputElement>("#media-target-root-0")!.checked).toBe(true);
        expect($<HTMLInputElement>("#media-target-root-0")!.disabled).toBe(true);
        expect($<HTMLInputElement>("#media-target-root-1")!.disabled).toBe(true);
        expect(fp.plugin.freeSpace).toHaveBeenCalledWith({ rootUri: R.uri });
        expect(startButton().disabled).toBe(true);
        await pickFiles();
        expect(startButton().disabled).toBe(false);
        startButton().click();
        await settle();
        expect(fp.plugin.importFiles.mock.calls[0][0].target).toEqual({ rootUri: R.uri, relPath: "Album A" });
    });
});

describe("import screen styles", () => {
    it("targets are 48 px", () => {
        const here = dirname(fileURLToPath(import.meta.url));
        for (const [dir, file] of [["import", "media_import_component.scss"], ["target", "media_target_component.scss"]]) {
            const scss = readFileSync(resolve(here, "..", "components", "media", dir, file), "utf-8");
            expect(scss).toMatch(/min-height:\s*48px/);
        }
    });
});
