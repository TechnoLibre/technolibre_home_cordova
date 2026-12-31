// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

// The suite's Owl stub renders nothing: this file mounts the page on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<div class="heading-stub" t-esc="props.title"/>`;
    }
    return { HeadingComponent };
});

import { EventBus, mount } from "@odoo/owl";
import { __clearPluginMocks, __setPluginMock } from "../__mocks__/@capacitor/core";
import { SecureStoragePlugin } from "../__mocks__/capacitor-secure-storage-plugin";
import { OptionsStreamDeckKeysComponent } from "../components/options/streamdeck/keys/options_streamdeck_keys_component";
import { t } from "../i18n";
import type { DeckInfo, DeckModel } from "../plugins/streamDeckPlugin";
import { DatabaseService } from "../services/databaseService";
import type { MediaAlbum, MediaRoot } from "../services/media/mediaLibraryStore";
import { addStreamDeckLayoutsTable } from "../services/migrations/addStreamDeckLayoutsTable";
import { DECK_ACTIONS, encodeLayout, ICON_GLYPHS, ICON_IDS, type DeckKey, type DeckLayout } from "../services/streamdeck/deckLayout";
import { addPage } from "../services/streamdeck/deckLayoutEdit";
import { DeckLayoutStore } from "../services/streamdeck/deckLayoutStore";
import { keyCountOf } from "../services/streamdeck/deckModels";
import { buildProfile, defaultLayout } from "../services/streamdeck/deckProfiles";
import { declsOf, sheet } from "./themeSheets";

// ── Fixtures ─────────────────────────────────────────────────────────────────

const AT = "2026-01-02T03:04:05.000Z";

function root(id: string, name: string): MediaRoot {
    return { id, kind: "saf", uri: `content://com.example.docs/tree/${name}`, name, writable: true, addedAt: AT, scannedAt: AT, scanError: null };
}

const ROOT = root("saf-0123456789abcdef", "Musique");
const OTHER = root("saf-fedcba9876543210", "Histoires");

function album(id: string, relPath: string, name: string, over: Partial<MediaAlbum> = {}): MediaAlbum {
    return {
        id, rootId: ROOT.id, relPath, name, trackCount: 1, audioCount: 1, videoCount: 0, durationMs: 0,
        artist: null, coverUri: null, signature: "s", searchText: name.toLowerCase(), updatedAt: AT, ...over,
    };
}

const ALBUMS = [
    album("a1", "Enfants/Comptines", "Comptines", { coverUri: "file:///covers/a1.jpg" }),
    album("a2", "Contes", "Contes"),
];

const plugin = {
    listDecks: vi.fn(async (): Promise<{ decks: DeckInfo[] }> => ({ decks: [] })),
    listAllUsbDevices: vi.fn(async () => ({ devices: [] })),
    requestPermission: vi.fn(async () => ({ granted: true, results: [] })),
    addListener: vi.fn(async () => ({ remove: async () => {} })),
};

async function freshDb(): Promise<DatabaseService> {
    SecureStoragePlugin._store.clear();
    const db = new DatabaseService();
    await db.initialize();
    await addStreamDeckLayoutsTable(db);
    return db;
}

async function insertRow(db: DatabaseService, layout: DeckLayout): Promise<void> {
    await db.rawRun("INSERT INTO streamdeck_layouts (model, layout, updated_at) VALUES (?, ?, ?)", [layout.model, encodeLayout(layout), AT]);
}

/** The layout stored for model, parsed; null without a row. */
async function storedOf(db: DatabaseService, model: DeckModel = "mk2"): Promise<DeckLayout | null> {
    const rows: Array<{ layout: string }> = await db.rawQuery("SELECT layout FROM streamdeck_layouts WHERE model = ?", [model]);
    return rows.length ? JSON.parse(rows[0].layout) : null;
}

function ok(r: ReturnType<typeof addPage>): DeckLayout {
    if (!r.ok) throw new Error(r.error);
    return r.layout;
}

// ── Mount ────────────────────────────────────────────────────────────────────

let host: HTMLElement;
let app: { destroy(): void } | null = null;
let db: DatabaseService;
let store: DeckLayoutStore;
let showPage: ReturnType<typeof vi.fn<(model: DeckModel, page: number) => void>>;
let albums: MediaAlbum[];
let roots: MediaRoot[];

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 4; i++) await flush();
};

