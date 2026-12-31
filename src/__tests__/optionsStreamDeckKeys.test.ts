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
import type { DeckInfo, DeckLifecycleEvent, DeckModel, DeckPermissionResponse, UsbDeviceDiag } from "../plugins/streamDeckPlugin";
import { DatabaseService } from "../services/databaseService";
import type { MediaAlbum, MediaRoot } from "../services/media/mediaLibraryStore";
import { addStreamDeckLayoutsTable } from "../services/migrations/addStreamDeckLayoutsTable";
import { encodeLayout, type DeckLayout } from "../services/streamdeck/deckLayout";
import { DECK_GRIDS, DECK_MODEL_NAMES, keyCountOf } from "../services/streamdeck/deckModels";
import { buildProfile, defaultLayout } from "../services/streamdeck/deckProfiles";
import { DeckLayoutStore } from "../services/streamdeck/deckLayoutStore";
import { declsOf, rules, sheet } from "./themeSheets";
import { Events } from "../constants/events";
import { emptySnapshot, type PlayerSnapshot } from "../services/media/mediaPlayerService";
import type { NowPlaying } from "../plugins/mediaPlayerPlugin";
import { NEO_LED_DEFAULTS } from "../services/streamdeck/neoLeds";
import { DeckMirror } from "../services/streamdeck/deckMirror";

// ── Fixtures ─────────────────────────────────────────────────────────────────

const AT = "2026-01-02T03:04:05.000Z";
const ROOT: MediaRoot = {
    id: "saf-0123456789abcdef",
    kind: "saf",
    uri: "content://com.example.docs/tree/R",
    name: "R",
    writable: true,
    addedAt: AT,
    scannedAt: AT,
    scanError: null,
};

function album(id: string, relPath: string, name: string): MediaAlbum {
    return {
        id, rootId: ROOT.id, relPath, name, trackCount: 1, audioCount: 1, videoCount: 0, durationMs: 0,
        artist: null, coverUri: null, signature: "s", searchText: name.toLowerCase(), updatedAt: AT,
    };
}

const ALBUMS = [album("a1", "Enfants/Comptines", "Comptines"), album("a2", "Contes", "Contes")];

function deck(model: DeckModel, deckId = "D-" + model): DeckInfo {
    const g = DECK_GRIDS[model];
    return {
        deckId, model, productId: 0x80, rows: g.rows, cols: g.cols, keyCount: g.rows * g.cols,
        keyImage: { w: g.keyPx, h: g.keyPx, format: "jpeg", rotation: 0 },
        dialCount: 0, touchPoints: 0, firmwareVersion: "1", controlPipeOk: true, capabilities: [],
    };
}

function usb(over: Partial<UsbDeviceDiag> = {}): UsbDeviceDiag {
    return {
        deviceName: "/dev/bus/usb/001/002", vendorId: 0x0fd9, productId: 0x80, vendorIdHex: "0fd9", productIdHex: "0080",
        productName: "Stream Deck", manufacturerName: "Elgato", serial: "", isElgato: true, knownStreamDeck: true,
        hasPermission: true, inSession: true, lastAttachError: "", ...over,
    };
}

type Listener = (ev: DeckLifecycleEvent) => void;

/** The plugin as the page uses it, its answers set per test. */
const plugin = {
    decks: [] as DeckInfo[],
    devices: [] as UsbDeviceDiag[],
    listeners: new Map<string, Listener>(),
    removed: 0,
    listDecks: vi.fn(async (): Promise<{ decks: DeckInfo[] }> => ({ decks: [...plugin.decks] })),
    listAllUsbDevices: vi.fn(async (): Promise<{ devices: UsbDeviceDiag[] }> => ({ devices: [...plugin.devices] })),
    requestPermission: vi.fn(async (): Promise<DeckPermissionResponse> => ({ granted: true, results: [] })),
    addListener: vi.fn(async (name: string, fn: Listener) => {
        plugin.listeners.set(name, fn);
        return { remove: async () => { plugin.removed++; } };
    }),
};

async function freshDb(): Promise<DatabaseService> {
    SecureStoragePlugin._store.clear();
    const db = new DatabaseService();
    await db.initialize();
    await addStreamDeckLayoutsTable(db);
    return db;
}

async function insertRow(db: DatabaseService, model: string, layout: string): Promise<void> {
    await db.rawRun("INSERT INTO streamdeck_layouts (model, layout, updated_at) VALUES (?, ?, ?)", [model, layout, AT]);
}

async function rowsOf(db: DatabaseService): Promise<Array<{ model: string; layout: string }>> {
    return db.rawQuery("SELECT model, layout FROM streamdeck_layouts ORDER BY model");
}

interface Deferred {
    promise: Promise<void>;
    resolve: () => void;
}

function deferred(): Deferred {
    let resolve: () => void = () => {};
    const promise = new Promise<void>((r) => { resolve = r; });
    return { promise, resolve };
}

/** A store over db whose first read waits for gate when one is given. */
function storeOver(db: DatabaseService, gate?: Promise<void>): DeckLayoutStore {
    const held: Pick<DatabaseService, "rawQuery" | "rawRun"> = {
        rawQuery: async (sql: string, params?: unknown[]) => {
            if (gate) await gate;
            return db.rawQuery(sql, params);
        },
        rawRun: (sql: string, params?: unknown[]) => db.rawRun(sql, params),
    };
    return new DeckLayoutStore(held, () => AT, () => {});
}

// ── Mount ────────────────────────────────────────────────────────────────────

