import { beforeEach, describe, expect, it, vi } from "vitest";

import { t } from "../i18n";
import { formatBytes } from "../utils/formatBytes";
import { albumIdOf } from "../services/media/mediaIds";
import {
    MediaImportService,
    progressText,
    skipText,
    targetOf,
    type TargetChoice,
} from "../services/media/mediaImportService";
import {
    IMPORT_SKIP_REASONS,
    type ImportProgress,
    type ImportResult,
    type ImportSource,
    type ImportTarget,
    type MediaImportPluginApi,
    type PendingShare,
} from "../plugins/mediaImportPlugin";
import type { ScanSummary } from "../services/media/mediaLibraryService";
import type { MediaAlbum, MediaRoot } from "../services/media/mediaLibraryStore";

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
const READ_ONLY: MediaRoot = { ...R, id: "saf-1111111111111111", uri: "content://com.example.docs/tree/RO", name: "RO", writable: false };
const PHONE: MediaRoot = { ...R, id: "phone", kind: "mediastore", uri: "mediastore:external", name: "Téléphone", writable: true };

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

const A10 = album("a10000000000000000000000", "10");
const A2 = album("a20000000000000000000000", "2");
const AA = album("aa0000000000000000000000", "Album A");

function result(over: Partial<ImportResult> = {}): ImportResult {
    return { importId: "x", relPath: "Album A", createdFolder: false, saved: [], skipped: [], cancelled: false, ...over };
}

/** A plugin whose importFiles answers `answer` after emitting `events`; listeners kept for the test. */
function fakePlugin(answer: () => Promise<ImportResult>, events: Omit<ImportProgress, "importId">[] = []) {
    const listeners: ((p: ImportProgress) => void)[] = [];
    const remove = vi.fn(async (): Promise<void> => {});
    const plugin = {
        pickFiles: vi.fn(async (): Promise<{ source: ImportSource | null }> => ({ source: null })),
        freeSpace: vi.fn(async (_o: { rootUri: string }): Promise<{ bytes: number | null }> => ({ bytes: 1024 })),
        importFiles: vi.fn(async (o: { importId: string; sourceId: string; indexes?: number[]; target: ImportTarget }) => {
            for (const e of events) for (const fn of listeners) fn({ ...e, importId: o.importId });
            for (const fn of listeners) fn({ ...events[0], importId: "another-import" });
            return { ...(await answer()), importId: o.importId };
        }),
        cancelImport: vi.fn(async (_o: { importId: string }): Promise<void> => {}),
        forgetSource: vi.fn(async (_o: { sourceId: string }): Promise<void> => {}),
        takePendingShare: vi.fn(async (): Promise<{ share: PendingShare | null }> => ({ share: null })),
        addListener: vi.fn(async (e: "importProgress" | "mediaShare", fn: (x: never) => void) => {
            if (e === "importProgress") listeners.push(fn as (p: ImportProgress) => void);
            return { remove };
        }),
    } satisfies MediaImportPluginApi;
    return { plugin, remove };
}

function fakeStore(roots: MediaRoot[], albums: MediaAlbum[]) {
    return {
        listRoots: vi.fn(async (): Promise<MediaRoot[]> => [...roots]),
        rootAlbums: vi.fn(async (id: string): Promise<MediaAlbum[]> => albums.filter((a) => a.rootId === id)),
        getAlbum: vi.fn(async (id: string): Promise<MediaAlbum | null> => albums.find((a) => a.id === id) ?? null),
    };
}

function fakeLibrary() {
    return { rescanAll: vi.fn(async (): Promise<ScanSummary> => ({ roots: 1, albums: 1, failed: [] })) };
}

const ALBUM_CHOICE: TargetChoice = { kind: "album", root: R, album: AA };

beforeEach(() => {
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => (k === "app_lang" ? "fr" : null),
        setItem: () => {},
        removeItem: () => {},
    });
});