async function mountPage(): Promise<void> {
    store = new DeckLayoutStore(db, () => AT, () => {});
    await store.load();
    const env = {
        eventBus: new EventBus(),
        deckLayouts: store,
        streamDeckController: { showPage },
        mediaLibraryStore: { listRoots: async () => [...roots], listAlbums: async () => [...albums] },
    };
    const c = await mount(OptionsStreamDeckKeysComponent, host, { env, props: {} });
    app = { destroy: () => c.__owl__.app.destroy() };
    await settle();
}

const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const qa = <T extends Element = HTMLElement>(sel: string) => [...host.querySelectorAll<T>(sel)];
const keyButtons = () => qa<HTMLButtonElement>(".deck-keys__key");
const buttonText = (label: string) => qa<HTMLButtonElement>("button").find((b) => b.textContent?.trim() === label);
const alertText = () => q('[role="alert"]')?.textContent?.trim() ?? "";
const sheetDialog = () => q('.action-sheet [role="dialog"]');
const sheetItem = (id: string) => q<HTMLButtonElement>(`.action-sheet [role="menuitem"][data-id="${id}"]`);
const panel = () => q(".deck-keys__panel");
const labelField = () => q<HTMLInputElement>("#deck-keys-label")!;

/** The popstate of a sheet's back over its own history entry, marked mark. */
function popEntry(mark: string): void {
    const rest = { ...(window.history.state ?? {}) };
    delete rest[mark];
    window.history.replaceState(rest, "");
    window.dispatchEvent(new PopStateEvent("popstate", { state: rest }));
}

async function tapKey(i: number): Promise<void> {
    keyButtons()[i].focus();
    keyButtons()[i].click();
    await settle();
}

async function choose(id: string): Promise<void> {
    sheetItem(id)!.click();
    popEntry("actionSheet");
    await settle();
}

async function changeField(input: HTMLInputElement, value: string): Promise<void> {
    input.value = value;
    input.dispatchEvent(new Event("change"));
    await settle();
}

beforeEach(async () => {
    __clearPluginMocks();
    __setPluginMock("StreamDeckPlugin", plugin);
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => (k === "app_lang" ? "fr" : null),
        setItem: () => {},
        removeItem: () => {},
    });
    vi.spyOn(window.history, "back").mockImplementation(() => {});
    // jsdom draws no canvas: the faces show as text, as in a WebView without one.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    window.history.replaceState({}, "");
    showPage = vi.fn<(model: DeckModel, page: number) => void>();
    albums = [...ALBUMS];
    roots = [ROOT, OTHER];
    host = document.createElement("div");
    document.body.appendChild(host);
    db = await freshDb();
});