let host: HTMLElement;
let app: { destroy(): void } | null = null;
let showPage: ReturnType<typeof vi.fn<(model: DeckModel, page: number) => void>>;
let listAlbums: ReturnType<typeof vi.fn<() => Promise<MediaAlbum[]>>>;

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 4; i++) await flush();
};

let bus: EventBus;

async function mountPage(store: DeckLayoutStore, waitLoad = true, extra: Record<string, unknown> = {}): Promise<void> {
    if (waitLoad) await store.load();
    else void store.load();
    bus = new EventBus();
    const env = {
        eventBus: bus,
        deckLayouts: store,
        streamDeckController: { showPage },
        mediaLibraryStore: { listRoots: async (): Promise<MediaRoot[]> => [ROOT], listAlbums },
        ...extra,
    };
    const c = await mount(OptionsStreamDeckKeysComponent, host, { env, props: {} });
    app = { destroy: () => c.__owl__.app.destroy() };
    await settle();
}

const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const qa = <T extends Element = HTMLElement>(sel: string) => [...host.querySelectorAll<T>(sel)];
const statusTexts = () => qa(".deck-keys__status [role=\"status\"]").map((p) => p.textContent?.trim() ?? "");
const alertText = () => q('[role="alert"]')?.textContent?.trim() ?? "";
const keyButtons = () => qa<HTMLButtonElement>(".deck-keys__key");
/** The page heads, one per page in order: each focuses its page. */
const tabs = () => qa<HTMLButtonElement>(".deck-keys__page-head");
/** The keys of page p, in the deck's order. */
const pageKeys = (p: number) => qa<HTMLButtonElement>(`#deck-keys-grid-${p} .deck-keys__key`);
const modelSelect = () => q<HTMLSelectElement>("select.deck-keys__select")!;
const buttonText = (label: string) => qa<HTMLButtonElement>("button").find((b) => b.textContent?.includes(label));
const sheetItem = (id: string) => q<HTMLButtonElement>(`.action-sheet [role="menuitem"][data-id="${id}"]`);

/** The popstate of the sheet's back over its own history entry. */
function popSheetEntry(): void {
    const rest = { ...(window.history.state ?? {}) };
    delete rest.actionSheet;
    window.history.replaceState(rest, "");
    window.dispatchEvent(new PopStateEvent("popstate", { state: rest }));
}

async function choose(id: string): Promise<void> {
    sheetItem(id)!.click();
    popSheetEntry();
    await settle();
}

async function pickModel(model: DeckModel): Promise<void> {
    const select = modelSelect();
    select.value = model;
    select.dispatchEvent(new Event("change"));
    await settle();
}

let db: DatabaseService;

