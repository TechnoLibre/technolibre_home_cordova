// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the picker on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));

import { EventBus, mount } from "@odoo/owl";
import { DeckAlbumPickerComponent } from "../components/options/streamdeck/keys/deck_album_picker_component";
import { t } from "../i18n";
import type { MediaAlbum, MediaRoot } from "../services/media/mediaLibraryStore";
import { albumMatches } from "../services/media/mediaIndex";
import type { DeckAlbumRef } from "../services/streamdeck/deckLayout";
import { declsOf, sheet } from "./themeSheets";

const AT = "2026-01-02T03:04:05.000Z";

function root(id: string, name: string): MediaRoot {
    return { id, kind: "saf", uri: `content://com.example.docs/tree/${name}`, name, writable: true, addedAt: AT, scannedAt: AT, scanError: null };
}

const ROOT = root("saf-0123456789abcdef", "Musique");
const OTHER = root("saf-fedcba9876543210", "Histoires");

function album(id: string, relPath: string, name: string, over: Partial<MediaAlbum> = {}): MediaAlbum {
    return {
        id, rootId: ROOT.id, relPath, name, trackCount: 1, audioCount: 1, videoCount: 0, durationMs: 0,
        artist: null, coverUri: null, signature: "s", searchText: `${name} ${relPath}`.toLowerCase(), updatedAt: AT, ...over,
    };
}

/** An invented 280-unit accented path: within the media tag's 300-unit bound, over 512 bytes once encoded. */
const LONG_PATH = "Enfants/" + "é".repeat(272);

const ALBUMS = [
    album("a1", "Enfants/Comptines", "Comptines", { coverUri: "file:///covers/a1.jpg" }),
    album("a2", "Contes", "Contes", { rootId: OTHER.id }),
    album("a3", LONG_PATH, "Berceuses"),
    album("a4", "Rondes", "Rondes"),
];

let host: HTMLElement;
let app: { destroy(): void } | null = null;
let onChoose: ReturnType<typeof vi.fn<(ref: DeckAlbumRef) => void>>;
let onClose: ReturnType<typeof vi.fn<() => void>>;
let back: ReturnType<typeof vi.spyOn>;

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 3; i++) await flush();
};

async function mountPicker(albums: MediaAlbum[] = ALBUMS): Promise<void> {
    const env = {
        eventBus: new EventBus(),
        mediaLibraryStore: { listRoots: async (): Promise<MediaRoot[]> => [ROOT, OTHER], listAlbums: async () => [...albums] },
    };
    const c = await mount(DeckAlbumPickerComponent, host, { env, props: { title: "Touche 3 : album", onChoose, onClose } });
    app = { destroy: () => c.__owl__.app.destroy() };
    await settle();
}

const rows = () => [...host.querySelectorAll<HTMLButtonElement>(".deck-album-picker__row")];
const names = () => rows().map((r) => r.querySelector(".action-sheet__label")?.textContent ?? "");
const search = () => host.querySelector<HTMLInputElement>('input[type="search"]')!;

async function type(term: string): Promise<void> {
    search().value = term;
    search().dispatchEvent(new Event("input"));
    await settle();
}

/** The popstate of the picker's back over its own history entry. */
function popEntry(): void {
    const rest = { ...(window.history.state ?? {}) };
    delete rest.deckAlbumPicker;
    window.history.replaceState(rest, "");
    window.dispatchEvent(new PopStateEvent("popstate", { state: rest }));
}

