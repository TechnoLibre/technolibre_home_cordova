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
import { encodeLayout, MAX_LAYOUT_BYTES, parseLayoutText, type DeckLayout } from "../services/streamdeck/deckLayout";
import { addPage } from "../services/streamdeck/deckLayoutEdit";
import { DeckLayoutStore } from "../services/streamdeck/deckLayoutStore";
import { DECK_MODEL_NAMES } from "../services/streamdeck/deckModels";
import { buildProfile, defaultLayout } from "../services/streamdeck/deckProfiles";

// ── Fixtures ─────────────────────────────────────────────────────────────────

const AT = "2026-01-02T03:04:05.000Z";

const ROOT: MediaRoot = {
    id: "saf-0123456789abcdef", kind: "saf", uri: "content://com.example.docs/tree/Musique", name: "Musique",
    writable: true, addedAt: AT, scannedAt: AT, scanError: null,
};

function album(id: string, relPath: string, name: string): MediaAlbum {
    return {
        id, rootId: ROOT.id, relPath, name, trackCount: 1, audioCount: 1, videoCount: 0, durationMs: 0,
        artist: null, coverUri: null, signature: "s", searchText: name.toLowerCase(), updatedAt: AT,
    };
}

const ALBUMS = [album("a1", "Enfants/Comptines", "Comptines"), album("a2", "Contes", "Contes")];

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

/** The text stored for model; null without a row. */
async function storedText(db: DatabaseService, model: DeckModel = "mk2"): Promise<string | null> {
    const rows: Array<{ layout: string }> = await db.rawQuery("SELECT layout FROM streamdeck_layouts WHERE model = ?", [model]);
    return rows.length ? rows[0].layout : null;
}

/** The layout as validateLayout gives it back, for comparisons with what the page stores. */
function canonical(layout: DeckLayout): DeckLayout {
    const r = parseLayoutText(encodeLayout(layout));
    if (!r.ok) throw new Error(r.error);
    return r.layout;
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
let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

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
        mediaLibraryStore: { listRoots: async () => [ROOT], listAlbums: async () => [...ALBUMS] },
    };
    const c = await mount(OptionsStreamDeckKeysComponent, host, { env, props: {} });
    app = { destroy: () => c.__owl__.app.destroy() };
    await settle();
}

const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const qa = <T extends Element = HTMLElement>(sel: string) => [...host.querySelectorAll<T>(sel)];
const buttonText = (label: string) => qa<HTMLButtonElement>("button").find((b) => b.textContent?.trim() === label);
const alertText = () => q('[role="alert"]')?.textContent?.trim() ?? "";
const savedText = () => q(".deck-keys__saved")?.textContent?.trim() ?? "";
const sheetDialog = () => q('.action-sheet [role="dialog"]');
const sheetItem = (id: string) => q<HTMLButtonElement>(`.action-sheet [role="menuitem"][data-id="${id}"]`);
const pasteField = () => q<HTMLTextAreaElement>("#deck-keys-paste-text");

/** The popstate of a sheet's back over its own history entry. */
function popSheetEntry(): void {
    const rest = { ...(window.history.state ?? {}) };
    delete rest.actionSheet;
    window.history.replaceState(rest, "");
    window.dispatchEvent(new PopStateEvent("popstate", { state: rest }));
}

/** Opens the paste field, types text in it and asks for the check. */
async function paste(text: string): Promise<void> {
    if (!pasteField()) {
        buttonText(t("streamdeck.keys.paste"))!.click();
        await settle();
    }
    const field = pasteField()!;
    field.value = text;
    field.dispatchEvent(new Event("input"));
    await settle();
    buttonText(t("streamdeck.keys.paste_check"))!.click();
    await settle();
}