beforeEach(async () => {
    __clearPluginMocks();
    plugin.decks = [];
    plugin.devices = [];
    plugin.listeners.clear();
    plugin.removed = 0;
    plugin.listDecks.mockClear();
    plugin.listAllUsbDevices.mockClear();
    plugin.requestPermission.mockReset();
    plugin.requestPermission.mockImplementation(async () => ({ granted: true, results: [] }));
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
    listAlbums = vi.fn(async (): Promise<MediaAlbum[]> => [...ALBUMS]);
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

describe("OptionsStreamDeckKeysComponent — model and status", () => {
    it("opens on the plugged model, else the first stored, else mk2", async () => {
        await mountPage(storeOver(db));
        expect(modelSelect().value).toBe("mk2");
        app!.destroy();
        host.replaceChildren();

        await insertRow(db, "mini", encodeLayout(buildProfile("music", "mini", ALBUMS)));
        await insertRow(db, "xl", encodeLayout(buildProfile("music", "xl", ALBUMS)));
        await mountPage(storeOver(db));
        // xl comes before mini in the editor's order.
        expect(modelSelect().value).toBe("xl");
        app!.destroy();
        host.replaceChildren();

        plugin.decks = [deck("neo"), deck("mk2")];
        await mountPage(storeOver(db));
        expect(modelSelect().value).toBe("neo");
        const options = [...modelSelect().options];
        expect(options.slice(0, 2).map((o) => o.value)).toEqual(["mk2", "neo"]);
        expect(options[1].textContent).toBe(t("streamdeck.keys.model_plugged", { name: DECK_MODEL_NAMES.neo }));
        expect(options.map((o) => o.value).sort()).toEqual(["mini", "mk2", "neo", "original_v1", "original_v2", "plus", "xl", "xl_v2"]);
    });

    it("edits wait for the stored layouts and never overwrite them with the default", async () => {
        const music = encodeLayout(buildProfile("music", "xl", ALBUMS));
        await insertRow(db, "xl", music);
        const gate = deferred();
        const store = storeOver(db, gate.promise);
        const save = vi.spyOn(store, "save");
        await mountPage(store, false);

        expect(statusTexts()).toEqual([t("streamdeck.keys.loading")]);
        const controls = qa<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>("button, select, input")
            .filter((el) => !el.closest(".heading-stub"));
        expect(controls.length).toBeGreaterThan(5);
        expect(controls.every((el) => el.disabled)).toBe(true);
        buttonText(t("streamdeck.keys.profile.music"))?.click();
        keyButtons()[0]?.click();
        await settle();
        expect(sheetItem("apply")).toBeNull();
        expect(save).not.toHaveBeenCalled();

        gate.resolve();
        await settle();
        expect(modelSelect().value).toBe("xl");
        expect(keyButtons()).toHaveLength(keyCountOf("xl"));
        expect(keyButtons()[0].getAttribute("aria-label")).toContain(t("streamdeck.keys.action.media_previous"));
        expect(save).not.toHaveBeenCalled();
        expect(await rowsOf(db)).toEqual([{ model: "xl", layout: music }]);
    });

    it("says when the model is not plugged in", async () => {
        plugin.decks = [deck("mk2")];
        await mountPage(storeOver(db));
        expect(statusTexts()[0]).toBe(t("streamdeck.keys.status_plugged"));
        await pickModel("mini");
        expect(statusTexts()[0]).toBe(t("streamdeck.keys.status_unplugged", { name: DECK_MODEL_NAMES.mini }));
        plugin.decks = [deck("mk2"), deck("mini")];
        plugin.listeners.get("deckConnected")!({ deckId: "D-mini" });
        await settle();
        expect(statusTexts()[0]).toBe(t("streamdeck.keys.status_plugged"));
    });

    it("says when a Stream Deck is attached without USB permission, and asks for it", async () => {
        plugin.devices = [usb({ hasPermission: false, inSession: false })];
        await mountPage(storeOver(db));
        expect(statusTexts()).toContain(t("streamdeck.keys.status_no_permission"));
        const ask = buttonText(t("streamdeck.keys.ask_permission"))!;
        expect(ask).toBeDefined();
        plugin.devices = [usb({ hasPermission: true })];
        plugin.decks = [deck("mk2")];
        const reads = plugin.listAllUsbDevices.mock.calls.length;
        ask.click();
        await settle();
        expect(plugin.requestPermission).toHaveBeenCalledTimes(1);
        expect(plugin.listAllUsbDevices.mock.calls.length).toBeGreaterThan(reads);
        expect(statusTexts()).not.toContain(t("streamdeck.keys.status_no_permission"));
        expect(statusTexts()[0]).toBe(t("streamdeck.keys.status_plugged"));

        plugin.devices = [usb({ hasPermission: false })];
        plugin.listeners.get("permissionDenied")!({ deckId: "" });
        await settle();
        expect(statusTexts()).toContain(t("streamdeck.keys.status_no_permission"));

        plugin.requestPermission.mockImplementation(async () => { throw new Error("no activity"); });
        buttonText(t("streamdeck.keys.ask_permission"))!.click();
        await settle();
        expect(alertText()).toBe(t("streamdeck.keys.permission_failed"));
    });

    it("removes its plugin listeners on unmount", async () => {
        await mountPage(storeOver(db));
        expect([...plugin.listeners.keys()].sort()).toEqual(["deckConnected", "deckDisconnected", "permissionDenied"]);
        app!.destroy();
        app = null;
        await settle();
        expect(plugin.removed).toBe(3);
    });

    it("the layout line is absent for a stored layout and says default otherwise", async () => {
        await insertRow(db, "mk2", encodeLayout(buildProfile("music", "mk2", ALBUMS)));
        await mountPage(storeOver(db));
        expect(statusTexts()).toEqual([t("streamdeck.keys.status_unplugged", { name: DECK_MODEL_NAMES.mk2 })]);
        await pickModel("mini");
        expect(statusTexts()).toEqual([
            t("streamdeck.keys.status_unplugged", { name: DECK_MODEL_NAMES.mini }),
            t("streamdeck.keys.status_default"),
        ]);
    });

    it("says when the stored layout is unreadable", async () => {
        await insertRow(db, "mk2", "{not json");
        await mountPage(storeOver(db));
        // An unreadable row is not a stored layout: mk2 is opened as the default model.
        expect(modelSelect().value).toBe("mk2");
        expect(statusTexts()).toContain(t("streamdeck.keys.status_invalid"));
        expect(keyButtons()[0].getAttribute("aria-label")).toContain(t("streamdeck.keys.action.note_new"));
    });
});

describe("OptionsStreamDeckKeysComponent — profiles", () => {
    it("applying Music after confirmation saves it and paints the deck", async () => {
        plugin.decks = [deck("mk2")];
        const store = storeOver(db);
        const save = vi.spyOn(store, "save");
        await mountPage(store);
        buttonText(t("streamdeck.keys.profile.music"))!.click();
        await settle();
        expect(q('.action-sheet [role="dialog"]')?.textContent)
            .toContain(t("streamdeck.keys.apply_title", { profile: t("streamdeck.keys.profile.music") }));
        // « Appliquer » is a framed button, with no check mark.
        expect(sheetItem("apply")?.classList.contains("action-sheet__item--primary")).toBe(true);
        expect(sheetItem("apply")?.textContent?.trim()).toBe(t("streamdeck.keys.apply"));
        await choose("apply");
        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0]).toEqual(buildProfile("music", "mk2", ALBUMS));
        expect(showPage).toHaveBeenLastCalledWith("mk2", 0);
        expect(await rowsOf(db)).toEqual([{ model: "mk2", layout: encodeLayout(buildProfile("music", "mk2", ALBUMS)) }]);
        expect(q(".action-sheet")).toBeNull();
        expect(qa('[role="status"]').some((p) => p.textContent === t("streamdeck.keys.saved"))).toBe(true);
        expect(statusTexts()).toEqual([t("streamdeck.keys.status_plugged")]);
    });

    it("cancelling the confirmation changes nothing", async () => {
        const store = storeOver(db);
        const save = vi.spyOn(store, "save");
        await mountPage(store);
        buttonText(t("streamdeck.keys.profile.mixed"))!.click();
        await settle();
        q<HTMLButtonElement>(".action-sheet__cancel")!.click();
        popSheetEntry();
        await settle();
        expect(q(".action-sheet")).toBeNull();
        expect(save).not.toHaveBeenCalled();
        expect(showPage).not.toHaveBeenCalled();
        expect(await rowsOf(db)).toEqual([]);
    });

    it("reset erases the row", async () => {
        await insertRow(db, "mk2", encodeLayout(buildProfile("music", "mk2", ALBUMS)));
        await mountPage(storeOver(db));
        buttonText(t("streamdeck.keys.reset"))!.click();
        await settle();
        expect(q('.action-sheet [role="dialog"]')?.textContent)
            .toContain(t("streamdeck.keys.reset_title", { name: DECK_MODEL_NAMES.mk2 }));
        await choose("reset");
        expect(await rowsOf(db)).toEqual([]);
        expect(statusTexts()).toContain(t("streamdeck.keys.status_default"));
        expect(keyButtons()[0].getAttribute("aria-label")).toContain(t("streamdeck.keys.action.note_new"));
        expect(showPage).toHaveBeenLastCalledWith("mk2", 0);
    });
});

