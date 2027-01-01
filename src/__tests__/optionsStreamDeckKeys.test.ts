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
import { DRAG_PRESS_MS, DRAG_STICK_PX, OptionsStreamDeckKeysComponent, UNDO_MS } from "../components/options/streamdeck/keys/options_streamdeck_keys_component";
import { t } from "../i18n";
import type { DeckInfo, DeckLifecycleEvent, DeckModel, DeckPermissionResponse, UsbDeviceDiag } from "../plugins/streamDeckPlugin";
import { DatabaseService } from "../services/databaseService";
import type { MediaAlbum, MediaRoot } from "../services/media/mediaLibraryStore";
import { addStreamDeckLayoutsTable } from "../services/migrations/addStreamDeckLayoutsTable";
import { encodeLayout, type DeckKey, type DeckLayout } from "../services/streamdeck/deckLayout";
import { DECK_GRIDS, DECK_MODEL_NAMES, keyCountOf } from "../services/streamdeck/deckModels";
import { buildProfile, defaultLayout } from "../services/streamdeck/deckProfiles";
import { DeckLayoutStore } from "../services/streamdeck/deckLayoutStore";
import { declsOf, rules, sheet } from "./themeSheets";
import { Events } from "../constants/events";
import { emptySnapshot, type PlayerSnapshot } from "../services/media/mediaPlayerService";
import type { NowPlaying } from "../plugins/mediaPlayerPlugin";
import { NEO_LED_DEFAULTS } from "../services/streamdeck/neoLeds";
import { DeckMirror } from "../services/streamdeck/deckMirror";
import { DeckScreenInput, type DeckInputName } from "../services/streamdeck/deckScreenInput";
import { LIVE_HOLD_MS } from "../services/streamdeck/deckLivePad";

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
const savedText = () => q(".deck-keys__saved")?.textContent?.trim() ?? "";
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
        // The layout shown has no page 2: the key names no action, only what it shows.
        expect(liveKeys()[0].getAttribute("aria-label")).toBe(t("streamdeck.keys.live_press", {
            action: t("streamdeck.keys.live_action_unknown"),
            where: t("streamdeck.keys.live_key", { key: 1, row: 1, col: 1, state: t("streamdeck.keys.live_key_shown") }),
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

describe("OptionsStreamDeckKeysComponent — pressing the live deck", () => {
    const viewButtons = () => qa<HTMLButtonElement>(".deck-keys__view");
    const liveKeys = () => qa<HTMLButtonElement>("#deck-keys-live-grid .deck-keys__live-key");
    const waitHold = () => new Promise((r) => setTimeout(r, LIVE_HOLD_MS + 60));
    let vibrate: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vibrate = vi.fn(() => true);
        Object.defineProperty(navigator, "vibrate", { value: vibrate, configurable: true, writable: true });
    });

    afterEach(() => {
        delete (navigator as { vibrate?: unknown }).vibrate;
    });

    /** A screen input whose every event of the deck's five inputs is recorded, as « name field=value ». */
    function recordingInput() {
        const input = new DeckScreenInput();
        const seen: Array<[DeckInputName, Record<string, unknown>]> = [];
        for (const name of ["keyChanged", "neoTouched", "dialRotated", "dialPressed", "lcdTouched"] as const) {
            input.addListener(name, (ev) => {
                const { atMs: _a, ...rest } = ev as unknown as Record<string, unknown>;
                seen.push([name, rest]);
            });
        }
        return { input, seen };
    }

    async function mountLive(decks: DeckInfo[], model?: DeckModel, extra: Record<string, unknown> = {}) {
        plugin.decks = decks;
        const { input, seen } = recordingInput();
        const mirror = new DeckMirror();
        await mountPage(storeOver(db), true, { deckMirror: mirror, deckScreenInput: input, streamDeckController: { showPage, currentPage: () => 0 }, ...extra });
        if (model) await pickModel(model);
        viewButtons()[1].click();
        await settle();
        return { input, seen, mirror };
    }

    /** The page unmounted, as the way to another screen does. */
    function unmountPage(): void {
        app?.destroy();
        app = null;
        host.innerHTML = "";
    }

    const key = (index: number, pressed: boolean, deckId = "D-mk2") => ["keyChanged", { deckId, key: index, pressed, onScreen: true }];

    it("a tap on a key sends its press and its release through the deck's input; the key sinks and the phone ticks", async () => {
        const { seen } = await mountLive([deck("mk2")]);
        const k = liveKeys()[0];
        expect(k.tagName).toBe("BUTTON");
        // The Notes profile's first key: a new note.
        expect(k.getAttribute("aria-label")).toBe(t("streamdeck.keys.live_press", {
            action: t("streamdeck.keys.action.note_new"),
            where: t("streamdeck.keys.live_key", { key: 1, row: 1, col: 1, state: t("streamdeck.keys.live_key_unknown") }),
        }));
        pointer("pointerdown", 10, 10, k);
        await settle();
        expect(liveKeys()[0].classList.contains("deck-keys__live--pressed")).toBe(true);
        expect(seen).toEqual([]);
        pointer("pointerup", 11, 10);
        // The click the lift brings is not a second press.
        k.click();
        await settle();
        expect(seen).toEqual([key(0, true), key(0, false)]);
        expect(vibrate).toHaveBeenCalledTimes(1);
        expect(liveKeys()[0].classList.contains("deck-keys__live--pressed")).toBe(false);
    });

    it("a key held LIVE_HOLD_MS is pressed while held and released at the lift; a finger that moves sooner scrolls", async () => {
        const { seen } = await mountLive([deck("mk2")]);
        pointer("pointerdown", 10, 10, liveKeys()[4]);
        await waitHold();
        expect(seen).toEqual([key(4, true)]);
        pointer("pointerup", 10, 10);
        expect(seen).toEqual([key(4, true), key(4, false)]);
        pointer("pointerdown", 10, 10, liveKeys()[2]);
        pointer("pointermove", 10, 40);
        await waitHold();
        pointer("pointerup", 10, 40);
        expect(seen).toHaveLength(2);
    });

    it("Enter or Space presses a key, Shift+Enter holds it; a screen reader's click presses it", async () => {
        const { seen } = await mountLive([deck("mk2")]);
        const k = liveKeys()[1];
        k.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        k.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
        await settle();
        expect(seen).toEqual([key(1, true), key(1, false), key(1, true), key(1, false)]);
        seen.length = 0;
        k.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
        expect(seen).toEqual([key(1, true)]);
        await waitHold();
        expect(seen).toEqual([key(1, true), key(1, false)]);
        seen.length = 0;
        await new Promise((r) => setTimeout(r, 450));
        liveKeys()[3].click();
        expect(seen).toEqual([key(3, true), key(3, false)]);
    });

    it("in the preview, a tap on a key presses nothing on the deck", async () => {
        plugin.decks = [deck("mk2")];
        const { input, seen } = recordingInput();
        await mountPage(storeOver(db), true, { deckMirror: new DeckMirror(), deckScreenInput: input });
        const k = pageKeys(0)[0];
        pointer("pointerdown", 10, 10, k);
        pointer("pointerup", 10, 10);
        k.click();
        k.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        await settle();
        expect(seen).toEqual([]);
        expect(qa("#deck-keys-live-grid")).toHaveLength(0);
    });

    it("the Neo's touch points are buttons that tap the touch points", async () => {
        const { seen } = await mountLive([deck("neo")], "neo");
        const touches = qa<HTMLButtonElement>(".deck-keys__live .deck-keys__live-touch");
        expect(touches.map((b) => b.getAttribute("aria-label"))).toEqual([
            t("streamdeck.keys.live_touch_left", { action: t("streamdeck.keys.touch_previous") }),
            t("streamdeck.keys.live_touch_right", { action: t("streamdeck.keys.touch_next") }),
        ]);
        touches[1].click();
        await settle();
        expect(seen).toEqual([
            ["neoTouched", { deckId: "D-neo", index: 1, pressed: true, onScreen: true }],
            ["neoTouched", { deckId: "D-neo", index: 1, pressed: false, onScreen: true }],
        ]);
        expect(vibrate).toHaveBeenCalledTimes(1);
    });

    it("while the controller refuses presses from the screen, a key or a touch point sends nothing, neither sinks nor ticks, and the page says why", async () => {
        let refusing = true;
        const controller = { showPage, currentPage: () => 0, screenPressesRefused: () => refusing };
        const { seen } = await mountLive([deck("neo")], "neo", { streamDeckController: controller });
        const k = liveKeys()[0];
        pointer("pointerdown", 10, 10, k);
        await settle();
        expect(liveKeys()[0].classList.contains("deck-keys__live--pressed")).toBe(false);
        pointer("pointerup", 10, 10);
        k.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        qa<HTMLButtonElement>(".deck-keys__live .deck-keys__live-touch")[1].click();
        await settle();
        expect(seen).toEqual([]);
        expect(vibrate).not.toHaveBeenCalled();
        expect(qa(".deck-keys__live--pressed")).toHaveLength(0);
        expect(savedText()).toBe(t("streamdeck.keys.live_refused"));
        // Refused no longer: the next tap goes out and the word goes.
        refusing = false;
        qa<HTMLButtonElement>(".deck-keys__live .deck-keys__live-touch")[1].click();
        await settle();
        expect(seen).toHaveLength(2);
        expect(savedText()).toBe("");
    });

    it("a Plus dial turns by a drag or the arrows, and is pressed by a tap or Enter", async () => {
        const plus: DeckInfo = { ...deck("plus"), dialCount: 4, lcd: { w: 800, h: 100 } };
        const { seen } = await mountLive([plus], "plus");
        const dials = qa<HTMLButtonElement>(".deck-keys__live .deck-keys__live-dial");
        expect(dials).toHaveLength(4);
        expect(dials[2].getAttribute("aria-label")).toBe(t("streamdeck.keys.live_dial", { dial: 3 }));
        vi.spyOn(dials[2], "getBoundingClientRect").mockReturnValue(fakeRect(100, 100, 48, 48));
        pointer("pointerdown", 124, 124, dials[2]);
        pointer("pointermove", 124 + 60, 126);
        pointer("pointerup", 124 + 60, 126);
        dials[2].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
        dials[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        pointer("pointerdown", 124, 124, dials[2]);
        pointer("pointerup", 125, 124);
        await settle();
        const on = { deckId: "D-plus", onScreen: true };
        expect(seen).toEqual([
            ["dialRotated", { ...on, dial: 2, delta: 2 }],
            ["dialRotated", { ...on, dial: 2, delta: -1 }],
            ["dialPressed", { ...on, dial: 0, pressed: true }],
            ["dialPressed", { ...on, dial: 0, pressed: false }],
            ["dialPressed", { ...on, dial: 2, pressed: true }],
            ["dialPressed", { ...on, dial: 2, pressed: false }],
        ]);
    });

    it("the Plus strip takes a tap, a hold and a swipe, in the strip's pixels, and the side arrows", async () => {
        const plus: DeckInfo = { ...deck("plus"), dialCount: 4, lcd: { w: 800, h: 100 } };
        const { seen } = await mountLive([plus], "plus");
        const lcd = q<HTMLButtonElement>(".deck-keys__live .deck-keys__live-lcd")!;
        expect(lcd.getAttribute("aria-label")).toBe(t("streamdeck.keys.live_lcd"));
        vi.spyOn(lcd, "getBoundingClientRect").mockReturnValue(fakeRect(0, 200, 400, 50));
        pointer("pointerdown", 200, 225, lcd);
        pointer("pointerup", 200, 225);
        pointer("pointerdown", 100, 210, lcd);
        await waitHold();
        pointer("pointerup", 100, 210);
        pointer("pointerdown", 50, 225, lcd);
        pointer("pointermove", 200, 225);
        pointer("pointerup", 350, 225);
        lcd.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
        await settle();
        const on = { deckId: "D-plus", onScreen: true };
        expect(seen).toEqual([
            ["lcdTouched", { ...on, type: "short", x: 400, y: 50 }],
            ["lcdTouched", { ...on, type: "long", x: 200, y: 20 }],
            ["lcdTouched", { ...on, type: "drag", x: 100, y: 50, xEnd: 700, yEnd: 50 }],
            ["lcdTouched", { ...on, type: "drag", x: 500, y: 50, xEnd: 300, yEnd: 50 }],
        ]);
    });

    it("back on the editor's entry after a screen a key opened, the live view shows again; a fresh entry opens the preview", async () => {
        await mountLive([deck("mini"), deck("neo")], "neo");
        expect(window.history.state).toMatchObject({ deckKeysView: { view: "live", model: "neo" } });
        // A key that opens a screen pushes its entry; the way back unmounts it and mounts the editor again.
        unmountPage();
        await mountPage(storeOver(db), true, { deckMirror: new DeckMirror(), deckScreenInput: new DeckScreenInput() });
        expect(modelSelect().value).toBe("neo");
        expect(q(".deck-keys__live")).not.toBeNull();
        expect(viewButtons().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
        unmountPage();
        window.history.replaceState({}, "");
        await mountPage(storeOver(db), true, { deckMirror: new DeckMirror(), deckScreenInput: new DeckScreenInput() });
        expect(modelSelect().value).toBe("mini");
        expect(q(".deck-keys__live")).toBeNull();
    });

    it("back on the entry with the deck gone, the preview shows", async () => {
        await mountLive([deck("mk2")]);
        unmountPage();
        plugin.decks = [];
        await mountPage(storeOver(db), true, { deckMirror: new DeckMirror(), deckScreenInput: new DeckScreenInput() });
        expect(q(".deck-keys__live")).toBeNull();
        expect(qa(".deck-keys__stack")).toHaveLength(1);
        expect(window.history.state).toMatchObject({ deckKeysView: { view: "preview", model: "mk2" } });
    });

    it("a key held when the view goes back to the preview gets its release", async () => {
        const { seen } = await mountLive([deck("mk2")]);
        pointer("pointerdown", 10, 10, liveKeys()[0]);
        await waitHold();
        viewButtons()[0].click();
        await settle();
        expect(seen).toEqual([key(0, true), key(0, false)]);
        pointer("pointerup", 10, 10);
        expect(seen).toHaveLength(2);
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
        for (const sel of [".deck-keys__key", ".deck-keys__page-head", ".deck-keys__view", ".deck-keys__action", ".deck-keys__select", ".deck-keys__profile", ".deck-keys__name", ".deck-keys__live-touch", ".deck-keys__live-dial"]) {
            const d = declsOf(CSS, sel);
            expect(d["min-width"], sel).toBe("3rem");
            expect(d["min-height"], sel).toBe("3rem");
        }
    });

    it("colours come from theme variables except the deck previews", () => {
        const COLOUR_PROPS = ["color", "background", "background-color", "border", "border-color", "outline", "outline-color"];
        const faces = /^\.deck-keys__(key|glyph|label|badge|cover|deck|tile|touch|strip|lcd|dial|live-key|live-lcd)\b/;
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

// ── Drag and drop ────────────────────────────────────────────────────────────

/** A pointer event as the WebView sends it: jsdom has no PointerEvent, so a mouse event carries its fields. */
function pointer(type: string, x: number, y: number, target: EventTarget = document): MouseEvent {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
    Object.defineProperties(ev, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: "touch" } });
    target.dispatchEvent(ev);
    return ev;
}

const held = () => new Promise((r) => setTimeout(r, DRAG_PRESS_MS + 60));

/** A key of the Mini told apart by its label. */
function lettered(label: string): DeckKey {
    return { action: "note_new", label };
}

/** Two Mini pages: A B C _ _ › and D E F G H ‹. */
function twoPages(): DeckLayout {
    return {
        v: 1, model: "mini",
        pages: [
            { keys: [lettered("A"), lettered("B"), lettered("C"), null, null, { action: "page_next" }] },
            { keys: [lettered("D"), lettered("E"), lettered("F"), lettered("G"), lettered("H"), { action: "page_previous" }] },
        ],
    };
}

/** The labels of the stored Mini layout, page by page, "_" for an empty key, ">" and "<" for the page keys. */
async function storedLetters(): Promise<string[]> {
    const row = (await rowsOf(db)).find((r) => r.model === "mini");
    const layout = JSON.parse(row?.layout ?? "null") as DeckLayout | null;
    return (layout?.pages ?? []).map((p) => p.keys.map((k) => {
        if (k === null) return "_";
        if (k.action === "page_next") return ">";
        if (k.action === "page_previous") return "<";
        return k.label ?? "?";
    }).join(" "));
}

/**
 * A layout engine for jsdom, which lays nothing out: the body is a 360 x
 * 800 viewport scrolled by its scrollTop; page p of the stack starts at
 * PAGE_TOP + p * PAGE_H, its title band takes the first TITLE_H px, and
 * its grid sits at GRID_LEFT, GRID_TOP in it, shifted left by its
 * scroller's scrollLeft; key i of a grid of `cols` columns sits at
 * (i % cols, i / cols) * (KEY + GAP) in it, KEY px square. A key's box
 * (getBoundingClientRect, elementFromPoint) is where it is PAINTED: its
 * rest box moved by the translate() of its inline transform. Its
 * offset* values are its layout, which no transform moves, offsetParent
 * its grid.
 */
const FAKE = { KEY: 50, GAP: 10, PAGE_TOP: 100, PAGE_H: 400, TITLE_H: 60, GRID_LEFT: 20, GRID_TOP: 80, VIEW_W: 360, VIEW_H: 800 };

function fakeRect(left: number, top: number, width: number, height: number): DOMRect {
    return { left, top, right: left + width, bottom: top + height, x: left, y: top, width, height, toJSON() { return { left, top, width, height }; } } as DOMRect;
}

function fakeCols(): number {
    return DECK_GRIDS[(modelSelect()?.value ?? "mini") as DeckModel].cols;
}

function fakeKeyOffset(el: HTMLElement): { left: number; top: number } {
    const i = Number(el.dataset.key);
    const cols = fakeCols();
    return { left: (i % cols) * (FAKE.KEY + FAKE.GAP), top: Math.floor(i / cols) * (FAKE.KEY + FAKE.GAP) };
}

function fakePageTop(page: Element): number {
    const p = Number((page as HTMLElement).dataset.page);
    const body = page.closest<HTMLElement>(".deck-keys__body");
    return FAKE.PAGE_TOP + p * FAKE.PAGE_H - (body?.scrollTop ?? 0);
}

function fakeGridRect(grid: HTMLElement): DOMRect {
    const page = grid.closest(".deck-keys__page[data-page]")!;
    const cols = fakeCols();
    const rows = Math.ceil(grid.querySelectorAll(".deck-keys__key").length / cols);
    const scroller = grid.parentElement!;
    return fakeRect(FAKE.GRID_LEFT - scroller.scrollLeft, fakePageTop(page) + FAKE.GRID_TOP,
        cols * (FAKE.KEY + FAKE.GAP) - FAKE.GAP, rows * (FAKE.KEY + FAKE.GAP) - FAKE.GAP);
}

/** The translate() of el's inline transform, 0 for none or a scale. */
function fakeShift(el: HTMLElement): { x: number; y: number } {
    const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(el.style.transform);
    return m ? { x: parseFloat(m[1]), y: parseFloat(m[2]) } : { x: 0, y: 0 };
}

function fakeBox(el: Element): DOMRect {
    if (!(el instanceof HTMLElement) || !el.closest(".deck-keys__stack")) {
        return el instanceof HTMLElement && el.classList.contains("deck-keys__body")
            ? fakeRect(0, 0, FAKE.VIEW_W, FAKE.VIEW_H) : fakeRect(0, 0, 0, 0);
    }
    if (el.matches(".deck-keys__page[data-page]")) return fakeRect(0, fakePageTop(el), FAKE.VIEW_W, FAKE.PAGE_H - 20);
    if (el.matches(".deck-keys__page-title")) return fakeRect(0, fakePageTop(el.closest(".deck-keys__page")!), FAKE.VIEW_W, FAKE.TITLE_H);
    if (el.matches(".deck-keys__grid")) return fakeGridRect(el);
    if (el.matches(".deck-keys__grid-scroll")) {
        const g = fakeGridRect(el.querySelector<HTMLElement>(".deck-keys__grid")!);
        return fakeRect(FAKE.GRID_LEFT, g.top, Math.min(g.width, FAKE.VIEW_W - 2 * FAKE.GRID_LEFT), g.height);
    }
    if (el.matches(".deck-keys__key[data-key]")) {
        const g = fakeGridRect(el.closest<HTMLElement>(".deck-keys__grid")!);
        const o = fakeKeyOffset(el);
        const s = fakeShift(el);
        return fakeRect(g.left + o.left + s.x, g.top + o.top + s.y, FAKE.KEY, FAKE.KEY);
    }
    return fakeRect(0, 0, 0, 0);
}

const inBox = (r: DOMRect, x: number, y: number) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

/** What the browser's hit test finds at x, y: the painted key on top, else the grid, the title, the page, the body. */
function fakeHit(x: number, y: number): Element | null {
    const keys = [...document.querySelectorAll<HTMLElement>(".deck-keys__stack .deck-keys__key")].reverse();
    const key = keys.find((k) => inBox(fakeBox(k), x, y));
    if (key) return key;
    for (const sel of [".deck-keys__stack .deck-keys__grid", ".deck-keys__stack .deck-keys__page-title", ".deck-keys__stack .deck-keys__page"]) {
        const el = [...document.querySelectorAll(sel)].find((e) => inBox(fakeBox(e), x, y));
        if (el) return el;
    }
    return document.querySelector(".deck-keys__body");
}

/** The centre of el's box where it sits at rest (a key without its slide). */
function restPoint(el: Element): { x: number; y: number } {
    const saved = el instanceof HTMLElement ? el.style.transform : "";
    if (el instanceof HTMLElement) el.style.transform = "";
    const r = fakeBox(el);
    if (el instanceof HTMLElement) el.style.transform = saved;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

describe("OptionsStreamDeckKeysComponent — drag and drop", () => {
    beforeEach(() => {
        Object.defineProperty(document, "elementFromPoint", { configurable: true, value: vi.fn(fakeHit) });
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return fakeBox(this); });
        vi.spyOn(Element.prototype, "scrollTop", "get").mockReturnValue(0);
        vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(() => {});
        vi.spyOn(Element.prototype, "scrollLeft", "get").mockReturnValue(0);
        vi.spyOn(Element.prototype, "scrollLeft", "set").mockImplementation(() => {});
        const isKey = (el: HTMLElement) => el.matches(".deck-keys__stack .deck-keys__key[data-key]");
        vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
            return isKey(this) ? fakeKeyOffset(this).left : 0;
        });
        vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
            return isKey(this) ? fakeKeyOffset(this).top : 0;
        });
        vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
            return isKey(this) ? FAKE.KEY : 0;
        });
        vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
            return isKey(this) ? FAKE.KEY : 0;
        });
        vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
            return isKey(this) ? this.closest(".deck-keys__grid") : null;
        });
    });

    afterEach(() => {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    });

    async function mountTwoPages(): Promise<void> {
        await insertRow(db, "mini", encodeLayout(twoPages()));
        await mountPage(storeOver(db));
        expect(modelSelect().value).toBe("mini");
    }

    /** Lifts key key of page where it sits. */
    async function lift(page: number, key: number): Promise<void> {
        const at = restPoint(pageKeys(page)[key]);
        pointer("pointerdown", at.x, at.y, pageKeys(page)[key]);
        await held();
        await settle();
    }

    /** Moves the lifted key to x, y. */
    async function moveTo(x: number, y: number): Promise<void> {
        pointer("pointermove", x, y);
        await settle();
    }

    /** Moves the lifted key over the centre of el at rest. */
    async function moveOver(el: Element): Promise<{ x: number; y: number }> {
        const at = restPoint(el);
        await moveTo(at.x, at.y);
        return at;
    }

    /** Holds key key of page, then moves over target and releases there. */
    async function dragTo(page: number, key: number, target: Element): Promise<void> {
        await lift(page, key);
        const at = await moveOver(target);
        pointer("pointerup", at.x, at.y);
        await settle();
    }

    /** The drop marker shown: "page:key:side", "page<p>" for a page, "" for none. */
    function marker(): string {
        const k = q(".deck-keys__key--drop-before, .deck-keys__key--drop-after, .deck-keys__key--refused");
        if (k) return `${k.dataset.page}:${k.dataset.key}:${/drop-before|drop-after|refused/.exec(k.className)![0]}`;
        const p = q(".deck-keys__page--drop");
        return p ? `page${p.dataset.page}` : "";
    }

    /** The inline transform of every key of the stack, in order. */
    const slides = () => qa(".deck-keys__stack .deck-keys__key").map((k) => k.style.transform);

    it("a held key lifts, the slot it would take is marked, and the drop inserts it there", async () => {
        await mountTwoPages();
        await lift(0, 2);
        expect(pageKeys(0)[2].classList.contains("deck-keys__key--lifted")).toBe(true);
        expect(document.querySelector(".deck-keys__ghost")).not.toBeNull();
        expect(q(".deck-keys__stack")?.classList.contains("deck-keys__stack--dragging")).toBe(true);
        expect(q(".deck-keys__drag")?.textContent).toBe(t("streamdeck.keys.drag_lifted", { page: 1, key: 3 }));
        // Over its own slot, no marker: it would land where it is.
        await moveOver(pageKeys(0)[2]);
        expect(qa(".deck-keys__key--drop-before, .deck-keys__key--drop-after")).toHaveLength(0);
        const at = await moveOver(pageKeys(0)[0]);
        expect(pageKeys(0)[0].classList.contains("deck-keys__key--drop-before")).toBe(true);
        // A and B slide one slot right, from where they sit at rest.
        expect(pageKeys(0)[0].style.transform).toBe("translate(60px, 0px)");
        expect(pageKeys(0)[1].style.transform).toBe("translate(60px, 0px)");
        expect(q(".deck-keys__drag")?.textContent).toBe(t("streamdeck.keys.drag_over", { page: 1, key: 1 }));
        pointer("pointerup", at.x, at.y);
        await settle();
        expect(await storedLetters()).toEqual(["C A B _ _ >", "D E F G H <"]);
        expect(document.querySelector(".deck-keys__ghost")).toBeNull();
        expect(qa(".deck-keys__key--lifted")).toHaveLength(0);
        expect(pageKeys(0)[0].getAttribute("style")).not.toContain("transform");
        expect(q(".deck-keys__snackbar-text")?.textContent).toBe(t("streamdeck.keys.move_done", { page: 1, key: 1 }));
        // The click that follows the release selects nothing.
        pageKeys(0)[0].click();
        await settle();
        expect(q("#deck-keys-panel-title")).toBeNull();
    });

    it("« Annuler » restores the layout before the drop, exactly", async () => {
        await mountTwoPages();
        const before = encodeLayout(twoPages());
        await dragTo(0, 0, pageKeys(1)[1]);
        // Page 2 was full: H went on to a page added at the end, which the undo takes away again.
        expect(await storedLetters()).toEqual(["_ B C _ _ >", "D A E F G <", "H _ _ _ _ >"]);
        buttonText(t("streamdeck.keys.undo"))!.click();
        await settle();
        expect((await rowsOf(db)).find((r) => r.model === "mini")?.layout).toBe(before);
        expect(q(".deck-keys__snackbar")).toBeNull();
        expect(savedText()).toBe(t("streamdeck.keys.undone"));
        expect(tabs()).toHaveLength(2);
    });

    it("« Annuler » goes when another model is chosen", async () => {
        await mountTwoPages();
        await dragTo(0, 2, pageKeys(0)[0]);
        expect(q(".deck-keys__snackbar")).not.toBeNull();
        await pickModel("mk2");
        expect(q(".deck-keys__snackbar")).toBeNull();
    });

    it("« Annuler » goes once another edit is kept: it never takes that edit back", async () => {
        await mountTwoPages();
        await dragTo(0, 2, pageKeys(0)[0]);
        expect(q(".deck-keys__snackbar")).not.toBeNull();
        const name = q<HTMLInputElement>("#deck-keys-page-name")!;
        name.value = "Sons";
        name.dispatchEvent(new Event("change"));
        await settle();
        expect(q(".deck-keys__snackbar")).toBeNull();
        const row = JSON.parse((await rowsOf(db)).find((r) => r.model === "mini")!.layout) as DeckLayout;
        expect(row.pages[0].name).toBe("Sons");
        expect(await storedLetters()).toEqual(["C A B _ _ >", "D E F G H <"]);
        // A reset takes it away too: nothing older than the reset comes back.
        await dragTo(0, 0, pageKeys(0)[1]);
        expect(q(".deck-keys__snackbar")).not.toBeNull();
        buttonText(t("streamdeck.keys.reset"))!.click();
        await settle();
        await choose("reset");
        expect(q(".deck-keys__snackbar")).toBeNull();
    });

    it("« Annuler » leaves no key selected that the undo moved under it", async () => {
        await mountTwoPages();
        await dragTo(0, 2, pageKeys(0)[0]);
        // C landed in slot 1; A, now in slot 2, is selected, then the undo puts C back there.
        await new Promise((r) => setTimeout(r, 450));
        pageKeys(0)[1].click();
        await settle();
        expect(q("#deck-keys-panel-title")).not.toBeNull();
        buttonText(t("streamdeck.keys.undo"))!.click();
        await settle();
        expect(await storedLetters()).toEqual(["A B C _ _ >", "D E F G H <"]);
        expect(q("#deck-keys-panel-title")).toBeNull();
        expect(qa(".deck-keys__key--selected")).toHaveLength(0);
    });

    it("a full page pushes its last key on, adding a page, and says so", async () => {
        await mountTwoPages();
        await dragTo(0, 1, pageKeys(1)[0]);
        expect(await storedLetters()).toEqual(["A _ C _ _ >", "B D E F G <", "H _ _ _ _ >"]);
        expect(q(".deck-keys__snackbar-text")?.textContent).toBe([
            t("streamdeck.keys.move_done", { page: 2, key: 1 }),
            t("streamdeck.keys.move_pushed", { page: 3, key: 1 }),
            t("streamdeck.keys.move_added_page"),
        ].join(" "));
        expect(showPage).toHaveBeenLastCalledWith("mini", 1);
        expect(tabs()).toHaveLength(3);
    });

    it("a drop on a page key is refused, said, and saves nothing", async () => {
        await mountTwoPages();
        const store = await rowsOf(db);
        await lift(0, 0);
        const at = await moveOver(pageKeys(0)[5]);
        expect(pageKeys(0)[5].classList.contains("deck-keys__key--refused")).toBe(true);
        expect(q(".deck-keys__drag")?.textContent).toBe(t("streamdeck.keys.error_at", {
            page: 1, key: 6, reason: t("streamdeck.keys.error.pinned"),
        }));
        pointer("pointerup", at.x, at.y);
        await settle();
        expect(alertText()).toBe(t("streamdeck.keys.error_at", { page: 1, key: 6, reason: t("streamdeck.keys.error.pinned") }));
        expect(await rowsOf(db)).toEqual(store);
        expect(q(".deck-keys__snackbar")).toBeNull();
    });

    it("a drop on a page itself takes its first free slot", async () => {
        await mountTwoPages();
        await dragTo(1, 0, qa(".deck-keys__page")[0].querySelector(".deck-keys__page-title")!);
        expect(await storedLetters()).toEqual(["A B C D _ >", "_ E F G H <"]);
    });

    it("the drag's live region lies over the pages' hint, out of the flow, so the pages never move", async () => {
        await mountTwoPages();
        const cue = q(".deck-keys__cue")!;
        expect(q(".deck-keys__drag")?.parentElement).toBe(cue);
        expect(cue.querySelector(".deck-keys__hint")?.textContent).toBe(t("streamdeck.keys.pages_hint"));
        expect(cue.nextElementSibling).toBe(q(".deck-keys__stack"));
        expect(cue.classList.contains("deck-keys__cue--pages")).toBe(true);
        const css = sheet("components/options/streamdeck/keys/options_streamdeck_keys_component.scss");
        expect(declsOf(css, ".deck-keys__cue").position).toBe("relative");
        expect(declsOf(css, ".deck-keys__cue--pages")["min-height"]).toBe("4.05em");
        const drag = declsOf(css, ".deck-keys__drag");
        expect([drag.position, drag.top, drag.left, drag.right, drag.overflow, drag["-webkit-line-clamp"]]).toEqual(["absolute", "0", "0", "0", "hidden", "3"]);
        // Its height is its own, three clamped lines at most: stretched to a
        // cue taller than three lines, Blink paints the fourth line under the
        // ellipsis. max-height keeps it inside a cue that has no hint.
        expect([drag.inset, drag.bottom, drag.height]).toEqual([undefined, undefined, undefined]);
        expect(drag["max-height"]).toBe("100%");
        expect(declsOf(css, ".deck-keys__cue--dragging .deck-keys__hint").visibility).toBe("hidden");
        await lift(0, 2);
        expect(cue.classList.contains("deck-keys__cue--dragging")).toBe(true);
        expect(q(".deck-keys__drag")?.getAttribute("role")).toBe("status");
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await settle();
        expect(cue.classList.contains("deck-keys__cue--dragging")).toBe(false);
        expect(q(".deck-keys__drag")?.textContent).toBe("");
    });

    it("a lift keeps the key panel and the alert line until the drag ends", async () => {
        await mountTwoPages();
        await lift(0, 0);
        const at = await moveOver(pageKeys(0)[5]);
        pointer("pointerup", at.x, at.y);
        await settle();
        const refusal = t("streamdeck.keys.error_at", { page: 1, key: 6, reason: t("streamdeck.keys.error.pinned") });
        expect(alertText()).toBe(refusal);
        await new Promise((r) => setTimeout(r, 450));
        pageKeys(0)[1].click();
        await settle();
        expect(q("#deck-keys-panel-title")).not.toBeNull();
        await lift(0, 2);
        expect(pageKeys(0)[2].classList.contains("deck-keys__key--lifted")).toBe(true);
        expect(q("#deck-keys-panel-title")).not.toBeNull();
        expect(alertText()).toBe(refusal);
        // Only the lifted key and the target are marked while the key is dragged.
        expect(qa(".deck-keys__key--selected")).toHaveLength(0);
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await settle();
        expect(q("#deck-keys-panel-title")).toBeNull();
        expect(alertText()).toBe("");
    });

    it("« Annuler » whose time runs out during a drag stays until the drag ends", async () => {
        const realSetTimeout = globalThis.setTimeout;
        let expire: (() => void) | null = null;
        vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
            if (ms === UNDO_MS) {
                expire = fn;
                return 0 as unknown as ReturnType<typeof setTimeout>;
            }
            return realSetTimeout(fn, ms, ...args);
        }) as typeof setTimeout);
        await mountTwoPages();
        await dragTo(0, 2, pageKeys(0)[0]);
        expect(q(".deck-keys__snackbar")).not.toBeNull();
        await new Promise((r) => realSetTimeout(r, 450));
        await lift(0, 1);
        expect(pageKeys(0)[1].classList.contains("deck-keys__key--lifted")).toBe(true);
        expect(expire).not.toBeNull();
        expire!();
        await settle();
        expect(q(".deck-keys__snackbar")).not.toBeNull();
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await settle();
        expect(q(".deck-keys__snackbar")).toBeNull();
    });

    it("a finger held still over a key that slides away keeps its target and its slides", async () => {
        await mountTwoPages();
        await lift(0, 0);
        // A forward move: B and C slide left, C out from under the finger, slot 3 left empty there.
        const at = await moveOver(pageKeys(0)[2]);
        expect(marker()).toBe("0:2:drop-after");
        expect(pageKeys(0)[2].style.transform).toBe("translate(-60px, 0px)");
        const shown = slides();
        for (let i = 0; i < 4; i++) {
            await moveTo(at.x, at.y);
            expect(marker()).toBe("0:2:drop-after");
            expect(slides()).toEqual(shown);
        }
    });

    it("the slot a key slid out of, and a neighbour slid over another slot, do not change the target", async () => {
        await mountTwoPages();
        await lift(0, 2);
        // A backward move: A and B slide right, slot 1 is empty where it is painted.
        const a = await moveOver(pageKeys(0)[0]);
        expect(marker()).toBe("0:0:drop-before");
        await moveTo(a.x, a.y);
        expect(marker()).toBe("0:0:drop-before");
        // Over slot 2, where A is painted now: slot 2 is the target, B's slot, not A's.
        expect(document.elementFromPoint(restPoint(pageKeys(0)[1]).x, restPoint(pageKeys(0)[1]).y)).toBe(pageKeys(0)[0]);
        const b = await moveOver(pageKeys(0)[1]);
        expect(marker()).toBe("0:1:drop-before");
        expect(pageKeys(0)[0].style.transform).toBe("");
        expect(pageKeys(0)[1].style.transform).toBe("translate(60px, 0px)");
        await moveTo(b.x, b.y);
        expect(marker()).toBe("0:1:drop-before");
    });

    it("a point in the gap between two slots of a grid targets the nearest slot", async () => {
        await mountTwoPages();
        await lift(0, 2);
        const title = qa(".deck-keys__page")[0].querySelector(".deck-keys__page-title")!;
        const k0 = restPoint(pageKeys(0)[0]);
        const half = FAKE.KEY / 2;
        // Between A (slot 1) and B (slot 2), each time from the page's title: 2 px past A, then 2 px short of B.
        await moveTo(k0.x + half + 2, k0.y);
        expect(marker()).toBe("0:0:drop-before");
        await moveOver(title);
        await moveTo(k0.x + half + FAKE.GAP - 2, k0.y);
        expect(marker()).toBe("0:1:drop-before");
        // Between the two rows, nearer the second: slot 5, the empty one under B.
        await moveOver(title);
        await moveTo(k0.x + FAKE.KEY + FAKE.GAP, k0.y + half + FAKE.GAP - 2);
        expect(marker()).toBe("0:4:drop-after");
    });

    it("a finger resting on the line between two slots keeps the slot it came from", async () => {
        await mountTwoPages();
        await lift(0, 2);
        const b = await moveOver(pageKeys(0)[1]);
        expect(marker()).toBe("0:1:drop-before");
        const shown = slides();
        // The middle of the gap between A and B, the finger trembling a pixel either side.
        const mid = b.x - FAKE.KEY / 2 - FAKE.GAP / 2;
        for (const dx of [0, -1, 1, -1, 1, -2, 2]) {
            await moveTo(mid + dx, b.y);
            expect(marker()).toBe("0:1:drop-before");
            expect(slides()).toEqual(shown);
        }
        // Further than DRAG_STICK_PX past B's edge: A takes the target.
        await moveTo(b.x - FAKE.KEY / 2 - DRAG_STICK_PX - 1, b.y);
        expect(marker()).toBe("0:0:drop-before");
        // The grid's bottom edge: the slot stays within DRAG_STICK_PX outside the grid, then the page takes it.
        const a = restPoint(pageKeys(0)[3]);
        await moveTo(a.x, a.y);
        expect(marker()).toBe("0:3:drop-after");
        await moveTo(a.x, a.y + FAKE.KEY / 2 + DRAG_STICK_PX);
        expect(marker()).toBe("0:3:drop-after");
        await moveTo(a.x, a.y + FAKE.KEY / 2 + DRAG_STICK_PX + 1);
        expect(marker()).toBe("page0");
    });

    it("a page is the target only outside its grid: its title, under its grid; nothing between pages", async () => {
        await mountTwoPages();
        await lift(1, 0);
        await moveOver(qa(".deck-keys__page")[0].querySelector(".deck-keys__page-title")!);
        expect(marker()).toBe("page0");
        await moveOver(pageKeys(0)[1]);
        expect(marker()).toBe("0:1:drop-before");
        const page = qa(".deck-keys__page")[0].getBoundingClientRect();
        await moveTo(page.left + 200, page.bottom - 20);
        expect(marker()).toBe("page0");
        await moveTo(page.left + 200, page.bottom + 10);
        expect(marker()).toBe("");
    });

    it("the target follows the page's scroll and the grid's sideways scroll, and stops at the grid's visible edge", async () => {
        await mountTwoPages();
        // Both at the end of their scroll: the edge bands move neither.
        Object.defineProperty(q(".deck-keys__body")!, "scrollTop", { configurable: true, get: () => 100, set: () => {} });
        const scroller = qa(".deck-keys__stack .deck-keys__grid-scroll")[1];
        Object.defineProperty(scroller, "scrollLeft", { configurable: true, get: () => 60, set: () => {} });
        await lift(0, 0);
        await moveOver(pageKeys(1)[1]);
        expect(marker()).toBe("1:1:drop-before");
        await moveOver(pageKeys(1)[4]);
        expect(marker()).toBe("1:4:drop-before");
        // Slot 1 is scrolled out at the left of its scroller: a point left of the scroller is on the page, not the grid.
        const s = scroller.getBoundingClientRect();
        await moveTo(s.left - 5, restPoint(pageKeys(1)[0]).y);
        expect(marker()).toBe("page1");
    });

    it("a lifted key held at the side of a grid wider than the screen scrolls that grid sideways", async () => {
        await mountTwoPages();
        const rect = (left: number, top: number, right: number, bottom: number) => () =>
            ({ left, top, right, bottom, x: left, y: top, width: right - left, height: bottom - top, toJSON() {} }) as DOMRect;
        q(".deck-keys__body")!.getBoundingClientRect = rect(0, 0, 360, 2000);
        const rows = qa(".deck-keys__stack .deck-keys__grid-scroll");
        const lefts: number[] = [];
        rows.forEach((row, i) => {
            row.getBoundingClientRect = rect(16, 300 + i * 400, 344, 500 + i * 400);
            let left = 0;
            Object.defineProperty(row, "scrollLeft", {
                configurable: true,
                get: () => left,
                set: (v: number) => { left = Math.max(0, Math.min(120, v)); lefts[i] = left; },
            });
        });
        pointer("pointerdown", 100, 400, pageKeys(0)[0]);
        await held();
        await settle();
        // At the right side of page 2's grid: that grid scrolls right, page 1's stays.
        pointer("pointermove", 340, 800);
        await settle();
        expect(rows[1].scrollLeft).toBeGreaterThan(0);
        expect(rows[0].scrollLeft).toBe(0);
        // Then at its left side: it scrolls back.
        const right = rows[1].scrollLeft;
        pointer("pointermove", 20, 800);
        await settle();
        expect(rows[1].scrollLeft).toBeLessThan(right);
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await settle();
    });

    it("a press that moves before it lifts is a scroll: nothing lifts", async () => {
        await mountTwoPages();
        pointer("pointerdown", 10, 10, pageKeys(0)[0]);
        pointer("pointermove", 10, 40);
        await held();
        await settle();
        expect(qa(".deck-keys__key--lifted")).toHaveLength(0);
        expect(document.querySelector(".deck-keys__ghost")).toBeNull();
    });

    it("a press released before it lifts is a tap: the key's panel opens", async () => {
        await mountTwoPages();
        pointer("pointerdown", 10, 10, pageKeys(0)[1]);
        pointer("pointerup", 10, 10);
        pageKeys(0)[1].click();
        await held();
        await settle();
        expect(qa(".deck-keys__key--lifted")).toHaveLength(0);
        expect(q("#deck-keys-panel-title")?.textContent).toBe(t("streamdeck.keys.key_panel_title", { key: 2, row: 1, col: 2 }));
    });

    it("Escape puts the lifted key back, and an empty key does not lift", async () => {
        await mountTwoPages();
        const store = await rowsOf(db);
        pointer("pointerdown", 10, 10, pageKeys(0)[0]);
        await held();
        await settle();
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await settle();
        expect(qa(".deck-keys__key--lifted")).toHaveLength(0);
        expect(document.querySelector(".deck-keys__ghost")).toBeNull();
        pointer("pointerdown", 10, 10, pageKeys(0)[3]);
        await held();
        await settle();
        expect(qa(".deck-keys__key--lifted")).toHaveLength(0);
        pointer("pointerup", 10, 10);
        expect(await rowsOf(db)).toEqual(store);
    });
});