afterEach(() => {
    app?.destroy();
    app = null;
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

// ── Tests ────────────────────────────────────────────────────────────────────

describe("OptionsStreamDeckKeysComponent — choosing a key's action", () => {
    it("tapping an empty key opens the action sheet", async () => {
        await mountPage();
        expect(sheetDialog()).toBeNull();
        await tapKey(5);
        expect(sheetDialog()?.getAttribute("aria-modal")).toBe("true");
        expect(sheetDialog()?.textContent).toContain(t("streamdeck.keys.action_sheet_title", { key: 6 }));
        expect(sheetItem("none")?.querySelector(".action-sheet__icon")?.textContent).toBe("✓");
    });

    it("tapping a key that holds an action selects it without a sheet", async () => {
        await mountPage();
        await tapKey(0);
        expect(sheetDialog()).toBeNull();
        expect(panel()?.querySelector("h2")?.textContent).toBe(t("streamdeck.keys.key_panel_title", { key: 1, row: 1, col: 1 }));
        expect(panel()?.querySelector("h2")?.getAttribute("aria-live")).toBe("polite");
        expect(panel()?.textContent).toContain(t("streamdeck.keys.action_current", { name: t("streamdeck.keys.action.note_new") }));
        expect(keyButtons()[0].classList.contains("deck-keys__key--selected")).toBe(true);
    });

    it("choosing an action saves it and selects the key", async () => {
        await mountPage();
        await tapKey(5);
        await choose("media_toggle");
        expect(sheetDialog()).toBeNull();
        expect((await storedOf(db))?.pages[0].keys[5]).toEqual({ action: "media_toggle" });
        expect(showPage).toHaveBeenLastCalledWith("mk2", 0);
        expect(keyButtons()[5].getAttribute("aria-label")).toContain(t("streamdeck.keys.action.media_toggle"));
        expect(panel()?.querySelector("h2")?.textContent).toBe(t("streamdeck.keys.key_panel_title", { key: 6, row: 2, col: 1 }));
        expect(panel()?.textContent).toContain(t("streamdeck.keys.action_current", { name: t("streamdeck.keys.action.media_toggle") }));
        expect(qa('[role="status"]').some((p) => p.textContent === t("streamdeck.keys.saved"))).toBe(true);

        // « Changer l'action » opens the sheet again, the current action marked.
        buttonText(t("streamdeck.keys.change_action"))!.click();
        await settle();
        expect(sheetItem("media_toggle")?.querySelector(".action-sheet__icon")?.textContent).toBe("✓");
        expect(sheetItem("none")?.querySelector(".action-sheet__icon")?.textContent).not.toBe("✓");
        await choose("none");
        expect((await storedOf(db))?.pages[0].keys[5]).toBeNull();
    });

    it("the sheet lists the closed actions in their groups", async () => {
        await mountPage();
        await tapKey(5);
        const groups = qa(".action-sheet [role=\"group\"]");
        expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual([
            t("streamdeck.keys.group.notes"), t("streamdeck.keys.group.open"),
            t("streamdeck.keys.group.media"), t("streamdeck.keys.group.pages"), null,
        ]);
        const ids = groups.map((g) => [...g.querySelectorAll("[role=\"menuitem\"]")].map((b) => b.getAttribute("data-id")));
        expect(ids).toEqual([
            ["note_new", "note_add_video", "note_add_audio", "note_add_location"],
            ["open_gallery", "open_media"],
            ["media_toggle", "media_previous", "media_next", "media_volume_down", "media_volume_up", "media_shuffle", "media_repeat", "media_album"],
            ["page_next", "page_previous", "page_go"],
            ["none"],
        ]);
        // Every action of the closed list, once, and nothing else.
        expect(ids.flat().filter((id) => id !== "none").sort()).toEqual([...DECK_ACTIONS].sort());
        for (const id of ["note_add_video", "note_add_audio", "note_add_location"]) {
            expect(sheetItem(id)?.querySelector(".action-sheet__hint")?.textContent).toBe(t("streamdeck.keys.in_note_hint"));
        }
        expect(sheetItem("note_new")?.querySelector(".action-sheet__hint")).toBeNull();
        expect(sheetItem("media_album")?.querySelector(".action-sheet__chevron")).not.toBeNull();
        expect(sheetItem("page_go")?.querySelector(".action-sheet__chevron")).not.toBeNull();
        expect(sheetItem("note_new")?.querySelector(".action-sheet__label")?.textContent).toBe(t("streamdeck.keys.action.note_new"));
    });

    it("page_go is disabled with one page and lists the other pages", async () => {
        await mountPage();
        await tapKey(5);
        const go = sheetItem("page_go")!;
        expect(go.getAttribute("aria-disabled")).toBe("true");
        expect(go.querySelector(".action-sheet__hint")?.textContent).toBe(t("streamdeck.keys.one_page_hint"));
        go.click();
        await settle();
        expect(sheetDialog()).not.toBeNull();
        q<HTMLButtonElement>(".action-sheet__cancel")!.click();
        popEntry("actionSheet");
        await settle();
        app!.destroy();
        host.replaceChildren();

        let l = ok(addPage(defaultLayout("mk2")));
        l = ok(addPage(l));
        await insertRow(db, l);
        await mountPage();
        await tapKey(5);
        expect(sheetItem("page_go")?.getAttribute("aria-disabled")).toBeNull();
        await choose("page_go");
        expect(sheetDialog()?.textContent).toContain(t("streamdeck.keys.page_go_title"));
        expect(qa('.action-sheet [role="menuitem"]').map((b) => b.getAttribute("data-id"))).toEqual(["page:1", "page:2"]);
        expect(sheetItem("page:2")?.querySelector(".action-sheet__label")?.textContent).toBe(t("streamdeck.keys.page_tab", { page: 3 }));
        await choose("page:2");
        expect(sheetDialog()).toBeNull();
        expect((await storedOf(db))?.pages[0].keys[5]).toEqual({ action: "page_go", page: 2 });
        expect(keyButtons()[5].getAttribute("aria-label")).toContain(t("streamdeck.keys.action_page_named", { page: 3 }));
    });

    it("the album entry is disabled without albums", async () => {
        albums = [];
        await mountPage();
        await tapKey(5);
        const entry = sheetItem("media_album")!;
        expect(entry.getAttribute("aria-disabled")).toBe("true");
        expect(entry.querySelector(".action-sheet__hint")?.textContent).toBe(t("streamdeck.keys.no_album_hint"));
        entry.click();
        await settle();
        expect(q(".deck-album-picker")).toBeNull();
        expect(sheetDialog()).not.toBeNull();
    });

    it("choosing an album saves its reference and shows its cover by default", async () => {
        await mountPage();
        await tapKey(5);
        await choose("media_album");
        const picker = q(".deck-album-picker [role=\"dialog\"]");
        expect(picker?.textContent).toContain(t("streamdeck.keys.album_title"));
        expect(sheetDialog()?.closest(".deck-album-picker")).toBeTruthy();
        q<HTMLButtonElement>('.deck-album-picker__row[data-album-id="a1"]')!.click();
        popEntry("deckAlbumPicker");
        await settle();
        expect(q(".deck-album-picker")).toBeNull();
        expect((await storedOf(db))?.pages[0].keys[5]).toEqual({
            action: "media_album", album: { rootId: ROOT.id, relPath: "Enfants/Comptines", name: "Comptines" },
        });
        const key = keyButtons()[5];
        expect(key.querySelector("img.deck-keys__cover")?.getAttribute("src")).toBe("file:///covers/a1.jpg");
        expect(key.getAttribute("aria-label")).toContain(t("streamdeck.keys.action_album_named", { name: "Comptines" }));
        const def = qa<HTMLInputElement>('.deck-keys__icons input[type="radio"]')[0];
        expect(def.checked).toBe(true);
        expect(def.closest("label")?.textContent?.trim()).toBe(t("streamdeck.keys.icon_cover"));
    });

    it("a page_go or album choice cancelled in its second sheet changes nothing", async () => {
        await mountPage();
        const save = vi.spyOn(store, "save");
        await tapKey(5);
        await choose("media_album");
        q<HTMLButtonElement>(".deck-album-picker .action-sheet__cancel")!.click();
        popEntry("deckAlbumPicker");
        await settle();
        expect(q(".deck-album-picker")).toBeNull();
        expect(save).not.toHaveBeenCalled();
    });
});

describe("OptionsStreamDeckKeysComponent — a key's icon and label", () => {
    it("choosing an icon and a label saves them", async () => {
        await mountPage();
        await tapKey(0);
        const star = qa<HTMLInputElement>('.deck-keys__icons input[type="radio"]').find((r) => r.value === "star")!;
        star.checked = true;
        star.dispatchEvent(new Event("change"));
        await settle();
        expect((await storedOf(db))?.pages[0].keys[0]).toEqual({ action: "note_new", icon: "star" });
        expect(keyButtons()[0].querySelector(".deck-keys__glyph")?.textContent).toBe(ICON_GLYPHS.star);
        expect(qa<HTMLInputElement>('.deck-keys__icons input[type="radio"]').find((r) => r.value === "star")?.checked).toBe(true);

        expect(labelField().placeholder).toBe(t("streamdeck.keys.tile.note_new"));
        await changeField(labelField(), "  Idée ");
        expect((await storedOf(db))?.pages[0].keys[0]).toEqual({ action: "note_new", icon: "star", label: "Idée" });
        expect(keyButtons()[0].querySelector(".deck-keys__label")?.textContent).toBe("Idée");
        expect(labelField().value).toBe("Idée");

        const def = qa<HTMLInputElement>('.deck-keys__icons input[type="radio"]')[0];
        expect(def.closest("label")?.textContent?.trim()).toBe(t("streamdeck.keys.icon_default"));
        def.checked = true;
        def.dispatchEvent(new Event("change"));
        await settle();
        expect((await storedOf(db))?.pages[0].keys[0]).toEqual({ action: "note_new", label: "Idée" });
    });

    it("an over-long label is cut by the field and a blank one removes it", async () => {
        const labelled: DeckKey = { action: "media_toggle", label: "Lecture" };
        const l = defaultLayout("mk2");
        l.pages[0].keys[4] = labelled;
        await insertRow(db, l);
        await mountPage();
        await tapKey(4);
        expect(labelField().maxLength).toBe(24);
        expect(labelField().value).toBe("Lecture");
        expect(panel()?.textContent).toContain(t("streamdeck.keys.label_hint", { max: 24 }));

        // A text past the field's bound (set by a script, not typed) is refused whole.
        await changeField(labelField(), "x".repeat(25));
        expect(alertText()).toBe(t("streamdeck.keys.error_at", { page: 1, key: 5, reason: t("streamdeck.keys.error.label") }));
        expect((await storedOf(db))?.pages[0].keys[4]).toEqual(labelled);

        await changeField(labelField(), "   ");
        expect((await storedOf(db))?.pages[0].keys[4]).toEqual({ action: "media_toggle" });
        expect(alertText()).toBe("");
    });

    it("the icon choices are a fieldset of 25 labelled radios", async () => {
        await mountPage();
        await tapKey(4);
        const fieldset = q("fieldset.deck-keys__icons")!;
        expect(fieldset.querySelector("legend")?.textContent).toBe(t("streamdeck.keys.icon"));
        const radios = [...fieldset.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
        expect(radios).toHaveLength(25);
        expect(new Set(radios.map((r) => r.name)).size).toBe(1);
        expect(radios.map((r) => r.value)).toEqual(["default", ...ICON_IDS]);
        expect(radios[0].checked).toBe(true);
        for (const [i, id] of ICON_IDS.entries()) {
            const label = radios[i + 1].closest("label")!;
            expect(label.querySelector(".deck-keys__icon-glyph")?.textContent).toBe(ICON_GLYPHS[id]);
            expect(label.querySelector(".deck-keys__icon-glyph")?.getAttribute("aria-hidden")).toBe("true");
            const name = label.querySelector(".sr-only");
            expect(name?.textContent, id).toBe(t(`streamdeck.keys.icon.${id}`));
        }
        const css = sheet("components/options/streamdeck/keys/options_streamdeck_keys_component.scss");
        for (const sel of [".deck-keys__icon-choice", ".deck-keys__icon-box"]) {
            expect(declsOf(css, sel)["min-width"], sel).toBe("3rem");
            expect(declsOf(css, sel)["min-height"], sel).toBe("3rem");
        }
    });
});

describe("OptionsStreamDeckKeysComponent — swap, clear, missing album, focus", () => {
    it("swap mode swaps with the next tapped key and Escape cancels", async () => {
        await mountPage();
        await tapKey(0);
        buttonText(t("streamdeck.keys.swap"))!.click();
        await settle();
        expect(q(".deck-keys__swap")?.textContent?.trim()).toBe(t("streamdeck.keys.swap_status", { key: 1 }));
        expect(q(".deck-keys__swap")?.getAttribute("role")).toBe("status");
        expect(sheetDialog()).toBeNull();
        await tapKey(1);
        const keys = (await storedOf(db))?.pages[0].keys ?? [];
        expect(keys[0]).toEqual({ action: "open_gallery" });
        expect(keys[1]).toEqual({ action: "note_new" });
        expect(q(".deck-keys__swap")?.textContent?.trim()).toBe("");
        expect(panel()?.querySelector("h2")?.textContent).toBe(t("streamdeck.keys.key_panel_title", { key: 2, row: 1, col: 2 }));

        const save = vi.spyOn(store, "save");
        buttonText(t("streamdeck.keys.swap"))!.click();
        await settle();
        expect(buttonText(t("streamdeck.keys.swap_cancel"))).toBeDefined();
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await settle();
        expect(q(".deck-keys__swap")?.textContent?.trim()).toBe("");
        expect(buttonText(t("streamdeck.keys.swap_cancel"))).toBeUndefined();
        await tapKey(2);
        expect(save).not.toHaveBeenCalled();
        expect(panel()?.querySelector("h2")?.textContent).toBe(t("streamdeck.keys.key_panel_title", { key: 3, row: 1, col: 3 }));

        buttonText(t("streamdeck.keys.swap"))!.click();
        await settle();
        buttonText(t("streamdeck.keys.swap_cancel"))!.click();
        await settle();
        expect(q(".deck-keys__swap")?.textContent?.trim()).toBe("");
    });

    it("clearing the only page key says why", async () => {
        await insertRow(db, ok(addPage(defaultLayout("mk2"))));
        await mountPage();
        const before = await storedOf(db);
        const last = keyCountOf("mk2") - 1;
        await tapKey(last);
        expect(panel()?.textContent).toContain(t("streamdeck.keys.action_current", { name: t("streamdeck.keys.action.page_next") }));
        buttonText(t("streamdeck.keys.clear"))!.click();
        await settle();
        expect(alertText()).toBe(t("streamdeck.keys.error_at_page", { page: 1, reason: t("streamdeck.keys.error.page_exit") }));
        expect(await storedOf(db)).toEqual(before);
        expect(keyButtons()[last].getAttribute("aria-label")).toContain(t("streamdeck.keys.action.page_next"));

        // Any other key empties.
        await tapKey(0);
        buttonText(t("streamdeck.keys.clear"))!.click();
        await settle();
        expect((await storedOf(db))?.pages[0].keys[0]).toBeNull();
        expect(alertText()).toBe("");
    });

    it("a missing album explains itself in the panel", async () => {
        const gone = album("gone", "Disparu", "Disparu");
        const twin = album("t1", "X/Disparu", "Disparu", { rootId: OTHER.id });
        const twin2 = album("t2", "Y/Disparu", "Disparu", { rootId: OTHER.id });
        const layout = buildProfile("music", "mk2", [...ALBUMS, gone]);
        await insertRow(db, layout);
        const k = layout.pages[0].keys.findIndex((key) => key?.action === "media_album" && key.album.name === "Disparu");
        await mountPage();
        await tapKey(k);
        expect(panel()?.textContent).toContain(t("streamdeck.keys.album_missing_text"));
        expect(panel()?.textContent).toContain(t("streamdeck.keys.action_current", {
            name: t("streamdeck.keys.action_album_named", { name: "Disparu" }),
        }));
        // The key stays as it is.
        expect((await storedOf(db))?.pages[0].keys[k]).toEqual(layout.pages[0].keys[k]);
        await tapKey(k - 1);
        expect(panel()?.textContent).not.toContain(t("streamdeck.keys.album_missing_text"));
        app!.destroy();
        host.replaceChildren();

        albums = [...ALBUMS, twin, twin2];
        await mountPage();
        await tapKey(k);
        expect(panel()?.textContent).toContain(t("streamdeck.keys.album_ambiguous_text"));
    });

    it("focus comes back to the key after the sheet", async () => {
        await mountPage();
        await tapKey(5);
        expect(sheetDialog()?.contains(document.activeElement)).toBe(true);
        await choose("media_next");
        expect(document.activeElement).toBe(keyButtons()[5]);

        // Through the album picker, a second sheet: back on the key too.
        buttonText(t("streamdeck.keys.change_action"))!.click();
        await settle();
        await choose("media_album");
        expect(q(".deck-album-picker")?.contains(document.activeElement)).toBe(true);
        q<HTMLButtonElement>('.deck-album-picker__row[data-album-id="a2"]')!.click();
        popEntry("deckAlbumPicker");
        await settle();
        expect(document.activeElement).toBe(keyButtons()[5]);
    });
});

describe("OptionsStreamDeckKeysComponent — key panel template", () => {
    const LETTER = /\p{L}/u;

    function templateOf(path: string): string {
        return (readFileSync(path, "utf8").match(/static template = xml`([\s\S]*?)`;/)?.[1] ?? "").replace(/<!--[\s\S]*?-->/g, "");
    }

    for (const path of [
        "src/components/options/streamdeck/keys/options_streamdeck_keys_component.ts",
        "src/components/options/streamdeck/keys/deck_album_picker_component.ts",
    ]) {
        it(`the template has no words outside t(): ${path.split("/").pop()}`, () => {
            const markup = templateOf(path);
            expect(markup.length).toBeGreaterThan(100);
            const text = markup.split(/<[^>"]*(?:"[^"]*"[^>"]*)*>/).map((s) => s.trim()).filter((s) => LETTER.test(s));
            expect(text).toEqual([]);
            const html = markup.replace(/<[A-Z][^>"]*(?:"[^"]*"[^>"]*)*>/g, "");
            const attrs = [...html.matchAll(/\s(?:placeholder|title|alt|aria-label)="([^"]*)"/g)]
                .map((m) => m[1]).filter((s) => LETTER.test(s));
            expect(attrs).toEqual([]);
            const literals: string[] = [];
            for (const m of markup.matchAll(/\st-(?:esc|att-(?:placeholder|title|alt|aria-label))="([^"]*)"/g)) {
                const expr = m[1].replace(/\bt\(\s*'[^']*'/g, "t(");
                for (const lit of expr.matchAll(/'([^']*)'/g)) {
                    if (LETTER.test(lit[1])) literals.push(lit[1]);
                }
            }
            expect(literals).toEqual([]);
        });
    }
});