describe("OptionsStreamDeckKeysComponent — pages", () => {
    it("every page is shown, one under the other, its number and name on its head, the first focused", async () => {
        await insertRow(db, "mini", encodeLayout(buildProfile("music", "mini", ALBUMS)));
        await mountPage(storeOver(db));
        expect(q('[role="tablist"]')).toBeNull();
        expect(qa(".deck-keys__page")).toHaveLength(2);
        expect(tabs().map((b) => b.querySelector(".deck-keys__page-number")?.textContent)).toEqual(["1", "2"]);
        expect(tabs().map((b) => b.querySelector(".deck-keys__page-name")?.textContent)).toEqual([
            t("streamdeck.keys.page_tab", { page: 1 }),
            t("streamdeck.keys.page_tab", { page: 2 }),
        ]);
        expect(tabs().map((b) => b.getAttribute("aria-current"))).toEqual(["true", "false"]);
        expect(pageKeys(0)).toHaveLength(6);
        expect(pageKeys(1)).toHaveLength(6);
        expect(keyButtons()).toHaveLength(12);
        // The page keys read as on the deck, their page among the pages.
        const next = pageKeys(1).find((b) => b.getAttribute("aria-label")?.includes(t("streamdeck.keys.action.page_next")));
        expect(next?.querySelector(".deck-keys__label")?.textContent).toBe("2/2");
    });

    it("a page head focuses its page and shows it on the deck; a key of another page focuses it too", async () => {
        await insertRow(db, "mini", encodeLayout(buildProfile("music", "mini", ALBUMS)));
        await mountPage(storeOver(db));
        tabs()[1].click();
        await settle();
        expect(showPage).toHaveBeenLastCalledWith("mini", 1);
        expect(tabs().map((b) => b.getAttribute("aria-current"))).toEqual(["false", "true"]);
        expect(pageKeys(1)[0].getAttribute("aria-label"))
            .toContain(t("streamdeck.keys.action_album_named", { name: "Comptines" }));
        expect(qa(".deck-keys__page--focused").map((s) => s.getAttribute("data-page"))).toEqual(["1"]);
        pageKeys(0)[1].click();
        await settle();
        expect(showPage).toHaveBeenLastCalledWith("mini", 0);
        expect(tabs().map((b) => b.getAttribute("aria-current"))).toEqual(["true", "false"]);
        expect(pageKeys(0)[1].classList.contains("deck-keys__key--selected")).toBe(true);
        expect(q("#deck-keys-panel-title")?.closest(".deck-keys__page")?.getAttribute("data-page")).toBe("0");
    });

    it("add, move, rename and remove pages", async () => {
        await mountPage(storeOver(db));
        buttonText(t("streamdeck.keys.page_add"))!.click();
        await settle();
        expect(tabs()).toHaveLength(2);
        expect(tabs()[1].getAttribute("aria-current")).toBe("true");
        expect(showPage).toHaveBeenLastCalledWith("mk2", 1);
        const last = keyCountOf("mk2") - 1;
        expect(pageKeys(1)[last].getAttribute("aria-label")).toContain(t("streamdeck.keys.action.page_next"));

        const name = q<HTMLInputElement>("#deck-keys-page-name")!;
        expect(name.maxLength).toBe(24);
        name.value = "  Musique ";
        name.dispatchEvent(new Event("change"));
        await settle();
        expect(tabs()[1].querySelector(".deck-keys__page-name")?.textContent).toBe("Musique");

        buttonText(t("streamdeck.keys.page_before"))!.click();
        await settle();
        expect(tabs().map((b) => b.querySelector(".deck-keys__page-name")?.textContent)).toEqual(["Musique", t("streamdeck.keys.page_tab", { page: 2 })]);
        expect(tabs()[0].getAttribute("aria-current")).toBe("true");
        expect(buttonText(t("streamdeck.keys.page_before"))!.disabled).toBe(true);

        buttonText(t("streamdeck.keys.page_remove"))!.click();
        await settle();
        expect(q('.action-sheet [role="dialog"]')?.textContent).toContain(t("streamdeck.keys.page_remove_title", { page: 1 }));
        await choose("remove");
        expect(tabs()).toHaveLength(1);
        expect(buttonText(t("streamdeck.keys.page_remove"))!.disabled).toBe(true);
        const stored = (await rowsOf(db))[0];
        expect(JSON.parse(stored.layout).pages).toHaveLength(1);
    });

    it("a refused edit says why in the alert line and saves nothing", async () => {
        const full: DeckLayout = { v: 1, model: "mini", pages: [{ keys: new Array(6).fill({ action: "note_new" }) }] };
        await insertRow(db, "mini", encodeLayout(full));
        const store = storeOver(db);
        await mountPage(store);
        expect(modelSelect().value).toBe("mini");
        const save = vi.spyOn(store, "save");
        buttonText(t("streamdeck.keys.page_add"))!.click();
        await settle();
        expect(alertText()).toBe(t("streamdeck.keys.error_at_page", { page: 1, reason: t("streamdeck.keys.error.no_free_key") }));
        expect(save).not.toHaveBeenCalled();
        expect(tabs()).toHaveLength(1);
        expect(await rowsOf(db)).toEqual([{ model: "mini", layout: encodeLayout(full) }]);
    });

    it("says why the add page button is disabled at ten pages", async () => {
        let l = defaultLayout("mk2");
        const { addPage } = await import("../services/streamdeck/deckLayoutEdit");
        for (let i = 1; i < 10; i++) {
            const r = addPage(l);
            if (!r.ok) throw new Error(r.error);
            l = r.layout;
        }
        await insertRow(db, "mk2", encodeLayout(l));
        await mountPage(storeOver(db));
        expect(tabs()).toHaveLength(10);
        expect(buttonText(t("streamdeck.keys.page_add"))!.disabled).toBe(true);
        expect(host.textContent).toContain(t("streamdeck.keys.page_max", { max: 10 }));
    });
});