describe("MediaImportService", () => {
    it("targets keep the writable folder roots only", async () => {
        const store = fakeStore([READ_ONLY, PHONE, R], [A10, AA, A2, album("b", "X", READ_ONLY.id)]);
        const svc = new MediaImportService(fakePlugin(async () => result()).plugin, fakeLibrary(), store);
        const targets = await svc.targets();
        expect(targets.map((x) => x.root.id)).toEqual([R.id]);
        expect(targets[0].albums.map((a) => a.relPath)).toEqual(["2", "10", "Album A"]);
        expect(store.rootAlbums).not.toHaveBeenCalledWith(READ_ONLY.id);
        expect(store.rootAlbums).not.toHaveBeenCalledWith(PHONE.id);
    });

    it("targetOf maps an album and a new album", () => {
        expect(targetOf(ALBUM_CHOICE)).toEqual({ rootUri: R.uri, relPath: "Album A" });
        expect(targetOf({ kind: "album", root: R, album: album("r", "") })).toEqual({ rootUri: R.uri, relPath: "" });
        expect(targetOf({ kind: "new", root: R, name: "Album B" })).toEqual({ rootUri: R.uri, newAlbum: "Album B" });
    });

    it("pick answers the source and freeSpace the bytes of the root's volume", async () => {
        const { plugin } = fakePlugin(async () => result());
        const source: ImportSource = { sourceId: "pick-0123456789abcdef", files: [{ index: 0, name: "01 Intro.mp3", size: 3, mime: "audio/mpeg" }] };
        plugin.pickFiles.mockResolvedValueOnce({ source });
        plugin.freeSpace.mockResolvedValueOnce({ bytes: null });
        const svc = new MediaImportService(plugin, fakeLibrary(), fakeStore([R], []));
        expect(await svc.pick()).toEqual(source);
        expect(await svc.pick()).toBeNull();
        expect(await svc.freeSpace(R)).toBeNull();
        expect(plugin.freeSpace).toHaveBeenCalledWith({ rootUri: R.uri });
    });

    it("run rescans after a saved file and finds the album", async () => {
        const id = await albumIdOf(R.id, "Album A");
        const indexed = album(id, "Album A");
        const store = fakeStore([R], []);
        const library = fakeLibrary();
        library.rescanAll.mockImplementation(async () => {
            store.getAlbum.mockImplementation(async (x: string) => (x === id ? indexed : null));
            return { roots: 1, albums: 1, failed: [] };
        });
        const saved = [{ index: 0, name: "01 Intro.mp3", savedAs: "01 Intro.mp3", size: 3 }];
        const event = { index: 0, count: 1, name: "01 Intro.mp3", bytes: 3, size: 3, doneBytes: 3, batchBytes: 3 };
        const { plugin, remove } = fakePlugin(async () => result({ saved }), [event]);
        const svc = new MediaImportService(plugin, library, store);
        const seen: ImportProgress[] = [];
        const out = await svc.run("pick-0123456789abcdef", { kind: "new", root: R, name: "Album A" }, (p) => seen.push(p));
        const call = plugin.importFiles.mock.calls[0][0];
        expect(call.sourceId).toBe("pick-0123456789abcdef");
        expect(call.target).toEqual({ rootUri: R.uri, newAlbum: "Album A" });
        expect(call.indexes).toBeUndefined();
        expect(seen).toEqual([{ ...event, importId: call.importId }]);
        expect(remove).toHaveBeenCalledTimes(1);
        expect(library.rescanAll).toHaveBeenCalledTimes(1);
        expect(out.albumId).toBe(id);
        expect(out.result.saved).toEqual(saved);
    });

    it("run answers no album when the saved album is not indexed", async () => {
        const saved = [{ index: 0, name: "a.mp3", savedAs: "a.mp3", size: 3 }];
        const library = fakeLibrary();
        const svc = new MediaImportService(fakePlugin(async () => result({ saved })).plugin, library, fakeStore([R], []));
        expect((await svc.run("s", ALBUM_CHOICE, () => {})).albumId).toBeNull();
        expect(library.rescanAll).toHaveBeenCalledTimes(1);
    });

    it("run does not rescan when nothing was saved", async () => {
        const skipped = [{ index: 0, name: "a.txt", reason: "not_media" as const }];
        const library = fakeLibrary();
        const svc = new MediaImportService(fakePlugin(async () => result({ skipped })).plugin, library, fakeStore([R], [AA]));
        const out = await svc.run("s", ALBUM_CHOICE, () => {});
        expect(library.rescanAll).not.toHaveBeenCalled();
        expect(out.albumId).toBeNull();
        expect(out.result.skipped).toEqual(skipped);
    });

    it("a failed rescan still answers the result", async () => {
        const saved = [{ index: 0, name: "a.mp3", savedAs: "a.mp3", size: 3 }];
        const library = fakeLibrary();
        library.rescanAll.mockRejectedValue(new Error("x"));
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const svc = new MediaImportService(fakePlugin(async () => result({ saved })).plugin, library, fakeStore([R], []));
        const out = await svc.run("s", ALBUM_CHOICE, () => {});
        expect(out.result.saved).toEqual(saved);
        expect(out.albumId).toBeNull();
    });

    it("a rejection keeps its code", async () => {
        const { plugin, remove } = fakePlugin(() => Promise.reject(Object.assign(new Error("x"), { code: "uri_not_allowed" })));
        const svc = new MediaImportService(plugin, fakeLibrary(), fakeStore([R], [AA]));
        await expect(svc.run("s", ALBUM_CHOICE, () => {})).rejects.toMatchObject({ code: "uri_not_allowed" });
        expect(remove).toHaveBeenCalledTimes(1);
        const bare = fakePlugin(() => Promise.reject(new Error("x"))).plugin;
        await expect(new MediaImportService(bare, fakeLibrary(), fakeStore([R], [])).run("s", ALBUM_CHOICE, () => {}))
            .rejects.toMatchObject({ code: "failed" });
    });

    it("takeShare answers the plugin's pending share and keeps a rejection's code", async () => {
        const { plugin } = fakePlugin(() => Promise.resolve(result()));
        const svc = new MediaImportService(plugin, fakeLibrary(), fakeStore([R], []));
        expect(await svc.takeShare()).toBeNull();
        const share: PendingShare = { sourceId: "share-0123456789abcdef", files: [], dropped: 2 };
        plugin.takePendingShare.mockResolvedValueOnce({ share });
        expect(await svc.takeShare()).toEqual(share);
        plugin.takePendingShare.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "failed" }));
        await expect(svc.takeShare()).rejects.toMatchObject({ code: "failed" });
    });

    it("cancel cancels the running import only", async () => {
        let finish: (r: ImportResult) => void = () => {};
        const { plugin } = fakePlugin(() => new Promise<ImportResult>((r) => (finish = r)));
        const svc = new MediaImportService(plugin, fakeLibrary(), fakeStore([R], []));
        await svc.cancel();
        expect(plugin.cancelImport).not.toHaveBeenCalled();
        const running = svc.run("s", ALBUM_CHOICE, () => {});
        await vi.waitFor(() => expect(plugin.importFiles).toHaveBeenCalled());
        await svc.cancel();
        const importId = plugin.importFiles.mock.calls[0][0].importId;
        expect(plugin.cancelImport).toHaveBeenCalledWith({ importId });
        finish(result({ cancelled: true }));
        expect((await running).result.cancelled).toBe(true);
        await svc.cancel();
        expect(plugin.cancelImport).toHaveBeenCalledTimes(1);
    });

    it("forget forgets the source", async () => {
        const { plugin } = fakePlugin(async () => result());
        await new MediaImportService(plugin, fakeLibrary(), fakeStore([R], [])).forget("pick-0123456789abcdef");
        expect(plugin.forgetSource).toHaveBeenCalledWith({ sourceId: "pick-0123456789abcdef" });
    });
});

describe("import texts", () => {
    it("skipText has a text for every reason", () => {
        const texts = IMPORT_SKIP_REASONS.map((r) => skipText(r));
        expect(texts.every((x) => x !== "" && !x.startsWith("media."))).toBe(true);
        expect(new Set(texts).size).toBe(IMPORT_SKIP_REASONS.length);
        expect(skipText("not_media")).toBe("n'est ni audio ni vidéo");
    });

    it("progressText uses formatBytes", () => {
        const p: ImportProgress = {
            importId: "x", index: 1, count: 3, name: "01 Intro.mp3",
            bytes: 524_288, size: 1_048_576, doneBytes: 600_000, batchBytes: 3_000_000,
        };
        expect(progressText(p, "fr")).toBe(t("media.import.progress", {
            index: 2, count: 3, name: "01 Intro.mp3", done: formatBytes(524_288, "fr"), size: formatBytes(1_048_576, "fr"),
        }));
        expect(progressText({ ...p, size: null }, "fr")).toContain("—");
    });
});