beforeEach(() => {
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => (k === "app_lang" ? "fr" : null),
        setItem: () => {},
        removeItem: () => {},
    });
    back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    window.history.replaceState({}, "");
    onChoose = vi.fn<(ref: DeckAlbumRef) => void>();
    onClose = vi.fn<() => void>();
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    app?.destroy();
    app = null;
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("DeckAlbumPickerComponent", () => {
    it("lists the library in its order", async () => {
        await mountPicker();
        const panel = host.querySelector('[role="dialog"]')!;
        expect(panel.getAttribute("aria-modal")).toBe("true");
        expect(panel.textContent).toContain("Touche 3 : album");
        expect(names()).toEqual(["Comptines", "Contes", "Berceuses", "Rondes"]);
        expect(rows()[0].querySelector(".action-sheet__hint")?.textContent).toBe("Musique");
        expect(rows()[1].querySelector(".action-sheet__hint")?.textContent).toBe("Histoires");
        const cover = rows()[0].querySelector("img")!;
        expect(cover.getAttribute("src")).toBe("file:///covers/a1.jpg");
        expect(cover.getAttribute("alt")).toBe("");
        const disc = rows()[3].querySelector(".deck-album-picker__icon")!;
        expect(disc.textContent).toBe("💿");
        expect(disc.getAttribute("aria-hidden")).toBe("true");
        expect(search().getAttribute("aria-label")).toBe(t("streamdeck.keys.album_search"));
    });

    it("lists only the albums of the library's roots", async () => {
        await mountPicker([...ALBUMS, album("x", "Ailleurs", "Ailleurs", { rootId: "saf-0000000000000000" })]);
        expect(names()).not.toContain("Ailleurs");
    });

    it("filters as the albums page does", async () => {
        await mountPicker();
        await type("CONT");
        expect(names()).toEqual(ALBUMS.filter((a) => albumMatches(a, "CONT")).map((a) => a.name));
        expect(names()).toEqual(["Contes"]);
        await type("comptines enfants");
        expect(names()).toEqual(["Comptines"]);
        await type("");
        expect(names()).toHaveLength(4);
    });

    it("says when nothing matches", async () => {
        await mountPicker();
        expect(host.textContent).not.toContain(t("streamdeck.keys.album_none"));
        await type("zzz");
        expect(rows()).toEqual([]);
        expect(host.textContent).toContain(t("streamdeck.keys.album_none"));
    });

    it("a row chooses its album's reference", async () => {
        await mountPicker();
        rows()[1].click();
        rows()[0].click();
        expect(onChoose).toHaveBeenCalledTimes(1);
        expect(onChoose).toHaveBeenCalledWith({ rootId: OTHER.id, relPath: "Contes", name: "Contes" });
        expect(back).toHaveBeenCalledTimes(1);
        popEntry();
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("an album whose tag text exceeds 512 bytes is shown disabled with its hint", async () => {
        await mountPicker();
        const row = rows()[2];
        expect(row.getAttribute("aria-disabled")).toBe("true");
        expect(row.textContent).toContain(t("streamdeck.keys.album_too_long"));
        row.click();
        expect(onChoose).not.toHaveBeenCalled();
        expect(back).not.toHaveBeenCalled();
        expect(rows()[0].getAttribute("aria-disabled")).toBeNull();
    });

    it("Escape and Cancel close without choosing", async () => {
        await mountPicker();
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        expect(back).toHaveBeenCalledTimes(1);
        popEntry();
        expect(onClose).toHaveBeenCalledTimes(1);
        app!.destroy();
        host.replaceChildren();
        window.history.replaceState({}, "");

        onClose.mockClear();
        back.mockClear();
        await mountPicker();
        host.querySelector<HTMLButtonElement>(".action-sheet__cancel")!.click();
        expect(back).toHaveBeenCalledTimes(1);
        popEntry();
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onChoose).not.toHaveBeenCalled();
    });

    it("rows are at least 48 px", () => {
        const css = sheet("components/options/streamdeck/keys/deck_album_picker_component.scss");
        expect(declsOf(css, ".deck-album-picker__row")["min-height"]).toBe("3.5rem");
        expect(declsOf(css, ".deck-album-picker__search")["min-height"]).toBe("3rem");
        const cover = declsOf(css, ".deck-album-picker__cover");
        expect([cover.width, cover.height]).toEqual(["2.5rem", "2.5rem"]);
    });
});