/** A canvas whose image names what was drawn on it: its texts, whether it was rotated. */
function drawingCanvas(): void {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
        const drawn = { texts: [] as string[], rotated: false };
        (this as HTMLCanvasElement & { drawn?: typeof drawn }).drawn = drawn;
        return {
            font: "", textAlign: "", textBaseline: "", fillStyle: "",
            translate() {}, rotate() { drawn.rotated = true; }, fillRect() {}, drawImage() {},
            fillText(text: string) { if (text !== "") drawn.texts.push(text); },
            measureText: (text: string) => ({ width: text.length * 6 }),
        } as unknown as CanvasRenderingContext2D;
    } as unknown as typeof HTMLCanvasElement.prototype.getContext);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (this: HTMLCanvasElement, mime?: string) {
        const drawn = (this as HTMLCanvasElement & { drawn?: unknown }).drawn;
        return `data:${mime};base64,` + Buffer.from(JSON.stringify(drawn)).toString("base64");
    });
}

function drawnOf(src: string | null | undefined): { texts: string[]; rotated: boolean } {
    const s = src ?? "";
    return JSON.parse(Buffer.from(s.slice(s.indexOf(",") + 1), "base64").toString());
}

/** A player as the previews read it: a snapshot, and its subscribers. */
function fakePlayer(snap: PlayerSnapshot) {
    const subs = new Set<() => void>();
    return {
        current: snap,
        snapshot() { return this.current; },
        subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn); }; },
        emit() { for (const fn of subs) fn(); },
    };
}