async function confirm(): Promise<void> {
    sheetItem("paste")!.click();
    popSheetEntry();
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
    writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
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

describe("OptionsStreamDeckKeysComponent — copying and pasting a layout", () => {
    it("copy writes the canonical text and says so", async () => {
        const music = canonical(buildProfile("music", "mk2", ALBUMS));
        await insertRow(db, music);
        await mountPage();
        buttonText(t("streamdeck.keys.copy"))!.click();
        await settle();
        expect(writeText).toHaveBeenCalledTimes(1);
        expect(writeText).toHaveBeenCalledWith(encodeLayout(music));
        expect(savedText()).toBe(t("streamdeck.keys.copied"));
        expect(alertText()).toBe("");
    });

    it("a failed copy says so", async () => {
        writeText.mockRejectedValueOnce(new Error("denied"));
        await mountPage();
        buttonText(t("streamdeck.keys.copy"))!.click();
        await settle();
        expect(alertText()).toBe(t("streamdeck.keys.copy_failed"));
        expect(savedText()).toBe("");
    });

    it("a pasted layout of the same model replaces it after confirmation", async () => {
        await mountPage();
        const toggle = buttonText(t("streamdeck.keys.paste"))!;
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        toggle.click();
        await settle();
        expect(toggle.getAttribute("aria-expanded")).toBe("true");
        const label = q<HTMLLabelElement>('label[for="deck-keys-paste-text"]');
        expect(label?.textContent?.trim()).toBe(t("streamdeck.keys.paste_field"));

        const music = canonical(ok(addPage(buildProfile("music", "mk2", ALBUMS))));
        await paste(encodeLayout(music));
        expect(sheetDialog()?.getAttribute("aria-modal")).toBe("true");
        expect(sheetDialog()?.textContent).toContain(t("streamdeck.keys.paste_title", { name: DECK_MODEL_NAMES.mk2 }));
        expect(sheetDialog()?.textContent).toContain(t("streamdeck.keys.paste_text", { pages: 2, from: DECK_MODEL_NAMES.mk2 }));
        expect(await storedText(db)).toBeNull();

        await confirm();
        expect(await storedText(db)).toBe(encodeLayout(music));
        expect(showPage).toHaveBeenLastCalledWith("mk2", 0);
        expect(savedText()).toBe(t("streamdeck.keys.pasted"));
        expect(pasteField()).toBeNull();
        expect(q('.deck-keys__page-head[aria-current="true"]')?.id).toBe("deck-keys-page-0");
        expect(qa(".deck-keys__page-head")).toHaveLength(2);
    });

    it("a layout of another model with the same grid is adopted", async () => {
        await mountPage();
        const v2 = canonical(buildProfile("mixed", "original_v2", ALBUMS));
        await paste(encodeLayout(v2));
        expect(sheetDialog()?.textContent).toContain(t("streamdeck.keys.paste_text", { pages: 1, from: DECK_MODEL_NAMES.original_v2 }));
        await confirm();
        expect(await storedText(db)).toBe(encodeLayout({ ...v2, model: "mk2" }));
        expect(await storedText(db, "original_v2")).toBeNull();
        expect(showPage).toHaveBeenLastCalledWith("mk2", 0);
    });

    it("a layout of another grid is refused with both names", async () => {
        await mountPage();
        const save = vi.spyOn(store, "save");
        await paste(encodeLayout(buildProfile("music", "xl", ALBUMS)));
        expect(sheetDialog()).toBeNull();
        expect(alertText()).toBe(t("streamdeck.keys.paste_grid", { from: DECK_MODEL_NAMES.xl, name: DECK_MODEL_NAMES.mk2 }));
        expect(save).not.toHaveBeenCalled();
        expect(await storedText(db)).toBeNull();
    });

    it("a refused paste says where and changes nothing", async () => {
        const stored = canonical(buildProfile("mixed", "mk2", ALBUMS));
        await insertRow(db, stored);
        await mountPage();
        const save = vi.spyOn(store, "save");
        const raw = JSON.parse(encodeLayout(ok(addPage(defaultLayout("mk2")))));
        raw.pages[1].keys[6] = { action: "page_go", page: 5 };
        await paste(JSON.stringify(raw));
        expect(alertText()).toBe("Page 2, touche 7 : Page inexistante.");
        expect(alertText()).toBe(t("streamdeck.keys.error_at", { page: 2, key: 7, reason: t("streamdeck.keys.error.page") }));
        expect(sheetDialog()).toBeNull();
        expect(save).not.toHaveBeenCalled();
        expect(showPage).not.toHaveBeenCalled();
        expect(await storedText(db)).toBe(encodeLayout(stored));
        expect(qa(".deck-keys__page-head")).toHaveLength(1);

        await paste("{ not json");
        expect(alertText()).toBe(t("streamdeck.keys.error.json"));
        expect(save).not.toHaveBeenCalled();
    });

    it("a text over 512 KiB is refused without parsing", async () => {
        await mountPage();
        const save = vi.spyOn(store, "save");
        const big = `{"v":1,"model":"mk2","pages":[],"pad":"${"x".repeat(MAX_LAYOUT_BYTES)}"}`;
        const parse = vi.spyOn(JSON, "parse");
        await paste(big);
        expect(parse.mock.calls.some((c) => c[0] === big)).toBe(false);
        parse.mockRestore();
        expect(alertText()).toBe(t("streamdeck.keys.error.too_large"));
        expect(sheetDialog()).toBeNull();
        expect(save).not.toHaveBeenCalled();
    });

    it("cancelling the confirmation changes nothing", async () => {
        await mountPage();
        const save = vi.spyOn(store, "save");
        await paste(encodeLayout(buildProfile("music", "mk2", ALBUMS)));
        expect(sheetDialog()).not.toBeNull();
        q<HTMLButtonElement>(".action-sheet__cancel")!.click();
        popSheetEntry();
        await settle();
        expect(q(".action-sheet")).toBeNull();
        expect(save).not.toHaveBeenCalled();
        expect(showPage).not.toHaveBeenCalled();
        expect(await storedText(db)).toBeNull();
        expect(savedText()).toBe("");
        // The text stays in the field for another try.
        expect(pasteField()?.value).toContain("\"model\":\"mk2\"");
    });

    it("copy and paste wait for the stored layouts", async () => {
        let release: () => void = () => {};
        const held = new Promise<void>((r) => { release = r; });
        store = new DeckLayoutStore(db, () => AT, () => {});
        const realReady = store.ready.bind(store);
        vi.spyOn(store, "ready").mockImplementation(async () => { await held; await realReady(); });
        void store.load();
        const env = {
            eventBus: new EventBus(),
            deckLayouts: store,
            streamDeckController: { showPage },
            mediaLibraryStore: { listRoots: async () => [ROOT], listAlbums: async () => [...ALBUMS] },
        };
        const c = await mount(OptionsStreamDeckKeysComponent, host, { env, props: {} });
        app = { destroy: () => c.__owl__.app.destroy() };
        await settle();
        expect(buttonText(t("streamdeck.keys.copy"))?.disabled).toBe(true);
        expect(buttonText(t("streamdeck.keys.paste"))?.disabled).toBe(true);
        release();
        await settle();
        expect(buttonText(t("streamdeck.keys.copy"))?.disabled).toBe(false);
    });
});

describe("OptionsStreamDeckKeysComponent — layout sharing template", () => {
    const LETTER = /\p{L}/u;
    const PATH = "src/components/options/streamdeck/keys/options_streamdeck_keys_component.ts";

    it("the template has no words outside t()", () => {
        const markup = (readFileSync(PATH, "utf8").match(/static template = xml`([\s\S]*?)`;/)?.[1] ?? "")
            .replace(/<!--[\s\S]*?-->/g, "");
        expect(markup).toContain("deck-keys-paste-text");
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
});