describe("OptionsStreamDeckKeysComponent — moving a key without dragging", () => {
    async function mountTwoPages(): Promise<void> {
        await insertRow(db, "mini", encodeLayout(twoPages()));
        await mountPage(storeOver(db));
    }

    const altKey = (key: string) => document.dispatchEvent(new KeyboardEvent("keydown", { key, altKey: true, cancelable: true }));

    it("Alt and an arrow move the selected key by insertion; it stays selected and keeps the focus", async () => {
        await mountTwoPages();
        pageKeys(0)[0].click();
        await settle();
        altKey("ArrowRight");
        await settle();
        expect(await storedLetters()).toEqual(["B A C _ _ >", "D E F G H <"]);
        expect(pageKeys(0)[1].classList.contains("deck-keys__key--selected")).toBe(true);
        expect(document.activeElement).toBe(pageKeys(0)[1]);
        expect(q(".deck-keys__snackbar-text")?.textContent).toBe(t("streamdeck.keys.move_done", { page: 1, key: 2 }));
        altKey("ArrowDown");
        await settle();
        expect(await storedLetters()).toEqual(["B _ C _ A >", "D E F G H <"]);
        // At the bottom row, down goes nowhere and says so.
        altKey("ArrowDown");
        await settle();
        expect(alertText()).toBe(t("streamdeck.keys.move_edge"));
        expect(await storedLetters()).toEqual(["B _ C _ A >", "D E F G H <"]);
    });

    it("two quick Alt and arrow presses step the key twice, each from where the one before left it", async () => {
        await mountTwoPages();
        pageKeys(0)[0].click();
        await settle();
        // The second press comes before the first move is saved.
        altKey("ArrowRight");
        altKey("ArrowRight");
        await settle();
        expect(await storedLetters()).toEqual(["B C A _ _ >", "D E F G H <"]);
        expect(pageKeys(0)[2].classList.contains("deck-keys__key--selected")).toBe(true);
        expect(alertText()).toBe("");
    });

    it("two quick Alt and Page Down send the key on two pages, never moving an empty slot", async () => {
        await insertRow(db, "mini", encodeLayout({
            v: 1, model: "mini",
            pages: [
                twoPages().pages[0],
                { keys: [lettered("D"), null, null, null, { action: "page_previous" }, { action: "page_next" }] },
                { keys: [lettered("E"), null, null, null, null, { action: "page_previous" }] },
            ],
        }));
        await mountPage(storeOver(db));
        expect(tabs()).toHaveLength(3);
        pageKeys(0)[2].click();
        await settle();
        altKey("PageDown");
        altKey("PageDown");
        await settle();
        expect(await storedLetters()).toEqual(["A B _ _ _ >", "D _ _ _ < >", "E C _ _ _ <"]);
        expect(alertText()).toBe("");
        expect(tabs()[2].getAttribute("aria-current")).toBe("true");
        expect(pageKeys(2)[1].classList.contains("deck-keys__key--selected")).toBe(true);
    });

    it("« Annuler » after a keyboard move puts the selection back on the key, in its old slot", async () => {
        await mountTwoPages();
        pageKeys(0)[0].click();
        await settle();
        altKey("ArrowRight");
        await settle();
        expect(pageKeys(0)[1].classList.contains("deck-keys__key--selected")).toBe(true);
        buttonText(t("streamdeck.keys.undo"))!.click();
        await settle();
        expect(await storedLetters()).toEqual(["A B C _ _ >", "D E F G H <"]);
        expect(pageKeys(0)[0].classList.contains("deck-keys__key--selected")).toBe(true);
        expect(qa(".deck-keys__key--selected")).toHaveLength(1);
        expect(q("#deck-keys-panel-title")?.textContent).toBe(t("streamdeck.keys.key_panel_title", { key: 1, row: 1, col: 1 }));
    });

    it("in the label field, Alt and an arrow move nothing", async () => {
        await mountTwoPages();
        pageKeys(0)[0].click();
        await settle();
        const label = q<HTMLInputElement>("#deck-keys-label")!;
        label.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true }));
        await settle();
        expect(await storedLetters()).toEqual(["A B C _ _ >", "D E F G H <"]);
    });

    it("Alt and Page Down send the key to the next page's first free slot", async () => {
        await insertRow(db, "mini", encodeLayout({
            v: 1, model: "mini",
            pages: [twoPages().pages[0], { keys: [lettered("D"), null, null, null, null, { action: "page_previous" }] }],
        }));
        await mountPage(storeOver(db));
        pageKeys(0)[2].click();
        await settle();
        altKey("PageDown");
        await settle();
        expect(await storedLetters()).toEqual(["A B _ _ _ >", "D C _ _ _ <"]);
        expect(tabs()[1].getAttribute("aria-current")).toBe("true");
        expect(pageKeys(1)[1].classList.contains("deck-keys__key--selected")).toBe(true);
    });

    it("« Déplacer… » offers the four steps, the edge ones disabled, and the other pages", async () => {
        await mountTwoPages();
        pageKeys(0)[0].click();
        await settle();
        buttonText(t("streamdeck.keys.move"))!.click();
        await settle();
        expect(q('.action-sheet [role="dialog"]')?.textContent).toContain(t("streamdeck.keys.move_title", { key: 1 }));
        expect(sheetItem("move:left")?.getAttribute("aria-disabled")).toBe("true");
        expect(sheetItem("move:up")?.getAttribute("aria-disabled")).toBe("true");
        expect(sheetItem("move:right")?.getAttribute("aria-disabled")).toBeNull();
        expect(sheetItem("movepage:1")?.textContent).toContain(t("streamdeck.keys.move_to_page", { page: t("streamdeck.keys.page_tab", { page: 2 }) }));
        await choose("move:down");
        expect(await storedLetters()).toEqual(["_ B C A _ >", "D E F G H <"]);
        buttonText(t("streamdeck.keys.undo"))!.click();
        await settle();
        expect(await storedLetters()).toEqual(["A B C _ _ >", "D E F G H <"]);
    });

    it("the move hint names the keyboard moves under the key panel", async () => {
        await mountTwoPages();
        pageKeys(0)[0].click();
        await settle();
        const move = buttonText(t("streamdeck.keys.move"))!;
        expect(move.getAttribute("aria-describedby")).toBe("deck-keys-move-hint");
        expect(q("#deck-keys-move-hint")?.textContent).toBe(t("streamdeck.keys.move_keys_hint"));
    });
});