describe("OptionsStreamDeckKeysComponent — the deck drawn as it is", () => {
    it("each key is the image the deck's renderer draws, page keys reading their page", async () => {
        drawingCanvas();
        await insertRow(db, "mini", encodeLayout(buildProfile("music", "mini", ALBUMS)));
        await mountPage(storeOver(db));
        const tiles = pageKeys(1).map((b) => b.querySelector<HTMLImageElement>("img.deck-keys__tile"));
        expect(tiles.every((img) => img?.getAttribute("src")?.startsWith("data:image/png;base64,"))).toBe(true);
        expect(tiles.every((img) => img?.getAttribute("alt") === "")).toBe(true);
        const next = pageKeys(1).find((b) => b.getAttribute("aria-label")?.includes(t("streamdeck.keys.action.page_next")));
        expect(drawnOf(next?.querySelector("img")?.getAttribute("src")).texts).toContain("2/2");
        expect(drawnOf(next?.querySelector("img")?.getAttribute("src")).rotated).toBe(false);
        // Drawn as an image, the face carries no text of its own.
        expect(next?.querySelector(".deck-keys__label")).toBeNull();
    });

    it("the Neo shows its strip between its touch points, each glowing in its LED colour", async () => {
        drawingCanvas();
        await pickModelAfterMount("neo");
        const strip = q<HTMLImageElement>(".deck-keys__strip");
        expect(drawnOf(strip?.getAttribute("src")).rotated).toBe(true);
        expect(drawnOf(strip?.getAttribute("src")).texts.join(" ")).toContain("-2:31");
        expect(strip?.getAttribute("alt")).toBe(t("streamdeck.keys.screen_sample"));
        const touches = qa(".deck-keys__neo .deck-keys__touch");
        expect(touches.map((el) => el.querySelector(".deck-keys__touch-label")?.textContent))
            .toEqual([t("streamdeck.keys.touch_previous"), t("streamdeck.keys.touch_next")]);
        expect(touches[0].getAttribute("role")).toBe("img");
        expect(touches[0].getAttribute("aria-label")).toBe(t("streamdeck.keys.touch_left", {
            action: t("streamdeck.keys.touch_previous"), light: t("streamdeck.keys.touch_glow"),
        }));
        expect(touches[1].querySelector(".deck-keys__touch-dot")?.getAttribute("style")).toContain("#be185d");
        // The LED settings turned off: both stay dark.
        bus.trigger(Events.STREAMDECK_NEO_LEDS, { settings: { ...NEO_LED_DEFAULTS, enabled: false } });
        await settle();
        expect(qa(".deck-keys__touch-dot--dark")).toHaveLength(2);
        expect(q(".deck-keys__plus")).toBeNull();
    });

    it("draws the screen once for all the pages, and again only when what it shows changes", async () => {
        drawingCanvas();
        const strips = () => (HTMLCanvasElement.prototype.toDataURL as unknown as { mock: { contexts: HTMLCanvasElement[] } })
            .mock.contexts.filter((c) => (c as HTMLCanvasElement & { drawn?: { rotated: boolean } }).drawn?.rotated).length;
        let l = defaultLayout("neo");
        const { addPage } = await import("../services/streamdeck/deckLayoutEdit");
        for (let i = 1; i < 3; i++) {
            const r = addPage(l);
            if (!r.ok) throw new Error(r.error);
            l = r.layout;
        }
        await insertRow(db, "neo", encodeLayout(l));
        const player = fakePlayer(emptySnapshot(Date.now()));
        await mountPage(storeOver(db), true, { mediaPlayer: player });
        expect(qa(".deck-keys__strip")).toHaveLength(3);
        expect(strips()).toBe(1);
        // The LED settings change: the page draws again, the strip shows the same thing.
        bus.trigger(Events.STREAMDECK_NEO_LEDS, { settings: { ...NEO_LED_DEFAULTS, colour: "white" } });
        await settle();
        expect(strips()).toBe(1);
        // Paused, so the time the strip shows stays the same from one render to the next.
        player.current = {
            ...emptySnapshot(Date.now()), phase: "live", playing: false, index: 0, count: 2, positionMs: 0, at: Date.now(),
            item: { fileName: "a.mp3", title: "Au clair de la lune", artist: null, kind: "audio", durationMs: 60_000 } as NowPlaying,
        };
        player.emit();
        await settle();
        expect(strips()).toBe(2);
        expect(qa(".deck-keys__strip").every((img) => drawnOf(img.getAttribute("src")).texts.join(" ").includes("Au clair"))).toBe(true);
    });

    it("the Plus shows its LCD and four dials, with the music playing once it plays", async () => {
        drawingCanvas();
        const player = fakePlayer(emptySnapshot(Date.now()));
        await pickModelAfterMount("plus", { mediaPlayer: player });
        expect(qa(".deck-keys__dial")).toHaveLength(4);
        expect(q(".deck-keys__dials")?.getAttribute("aria-label")).toBe(t("streamdeck.keys.dials", { count: 4 }));
        expect(q(".deck-keys__lcd")?.getAttribute("alt")).toBe(t("streamdeck.keys.screen_sample"));
        expect(drawnOf(q(".deck-keys__lcd")?.getAttribute("src")).texts).toContain(t("streamdeck.keys.sample_title"));
        player.current = {
            ...emptySnapshot(Date.now()), phase: "live", playing: true, index: 0, count: 2, positionMs: 0, at: Date.now(),
            item: { fileName: "a.mp3", title: "Au clair de la lune", artist: null, kind: "audio", durationMs: 60_000 } as NowPlaying,
        };
        player.emit();
        await settle();
        expect(q(".deck-keys__lcd")?.getAttribute("alt")).toBe(t("streamdeck.keys.screen_live"));
        expect(drawnOf(q(".deck-keys__lcd")?.getAttribute("src")).texts).toContain("Au clair de la lune");
        expect(q(".deck-keys__neo")).toBeNull();
    });

    it("a model without a screen shows its keys only", async () => {
        await mountPage(storeOver(db));
        expect(q(".deck-keys__neo")).toBeNull();
        expect(q(".deck-keys__plus")).toBeNull();
    });
});

describe("OptionsStreamDeckKeysComponent — live view", () => {
    const viewButtons = () => qa<HTMLButtonElement>(".deck-keys__view");
    const liveKeys = () => qa("#deck-keys-live-grid .deck-keys__live-key");

    it("« En direct » shows what the plugged deck shows now, and follows its changes", async () => {
        plugin.decks = [deck("mk2")];
        const mirror = new DeckMirror();
        mirror.keyWritten("D-mk2", 0, "jpeg", "AAAA");
        mirror.keyCleared("D-mk2", 1);
        const currentPage = vi.fn(() => 1);
        await mountPage(storeOver(db), true, { deckMirror: mirror, streamDeckController: { showPage, currentPage } });
        expect(viewButtons().map((b) => b.textContent)).toEqual([t("streamdeck.keys.view_preview"), t("streamdeck.keys.view_live")]);
        expect(viewButtons().map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
        viewButtons()[1].click();
        await settle();
        expect(viewButtons().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
        expect(qa(".deck-keys__stack")).toHaveLength(0);
        expect(q("#deck-keys-live-title")?.textContent).toBe(t("streamdeck.keys.live_title", { page: 2 }));
        expect(currentPage).toHaveBeenCalledWith("D-mk2");
        expect(liveKeys()).toHaveLength(15);
        expect(liveKeys()[0].querySelector("img")?.getAttribute("src")).toBe("data:image/jpeg;base64,AAAA");
        expect(liveKeys()[0].getAttribute("aria-label")).toBe(t("streamdeck.keys.live_key", {
            key: 1, row: 1, col: 1, state: t("streamdeck.keys.live_key_shown"),
        }));
        expect(liveKeys()[1].querySelector("img")).toBeNull();
        expect(liveKeys()[1].getAttribute("aria-label")).toContain(t("streamdeck.keys.live_key_black"));
        expect(liveKeys()[2].classList.contains("deck-keys__live-key--unknown")).toBe(true);
        mirror.keyWritten("D-mk2", 2, "jpeg", "BBBB");
        await settle();
        expect(liveKeys()[2].querySelector("img")?.getAttribute("src")).toBe("data:image/jpeg;base64,BBBB");
        // Another deck's change draws nothing new.
        mirror.keyWritten("D-other", 0, "jpeg", "CCCC");
        await settle();
        expect(liveKeys()[0].querySelector("img")?.getAttribute("src")).toBe("data:image/jpeg;base64,AAAA");
        viewButtons()[0].click();
        await settle();
        expect(qa(".deck-keys__stack")).toHaveLength(1);
    });

    it("turns a key back from the deck's pre-rotation, and shows the Neo's strip as written", async () => {
        const neo: DeckInfo = { ...deck("neo"), keyImage: { w: 96, h: 96, format: "jpeg", rotation: 180 }, infoBars: { w: 248, h: 58, count: 1 } };
        plugin.decks = [neo];
        const mirror = new DeckMirror();
        mirror.keyWritten("D-neo", 0, "jpeg", "AAAA");
        mirror.infoBarWritten("D-neo", 0, "SSSS");
        await mountPage(storeOver(db), true, { deckMirror: mirror });
        viewButtons()[1].click();
        await settle();
        expect(liveKeys()[0].querySelector("img")?.getAttribute("style")).toBe("transform: rotate(-180deg)");
        expect(q(".deck-keys__live .deck-keys__strip")?.getAttribute("src")).toBe("data:image/jpeg;base64,SSSS");
        expect(q("#deck-keys-live-title")?.textContent).toBe(t("streamdeck.keys.live_title_unknown"));
    });

    it("without a deck of the model plugged in, « En direct » says so and the preview stays", async () => {
        await mountPage(storeOver(db), true, { deckMirror: new DeckMirror() });
        expect(viewButtons()[1].disabled).toBe(true);
        expect(host.textContent).toContain(t("streamdeck.keys.live_unplugged", { name: DECK_MODEL_NAMES.mk2 }));
        viewButtons()[1].click();
        await settle();
        expect(q(".deck-keys__live")).toBeNull();
        expect(qa(".deck-keys__stack")).toHaveLength(1);
    });

    it("the deck unplugged while shown live, the preview comes back", async () => {
        plugin.decks = [deck("mk2")];
        await mountPage(storeOver(db), true, { deckMirror: new DeckMirror() });
        viewButtons()[1].click();
        await settle();
        expect(q(".deck-keys__live")).not.toBeNull();
        plugin.decks = [];
        plugin.listeners.get("deckDisconnected")?.({ deckId: "D-mk2" } as DeckLifecycleEvent);
        await settle();
        expect(q(".deck-keys__live")).toBeNull();
        expect(qa(".deck-keys__stack")).toHaveLength(1);
        expect(host.textContent).toContain(t("streamdeck.keys.live_unplugged", { name: DECK_MODEL_NAMES.mk2 }));
    });

    it("in the preview, the plugged deck's writes draw nothing again; shown live, they do", async () => {
        plugin.decks = [deck("mk2")];
        const mirror = new DeckMirror();
        const pages = vi.spyOn(OptionsStreamDeckKeysComponent.prototype, "pageViews");
        const live = vi.spyOn(OptionsStreamDeckKeysComponent.prototype, "liveView");
        await mountPage(storeOver(db), true, { deckMirror: mirror });
        const drawn = pages.mock.calls.length;
        for (let i = 0; i < 5; i++) mirror.keyWritten("D-mk2", i, "jpeg", "AAAA");
        await settle();
        expect(pages.mock.calls.length).toBe(drawn);
        expect(live).not.toHaveBeenCalled();
        viewButtons()[1].click();
        await settle();
        const liveDrawn = live.mock.calls.length;
        mirror.keyWritten("D-mk2", 0, "jpeg", "BBBB");
        await settle();
        expect(live.mock.calls.length).toBeGreaterThan(liveDrawn);
    });

    it("the deck plugged in again after an unplug leaves the preview shown: « En direct » is chosen again", async () => {
        plugin.decks = [deck("mk2")];
        await mountPage(storeOver(db), true, { deckMirror: new DeckMirror() });
        viewButtons()[1].click();
        await settle();
        plugin.decks = [];
        plugin.listeners.get("deckDisconnected")?.({ deckId: "D-mk2" } as DeckLifecycleEvent);
        await settle();
        plugin.decks = [deck("mk2")];
        plugin.listeners.get("deckConnected")?.({ deckId: "D-mk2" } as DeckLifecycleEvent);
        await settle();
        expect(viewButtons()[1].disabled).toBe(false);
        expect(q(".deck-keys__live")).toBeNull();
        expect(qa(".deck-keys__stack")).toHaveLength(1);
        expect(viewButtons().map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    });
});

/** Mounts the page, then picks model in the model picker. */
async function pickModelAfterMount(model: DeckModel, extra: Record<string, unknown> = {}): Promise<void> {
    await mountPage(storeOver(db), true, extra);
    await pickModel(model);
}

describe("OptionsStreamDeckKeysComponent — grid", () => {
    it("every key has its row, column and action in its label", async () => {
        await mountPage(storeOver(db));
        const labels = keyButtons().map((b) => b.getAttribute("aria-label"));
        expect(labels).toHaveLength(15);
        expect(labels[0]).toBe(t("streamdeck.keys.key_label", { key: 1, row: 1, col: 1, action: t("streamdeck.keys.action.note_new") }));
        expect(labels[1]).toBe(t("streamdeck.keys.key_label", { key: 2, row: 1, col: 2, action: t("streamdeck.keys.action.open_gallery") }));
        expect(labels[4]).toBe(t("streamdeck.keys.key_label", { key: 5, row: 1, col: 5, action: t("streamdeck.keys.action.note_add_location") }));
        expect(labels[5]).toBe(t("streamdeck.keys.key_label", { key: 6, row: 2, col: 1, action: t("streamdeck.keys.key_empty") }));
        expect(q("#deck-keys-grid-0")?.getAttribute("role")).toBe("group");
        expect(q("#deck-keys-grid-0")?.getAttribute("aria-label"))
            .toBe(t("streamdeck.keys.grid_label", { page: 1, rows: 3, cols: 5 }));
        // The note-page keys show their face in the editor, outside a note too.
        expect(keyButtons()[2].querySelector(".deck-keys__glyph")?.textContent).toBe("🎥");
        expect(keyButtons()[2].querySelector(".deck-keys__glyph")?.getAttribute("aria-hidden")).toBe("true");
    });

    it("a missing album says not found in its label and shows its badge", async () => {
        const layout = buildProfile("music", "mk2", [...ALBUMS, album("gone", "Disparu", "Disparu")]);
        await insertRow(db, "mk2", encodeLayout(layout));
        listAlbums.mockImplementation(async () => [...ALBUMS]);
        await mountPage(storeOver(db));
        const gone = layout.pages[0].keys.findIndex((k) => k?.action === "media_album" && k.album.name === "Disparu");
        expect(gone).toBeGreaterThan(0);
        const key = keyButtons()[gone];
        const action = t("streamdeck.keys.action_album_named", { name: "Disparu" });
        expect(key.getAttribute("aria-label")).toBe(t("streamdeck.keys.key_label", {
            key: gone + 1, row: Math.floor(gone / 5) + 1, col: (gone % 5) + 1,
            action: t("streamdeck.keys.key_missing", { action }),
        }));
        expect(key.querySelector(".deck-keys__badge")?.textContent).toBe("?");
        const found = keyButtons()[gone - 1];
        expect(found.querySelector(".deck-keys__badge")).toBeNull();
    });

    it("the XL grid keeps 8 columns of 48 px", async () => {
        plugin.decks = [deck("xl")];
        await mountPage(storeOver(db));
        const grid = q(".deck-keys__grid")!;
        expect(grid.getAttribute("style")).toContain("grid-template-columns: repeat(8, minmax(3rem, 1fr))");
        expect(keyButtons()).toHaveLength(32);
        const css = sheet("components/options/streamdeck/keys/options_streamdeck_keys_component.scss");
        expect(declsOf(css, ".deck-keys__grid-scroll")["overflow-x"]).toBe("auto");
        expect(declsOf(css, ".deck-keys__grid").display).toBe("grid");
    });
});

describe("OptionsStreamDeckKeysComponent — template and sheet", () => {
    const SOURCE = "src/components/options/streamdeck/keys/options_streamdeck_keys_component.ts";
    const markup = (readFileSync(SOURCE, "utf8").match(/static template = xml`([\s\S]*?)`;/)?.[1] ?? "")
        .replace(/<!--[\s\S]*?-->/g, "");
    const LETTER = /\p{L}/u;

    it("the template has no words outside t()", () => {
        expect(markup).toContain("deck-keys__grid");
        const text = markup.split(/<[^>"]*(?:"[^"]*"[^>"]*)*>/).map((s) => s.trim()).filter((s) => LETTER.test(s));
        expect(text).toEqual([]);
        // A component tag's props are expressions, not attributes: only HTML tags are read.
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

    const CSS = sheet("components/options/streamdeck/keys/options_streamdeck_keys_component.scss");

    it("controls are at least 48 px", () => {
        for (const sel of [".deck-keys__key", ".deck-keys__page-head", ".deck-keys__view", ".deck-keys__action", ".deck-keys__select", ".deck-keys__profile", ".deck-keys__name"]) {
            const d = declsOf(CSS, sel);
            expect(d["min-width"], sel).toBe("3rem");
            expect(d["min-height"], sel).toBe("3rem");
        }
    });

    it("colours come from theme variables except the deck previews", () => {
        const COLOUR_PROPS = ["color", "background", "background-color", "border", "border-color", "outline", "outline-color"];
        const faces = /^\.deck-keys__(key|glyph|label|badge|cover|deck|tile|touch|strip|lcd|dial|live-key)\b/;
        const fixed: string[] = [];
        for (const r of rules(CSS)) {
            if (faces.test(r.selector) && !r.selector.includes(":focus")) continue;
            for (const [prop, value] of r.props) {
                if (!COLOUR_PROPS.includes(prop)) continue;
                if (/#[0-9a-f]{3,8}\b|rgb|hsl/i.test(value)) fixed.push(`${r.selector} ${prop}: ${value}`);
            }
        }
        expect(fixed).toEqual([]);
        expect(declsOf(CSS, ".deck-keys__key:focus-visible").outline).toContain("var(--accent-color)");
        expect(declsOf(CSS, ".deck-keys__page-head[aria-current=true]")["border-color"]).toBe("var(--accent-color)");
        expect(declsOf(CSS, ".deck-keys__page--focused").border).toContain("var(--accent-color)");
    });
});
