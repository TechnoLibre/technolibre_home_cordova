/**
 * The deck surface drawn from the layout of each model: presses run the
 * key of the deck's current page, page keys move between pages, and the
 * paints follow the rules of a lit deck (visible, or hidden with
 * keep-awake) and a dimmed one. Faces are read back from the bytes: the
 * canvas stub encodes what was drawn (the background and the texts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeckInfo, DeckModel } from "../plugins/streamDeckPlugin";
import { Events } from "../constants/events";
import { validateLayout, type DeckKey, type DeckLayout } from "../services/streamdeck/deckLayout";
import type { DeckLayoutSource } from "../services/streamdeck/deckLayoutStore";
import { DECK_GRIDS, keyCountOf } from "../services/streamdeck/deckModels";
import { buildProfile, defaultLayout } from "../services/streamdeck/deckProfiles";
import { DeckMirror } from "../services/streamdeck/deckMirror";

interface KeyWrite {
    deckId: string;
    key: number;
    bytes: string;
    format: string;
}
type Handler = (ev: unknown) => unknown;

const { mockPlugin, listeners } = vi.hoisted(() => {
    const ls: Record<string, Handler> = {};
    return {
        mockPlugin: {
            listDecks: vi.fn<() => Promise<{ decks: DeckInfo[] }>>(),
            getDeckInfo: vi.fn<(o: { deckId: string }) => Promise<DeckInfo>>(),
            setBrightness: vi.fn<(o: { deckId: string; percent: number }) => Promise<void>>(),
            setKeyImage: vi.fn<(o: KeyWrite) => Promise<{ dropped?: boolean } | undefined>>(),
            restartSessions: vi.fn<(o: { deviceNames: string[] }) => Promise<void>>(),
            getSessionHealth: vi.fn<(o: { quietForMs: number }) => Promise<{ decks: never[] }>>(),
            keyListenerReady: vi.fn<() => Promise<{ delivered: number; dropped: number }>>(),
            screenState: vi.fn<() => Promise<{ on?: boolean; locked?: boolean } | undefined>>(),
            watchLock: vi.fn<(o: { on: boolean }) => Promise<void>>(),
            addListener: vi.fn<(name: string, fn: Handler) => Promise<{ remove: () => Promise<void> }>>(),
        },
        listeners: ls,
    };
});

vi.mock("../plugins/streamDeckPlugin", () => ({ StreamDeckPlugin: mockPlugin }));

import { PRESS_LIT_MS, StreamDeckController } from "../services/streamDeckController";
import { phoneLocked, phoneLockSource } from "../services/phoneLock";

let visibility: "visible" | "hidden" = "visible";
let visibilityCb: (() => void) | undefined;

interface Drawn {
    bg: string;
    texts: string[];
}

/** A document whose canvases encode what they drew, so a write tells its face. */
function stubDocument(): void {
    vi.stubGlobal("document", {
        get visibilityState() { return visibility; },
        addEventListener: (evt: string, cb: () => void) => {
            if (evt === "visibilitychange") visibilityCb = cb;
        },
        createElement: () => {
            const drawn: Drawn = { bg: "", texts: [] };
            let style = "";
            const ctx = {
                translate() {}, rotate() {}, drawImage() {},
                fillRect() { if (drawn.bg === "") drawn.bg = style; },
                fillText(s: string) { if (s !== "") drawn.texts.push(s); },
                get fillStyle() { return style; },
                set fillStyle(v: string) { style = v; },
                font: "", textAlign: "", textBaseline: "",
            };
            return {
                width: 0, height: 0,
                getContext: () => ctx,
                toDataURL: (mime: string) =>
                    `data:${mime};base64,` + Buffer.from(JSON.stringify(drawn)).toString("base64"),
            };
        },
    });
}

interface Written extends Drawn {
    deckId: string;
    key: number;
}

function writes(deckId?: string): Written[] {
    return mockPlugin.setKeyImage.mock.calls
        .map(([o]) => {
            const drawn: Drawn = JSON.parse(Buffer.from(o.bytes, "base64").toString());
            return { deckId: o.deckId, key: o.key, ...drawn };
        })
        .filter((w) => deckId === undefined || w.deckId === deckId);
}

function keysWritten(deckId?: string): number[] {
    return writes(deckId).map((w) => w.key).sort((a, b) => a - b);
}

function range(n: number): number[] {
    return Array.from({ length: n }, (_, i) => i);
}

function deckInfo(model: DeckModel, deckId: string): DeckInfo {
    const g = DECK_GRIDS[model];
    return {
        deckId, model, productId: 0, rows: g.rows, cols: g.cols, keyCount: g.rows * g.cols,
        keyImage: { w: g.keyPx, h: g.keyPx, format: model === "mini" ? "bmp_bgr_rot270" : "jpeg", rotation: 0 },
        dialCount: 0, touchPoints: 0, firmwareVersion: "", controlPipeOk: true, capabilities: [],
    };
}

/** A layout checked by validateLayout, so every test runs on a layout the store could hold. */
function valid(layout: DeckLayout): DeckLayout {
    const check = validateLayout(layout);
    if (!check.ok) throw new Error(`invalid test layout: ${check.error} ${check.page} ${check.key}`);
    return check.layout;
}

/** n pages on model: keys open_media labelled P<n>, the last key page_next. */
function pagesLayout(model: DeckModel, n: number): DeckLayout {
    const count = keyCountOf(model);
    return valid({
        v: 1, model,
        pages: range(n).map((p) => ({
            keys: range(count).map((k): DeckKey => (k === count - 1
                ? { action: "page_next" }
                : { action: "open_media", label: `P${p + 1}` })),
        })),
    });
}

/** The Notes profile of model with key 0 replaced by key. */
function notesWith(model: DeckModel, keys: Record<number, DeckKey | null>): DeckLayout {
    const l = defaultLayout(model);
    const page = { keys: l.pages[0].keys.map((k, i) => (i in keys ? keys[i] : k)) };
    return valid({ v: 1, model, pages: [page] });
}

function fakeLayouts(ready = true) {
    const stored: Partial<Record<DeckModel, DeckLayout>> = {};
    const subs = new Set<(m: DeckModel) => void>();
    let isReady = ready;
    let finish: () => void = () => {};
    const loaded = new Promise<void>((r) => { finish = r; });
    const src: DeckLayoutSource = {
        layoutFor: (m) => stored[m] ?? defaultLayout(m),
        isReady: () => isReady,
        ready: () => (isReady ? Promise.resolve() : loaded),
        subscribe: (fn) => {
            subs.add(fn);
            return () => { subs.delete(fn); };
        },
    };
    return {
        src,
        stored,
        finishLoad() { isReady = true; finish(); },
        save(l: DeckLayout) {
            stored[l.model] = l;
            for (const fn of subs) fn(l.model);
        },
    };
}

interface BusEvent {
    detail: unknown;
}

function makeBus() {
    const trigger = vi.fn<(name: string, payload: Record<string, unknown>) => void>();
    const handlers = new Map<string, Set<(e: BusEvent) => void>>();
    const bus = {
        trigger,
        addEventListener(name: string, fn: (e: BusEvent) => void) {
            const set = handlers.get(name) ?? new Set();
            set.add(fn);
            handlers.set(name, set);
        },
        removeEventListener(name: string, fn: (e: BusEvent) => void) {
            handlers.get(name)?.delete(fn);
        },
    };
    const emit = (name: string, detail: unknown) => {
        for (const fn of handlers.get(name) ?? []) fn({ detail });
    };
    return { bus, trigger, emit };
}

/** Lets every pending promise and zero-delay timer run; needs a real setTimeout. */
async function settle(): Promise<void> {
    for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
}

let clock = 100_000;

function make(opts: { boot?: DeckInfo[]; ready?: boolean } = {}) {
    mockPlugin.listDecks.mockResolvedValue({ decks: opts.boot ?? [] });
    const layouts = fakeLayouts(opts.ready ?? true);
    const { bus, trigger, emit } = makeBus();
    const log = vi.fn<(text: string) => void>();
    const mirror = new DeckMirror();
    const ctrl = new StreamDeckController(bus, { getNewId: () => "n1" }, { layouts: layouts.src, log, mirror });
    /** A press of key on deckId, one second after the last one, past the debounce. */
    const press = (deckId: string, key: number) => {
        clock += 1000;
        vi.setSystemTime(clock);
        listeners["keyChanged"]({ deckId, key, pressed: true });
    };
    const connect = async (info: DeckInfo) => {
        await listeners["deckConnected"]({ deckId: info.deckId, info });
        await settle();
    };
    const disconnect = (deckId: string) => listeners["deckDisconnected"]({ deckId });
    const setVisibility = async (v: "visible" | "hidden", advanceMs = 1000) => {
        visibility = v;
        clock += advanceMs;
        vi.setSystemTime(clock);
        visibilityCb?.();
        await settle();
    };
    /** The deck kept lit with every key during sleep, or not. */
    const keepAwake = (enabled: boolean) => emit(Events.STREAMDECK_KEEP_AWAKE, { mode: enabled ? "lit" : "off" });
    /** What the deck does while the phone sleeps. */
    const sleepMode = (mode: "off" | "lit" | "media" | "neo") => emit(Events.STREAMDECK_KEEP_AWAKE, { mode });
    return { ctrl, layouts, trigger, emit, log, mirror, press, connect, disconnect, setVisibility, keepAwake, sleepMode };
}

function navigations(trigger: ReturnType<typeof makeBus>["trigger"]): string[] {
    return trigger.mock.calls
        .filter(([name]) => name === Events.ROUTER_NAVIGATION)
        .map(([, payload]) => String(payload.url));
}

const MK2 = deckInfo("mk2", "MK01");
const MINI = deckInfo("mini", "MI01");
const XL = deckInfo("xl", "XL01");

describe("StreamDeckController layouts", () => {
    beforeEach(() => {
        for (const m of Object.values(mockPlugin)) m.mockReset();
        mockPlugin.setBrightness.mockResolvedValue(undefined);
        mockPlugin.setKeyImage.mockResolvedValue(undefined);
        mockPlugin.restartSessions.mockResolvedValue(undefined);
        mockPlugin.getSessionHealth.mockResolvedValue({ decks: [] });
        mockPlugin.keyListenerReady.mockResolvedValue({ delivered: 0, dropped: 0 });
        // The lock read unlocked, the screen's state not told: the page's
        // visibility stands for the screen.
        mockPlugin.screenState.mockResolvedValue({ locked: false });
        mockPlugin.watchLock.mockResolvedValue(undefined);
        mockPlugin.addListener.mockImplementation(async (name, fn) => {
            listeners[name] = fn;
            return { remove: async () => {} };
        });
        for (const k of Object.keys(listeners)) delete listeners[k];
        visibility = "visible";
        visibilityCb = undefined;
        vi.useFakeTimers({ toFake: ["Date"] });
        clock = 100_000;
        vi.setSystemTime(clock);
        stubDocument();
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    describe("mirror", () => {
        it("records each key image written, as sent, and forgets the deck on disconnect", async () => {
            const c = make({ boot: [MK2] });
            await c.ctrl.start();
            await settle();
            const view = c.mirror.view("MK01");
            expect([...(view?.keys.keys() ?? [])].sort((a, b) => a - b)).toEqual(range(keyCountOf("mk2")));
            const last = mockPlugin.setKeyImage.mock.calls.filter(([o]) => o.key === 0).at(-1)?.[0];
            expect(view?.keys.get(0)).toBe(`data:image/jpeg;base64,${last?.bytes}`);
            c.disconnect("MK01");
            expect(c.mirror.view("MK01")).toBeNull();
        });

        it("a dropped write is not recorded", async () => {
            mockPlugin.setKeyImage.mockResolvedValue({ dropped: true });
            const c = make({ boot: [MK2] });
            await c.ctrl.start();
            await settle();
            expect(c.mirror.view("MK01")).toBeNull();
        });
    });

    describe("presses", () => {
        it("without a stored layout the presses run today's actions", async () => {
            const c = make({ boot: [MK2] });
            await c.ctrl.start();
            c.press("MK01", 0);
            c.press("MK01", 1);
            c.press("MK01", 2);
            c.press("MK01", 3);
            c.press("MK01", 4);
            expect(navigations(c.trigger)).toEqual(["/note/n1", "/applications/gallery"]);
            expect(c.trigger).toHaveBeenCalledTimes(2);
            await c.ctrl.setNoteActive(true);
            c.press("MK01", 2);
            c.press("MK01", 3);
            // The audio and video keys start once the lock is read.
            await settle();
            c.press("MK01", 4);
            expect(c.trigger.mock.calls.slice(2)).toEqual([
                [Events.STREAMDECK_ADD_VIDEO, { deckId: "MK01" }],
                [Events.STREAMDECK_ADD_AUDIO, { deckId: "MK01" }],
                [Events.STREAMDECK_ADD_LOCATION, { deckId: "MK01" }],
            ]);
        });

        it("a recording turns its key into a stop key, whose press stops it", async () => {
            const c = make({ boot: [MK2] });
            await c.ctrl.start();
            await c.ctrl.setNoteActive(true);
            mockPlugin.setKeyImage.mockClear();
            c.emit(Events.NOTE_RECORDING, { kind: "audio", active: true });
            await settle();
            // Only the audio key (3) is written again, as a stop key.
            expect(keysWritten()).toEqual([3]);
            expect(writes()[0]).toMatchObject({ bg: "#dc2626" });
            expect(writes()[0].texts).toContain("⏹️");
            c.trigger.mockClear();
            c.press("MK01", 3);
            c.press("MK01", 2);
            expect(c.trigger.mock.calls).toEqual([[Events.STREAMDECK_STOP_RECORDING, { kind: "audio", deckId: "MK01" }]]);

            mockPlugin.setKeyImage.mockClear();
            c.emit(Events.NOTE_RECORDING, { kind: "audio", active: false });
            await settle();
            expect(keysWritten()).toEqual([3]);
            expect(writes()[0].texts).toContain("🎤");
            c.press("MK01", 3);
            await settle();
            expect(c.trigger).toHaveBeenLastCalledWith(Events.STREAMDECK_ADD_AUDIO, { deckId: "MK01" });
        });

        it("the end of another kind of recording leaves the one under way", async () => {
            const c = make({ boot: [MK2] });
            await c.ctrl.start();
            await c.ctrl.setNoteActive(true);
            c.emit(Events.NOTE_RECORDING, { kind: "video", active: true });
            c.emit(Events.NOTE_RECORDING, { kind: "audio", active: false });
            await settle();
            c.trigger.mockClear();
            c.press("MK01", 2);
            expect(c.trigger.mock.calls).toEqual([[Events.STREAMDECK_STOP_RECORDING, { kind: "video", deckId: "MK01" }]]);
        });

        it("without stored layouts, a press from a deck not yet known runs key 0 and keys 2 to 4", async () => {
            const c = make();
            await c.ctrl.start();
            c.press("NEW1", 0);
            expect(navigations(c.trigger)).toEqual(["/note/n1"]);
            await c.ctrl.setNoteActive(true);
            c.press("NEW1", 2);
            c.press("NEW1", 3);
            // The audio and video keys start once the lock is read.
            await settle();
            c.press("NEW1", 4);
            expect(c.trigger.mock.calls.slice(1).map(([name]) => name)).toEqual([
                Events.STREAMDECK_ADD_VIDEO, Events.STREAMDECK_ADD_AUDIO, Events.STREAMDECK_ADD_LOCATION,
            ]);
            expect(c.ctrl.currentPage("NEW1")).toBe(0);
        });

        it("with a stored layout, a press from a deck not yet known waits for its DeckInfo", async () => {
            const c = make();
            c.layouts.stored.mini = notesWith("mini", { 0: { action: "open_media" } });
            await c.ctrl.start();
            visibility = "hidden";
            c.press("MI01", 0);
            await settle();
            expect(c.trigger).not.toHaveBeenCalled();
            await c.connect(MINI);
            expect(navigations(c.trigger)).toEqual(["/media"]);
            // Replayed once: a later attach of the same deck runs nothing more.
            await c.connect(MINI);
            expect(navigations(c.trigger)).toEqual(["/media"]);

            // Key 0 holds note_new on every model: Mixed on mk2, Notes elsewhere.
            const d = make();
            d.layouts.stored.mk2 = valid(buildProfile("mixed", "mk2", []));
            await d.ctrl.start();
            d.press("MK09", 0);
            expect(navigations(d.trigger)).toEqual(["/note/n1"]);
        });

        it("a press held for an unknown deck is dropped after 10 s", async () => {
            vi.useRealTimers();
            vi.useFakeTimers();
            vi.setSystemTime(clock);
            const c = make();
            c.layouts.stored.mini = notesWith("mini", { 0: { action: "open_media" } });
            await c.ctrl.start();
            visibility = "hidden";
            c.press("MI01", 0);
            await vi.advanceTimersByTimeAsync(9_999);
            expect(c.log).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(2);
            expect(c.log).toHaveBeenCalledTimes(1);
            expect(c.log).toHaveBeenCalledWith("streamdeck key 0: dropped, deck MI01 unknown");
            await listeners["deckConnected"]({ deckId: "MI01", info: MINI });
            await vi.advanceTimersByTimeAsync(0);
            expect(c.trigger).not.toHaveBeenCalled();
        });

        it("a held press is dropped when a takeover owns the deck at its DeckInfo", async () => {
            const c = make();
            c.layouts.stored.mini = notesWith("mini", { 0: { action: "open_media" } });
            await c.ctrl.start();
            visibility = "hidden";
            c.press("MI01", 0);
            await c.ctrl.setGalleryActive(true, []);
            await c.connect(MINI);
            expect(c.trigger).not.toHaveBeenCalled();
            expect(c.log).toHaveBeenCalledWith("streamdeck key 0: dropped, deck MI01 taken over");

            const d = make();
            d.layouts.stored.mini = notesWith("mini", { 0: { action: "open_media" } });
            await d.ctrl.start();
            d.press("MI01", 0);
            d.ctrl.setCameraStreaming(true);
            await d.connect(MINI);
            expect(d.trigger).not.toHaveBeenCalled();
            expect(d.log).toHaveBeenCalledWith("streamdeck key 0: dropped, deck MI01 taken over");
        });

        it("presses wait for the stored layouts while they load, in order", async () => {
            const c = make({ boot: [MK2], ready: false });
            c.layouts.stored.mk2 = notesWith("mk2", { 0: { action: "open_media" } });
            await c.ctrl.start();
            c.press("MK01", 0);
            c.press("MK01", 1);
            await settle();
            expect(c.trigger).not.toHaveBeenCalled();
            c.layouts.finishLoad();
            await settle();
            expect(navigations(c.trigger)).toEqual(["/media", "/applications/gallery"]);
        });

        it("a deck whose grid differs from the table gets the Notes surface of its grid", async () => {
            const odd: DeckInfo = { ...MK2, deckId: "OD01", rows: 2, cols: 2, keyCount: 4 };
            const c = make({ boot: [odd] });
            c.layouts.stored.mk2 = valid(buildProfile("music", "mk2", []));
            await c.ctrl.start();
            expect(keysWritten("OD01")).toEqual([0, 1, 2, 3]);
            expect(writes("OD01")[0].texts).toContain("📝");
            c.press("OD01", 0);
            expect(navigations(c.trigger)).toEqual(["/note/n1"]);
            expect(c.log).toHaveBeenCalledTimes(1);
            expect(c.log.mock.calls[0][0]).toContain("OD01");
            // Logged once per deck, not on every paint.
            await c.ctrl.repaintAll();
            expect(c.log).toHaveBeenCalledTimes(1);
        });
    });

    describe("paints", () => {
        it("a full paint writes every key of the current page", async () => {
            const c = make({ boot: [MK2] });
            await c.ctrl.start();
            expect(keysWritten()).toEqual(range(15));
            const byKey = new Map(writes().map((w) => [w.key, w]));
            expect(byKey.get(0)?.texts).toContain("📝");
            expect(byKey.get(1)?.texts).toContain("🖼️");
            expect(byKey.get(2)).toMatchObject({ bg: "#000000", texts: [] });
        });

        it("a deck attached before the layouts load is painted from the stored layout, never from the default", async () => {
            const c = make({ boot: [MK2], ready: false });
            c.layouts.stored.mk2 = valid(buildProfile("music", "mk2", []));
            const started = c.ctrl.start();
            await settle();
            expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
            c.layouts.finishLoad();
            await started;
            await settle();
            expect(keysWritten()).toEqual(range(15));
            expect(writes().find((w) => w.key === 0)?.texts).toContain("⏮️");
            expect(writes().some((w) => w.texts.includes("📝"))).toBe(false);
        });

        it("a stored Music layout runs its page keys and paints the next page", async () => {
            const c = make({ boot: [MINI] });
            c.layouts.stored.mini = valid(buildProfile("music", "mini", []));
            await c.ctrl.start();
            mockPlugin.setKeyImage.mockClear();
            c.press("MI01", 5);
            await settle();
            expect(c.ctrl.currentPage("MI01")).toBe(1);
            expect(keysWritten()).toEqual(range(6));
            const byKey = new Map(writes().map((w) => [w.key, w]));
            expect(byKey.get(5)?.texts).toEqual(["➡️", "2/2"]);
            expect(byKey.get(3)?.texts).toContain("🔀");
            for (const [o] of mockPlugin.setKeyImage.mock.calls) expect(o.format).toBe("png");
        });

        it("page keys wrap around and the page is clamped after a layout change", async () => {
            const c = make({ boot: [MK2] });
            c.layouts.stored.mk2 = pagesLayout("mk2", 3);
            await c.ctrl.start();
            c.press("MK01", 14);
            c.press("MK01", 14);
            expect(c.ctrl.currentPage("MK01")).toBe(2);
            c.press("MK01", 14);
            expect(c.ctrl.currentPage("MK01")).toBe(0);
            c.press("MK01", 14);
            c.press("MK01", 14);
            await settle();
            expect(c.ctrl.currentPage("MK01")).toBe(2);
            mockPlugin.setKeyImage.mockClear();
            c.layouts.save(pagesLayout("mk2", 1));
            await settle();
            expect(c.ctrl.currentPage("MK01")).toBe(0);
            expect(keysWritten()).toEqual(range(15));
            expect(writes().find((w) => w.key === 0)?.texts).toContain("P1");
        });

        it("the page survives a reconnect of the same deck", async () => {
            const c = make({ boot: [MINI] });
            c.layouts.stored.mini = valid(buildProfile("music", "mini", []));
            await c.ctrl.start();
            c.press("MI01", 5);
            await settle();
            c.disconnect("MI01");
            mockPlugin.setKeyImage.mockClear();
            await c.connect(MINI);
            expect(c.ctrl.currentPage("MI01")).toBe(1);
            expect(keysWritten()).toEqual(range(6));
            expect(writes().find((w) => w.key === 3)?.texts).toContain("🔀");
        });

        it("a later paint stops an earlier one", async () => {
            const c = make({ boot: [MK2] });
            c.layouts.stored.mk2 = pagesLayout("mk2", 3);
            await c.ctrl.start();
            const pending: (() => void)[] = [];
            let hold = true;
            mockPlugin.setKeyImage.mockImplementation(() => new Promise((resolve) => {
                if (hold) pending.push(() => resolve(undefined));
                else resolve(undefined);
            }));
            mockPlugin.setKeyImage.mockClear();
            c.press("MK01", 14);
            await settle();
            c.press("MK01", 14);
            await settle();
            hold = false;
            for (const release of pending.splice(0)) release();
            await settle();
            const last = new Map<number, Written>();
            for (const w of writes()) last.set(w.key, w);
            for (const k of range(14)) expect(last.get(k)?.texts).toContain("P3");
            expect(last.get(14)?.texts).toContain("3/3");
            // Page 2's paint stopped after the write it had under way:
            // that one key, then page 3's fifteen.
            expect(writes().filter((w) => w.texts.includes("P2"))).toHaveLength(1);
            expect(writes()).toHaveLength(16);
        });

        it("the camera stream's end paints every key of the current page", async () => {
            const c = make({ boot: [MK2] });
            await c.ctrl.start();
            c.ctrl.setCameraStreaming(true);
            mockPlugin.setKeyImage.mockClear();
            await c.ctrl.repaintAll();
            expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
            c.ctrl.setCameraStreaming(false);
            await c.ctrl.repaintAll();
            await settle();
            expect(keysWritten()).toEqual(range(15));
        });

        it("a layout saved while hidden is painted on visible", async () => {
            const c = make({ boot: [MK2] });
            await c.ctrl.start();
            await c.setVisibility("hidden");
            mockPlugin.setKeyImage.mockClear();
            c.layouts.save(valid(buildProfile("music", "mk2", [])));
            await settle();
            expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
            await c.setVisibility("visible");
            expect(keysWritten()).toEqual(range(15));
            expect(writes().find((w) => w.key === 0)?.texts).toContain("⏮️");
        });

        it("with keep-awake, a page key paints while hidden", async () => {
            const c = make({ boot: [MINI] });
            c.layouts.stored.mini = valid(buildProfile("music", "mini", []));
            c.keepAwake(true);
            await c.ctrl.start();
            await c.setVisibility("hidden");
            mockPlugin.setKeyImage.mockClear();
            c.press("MI01", 5);
            await settle();
            expect(c.ctrl.currentPage("MI01")).toBe(1);
            expect(keysWritten()).toEqual(range(6));
            expect(mockPlugin.setBrightness).not.toHaveBeenCalledWith({ deckId: "MI01", percent: 0 });
        });

        it("while the deck is dimmed, a page key lights it and changes no page", async () => {
            const c = make({ boot: [MINI] });
            c.layouts.stored.mini = valid(buildProfile("music", "mini", []));
            await c.ctrl.start();
            await c.setVisibility("hidden");
            expect(mockPlugin.setBrightness).toHaveBeenCalledWith({ deckId: "MI01", percent: 0 });
            c.press("MI01", 5);
            await settle();
            expect(c.ctrl.currentPage("MI01")).toBe(0);
            expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MI01", percent: 50 });
            c.press("MI01", 5);
            await settle();
            expect(c.ctrl.currentPage("MI01")).toBe(1);
            expect(writes().at(-1)?.texts).toEqual(["➡️", "2/2"]);
        });

        it("a brief hide repaints only changed faces", async () => {
            const c = make({ boot: [XL] });
            await c.ctrl.start();
            await c.setVisibility("hidden");
            mockPlugin.setKeyImage.mockClear();
            mockPlugin.setBrightness.mockClear();
            await c.setVisibility("visible");
            expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
            expect(mockPlugin.setBrightness).toHaveBeenCalledWith({ deckId: "XL01", percent: 50 });
            await c.setVisibility("hidden");
            await c.ctrl.setNoteActive(true);
            expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
            await c.setVisibility("visible");
            expect(keysWritten()).toEqual([2, 3, 4]);
        });

        it("note-page toggles during a write leave the faces of the last state", async () => {
            for (const [first, second] of [[true, false], [false, true]] as const) {
                const c = make({ boot: [MK2] });
                await c.ctrl.start();
                if (!first) await c.ctrl.setNoteActive(true);
                const pending: (() => void)[] = [];
                mockPlugin.setKeyImage.mockImplementation(() => new Promise((resolve) => {
                    pending.push(() => resolve(undefined));
                }));
                mockPlugin.setKeyImage.mockClear();
                const a = c.ctrl.setNoteActive(first);
                await settle();
                const b = c.ctrl.setNoteActive(second);
                await settle();
                while (pending.length > 0) {
                    for (const release of pending.splice(0)) release();
                    await settle();
                }
                await Promise.all([a, b]);
                const last = new Map<number, Written>();
                for (const w of writes()) last.set(w.key, w);
                // Key 2 was under way at the second toggle: it is written again.
                expect(last.get(2)?.texts.includes("🎥")).toBe(second);
                for (const k of [3, 4]) {
                    const face = last.get(k);
                    if (face) expect(face.texts.length > 0).toBe(second);
                }
                if (second) {
                    c.press("MK01", 2);
                    await settle();
                    expect(c.trigger).toHaveBeenCalledWith(Events.STREAMDECK_ADD_VIDEO, { deckId: "MK01" });
                }
                mockPlugin.setKeyImage.mockResolvedValue(undefined);
                for (const m of Object.values(mockPlugin)) m.mockClear();
            }
        });

        it("a rejected write is written again by the next refresh", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
            // Key 5's first two writes reject, key 0's first two answer dropped:
            // the full paint's and its closing refresh's.
            const left = new Map([[0, 2], [5, 2]]);
            mockPlugin.setKeyImage.mockImplementation(async (o) => {
                const n = left.get(o.key) ?? 0;
                if (n === 0) return undefined;
                left.set(o.key, n - 1);
                if (o.key === 5) throw new Error("write_failed");
                return { dropped: true };
            });
            const c = make({ boot: [MK2] });
            await c.ctrl.start();
            expect(keysWritten()).toEqual([0, 0, ...range(15).slice(1, 5), 5, 5, ...range(15).slice(6)]);
            mockPlugin.setKeyImage.mockClear();
            await c.ctrl.setNoteActive(true);
            expect(keysWritten()).toEqual([0, 2, 3, 4, 5]);
            mockPlugin.setKeyImage.mockClear();
            await c.ctrl.setNoteActive(false);
            expect(keysWritten()).toEqual([2, 3, 4]);
            warn.mockRestore();
        });

        it("a disconnect drops the deck's face cache", async () => {
            const c = make({ boot: [MK2] });
            await c.ctrl.start();
            c.disconnect("MK01");
            await c.ctrl.setNoteActive(true);
            await c.ctrl.setNoteActive(false);
            mockPlugin.setKeyImage.mockClear();
            await c.connect(MK2);
            expect(keysWritten()).toEqual(range(15));
        });

        it("a layout change repaints only the decks of that model", async () => {
            const c = make({ boot: [MK2, XL] });
            await c.ctrl.start();
            mockPlugin.setKeyImage.mockClear();
            c.layouts.save(valid(buildProfile("music", "xl", [])));
            await settle();
            expect(keysWritten("MK01")).toEqual([]);
            expect(keysWritten("XL01")).toEqual(range(32));
        });

        it("showPage paints that page on every deck of the model", async () => {
            const other = deckInfo("mini", "MI02");
            const c = make({ boot: [MINI, other, MK2] });
            c.layouts.stored.mini = valid(buildProfile("music", "mini", []));
            await c.ctrl.start();
            mockPlugin.setKeyImage.mockClear();
            c.ctrl.showPage("mini", 1);
            await settle();
            expect(c.ctrl.currentPage("MI01")).toBe(1);
            expect(c.ctrl.currentPage("MI02")).toBe(1);
            expect(c.ctrl.currentPage("MK01")).toBe(0);
            expect(keysWritten("MI01")).toEqual(range(6));
            expect(keysWritten("MI02")).toEqual(range(6));
            expect(keysWritten("MK01")).toEqual([]);
        });

        it("with keep-awake, a deck that reconnects while hidden gets its brightness and its page at once", async () => {
            const c = make();
            c.layouts.stored.mini = valid(buildProfile("music", "mini", []));
            c.keepAwake(true);
            await c.ctrl.start();
            await c.setVisibility("hidden");
            await c.connect(MINI);
            expect(mockPlugin.setBrightness).toHaveBeenCalledWith({ deckId: "MI01", percent: 50 });
            expect(keysWritten()).toEqual(range(6));
        });

        it("while dimmed, an attach paints nothing until keep-awake or visible", async () => {
            const c = make();
            await c.ctrl.start();
            await c.setVisibility("hidden");
            await c.connect(MINI);
            expect(mockPlugin.setBrightness).not.toHaveBeenCalled();
            expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
            c.keepAwake(true);
            await settle();
            expect(mockPlugin.setBrightness).toHaveBeenCalledWith({ deckId: "MI01", percent: 50 });
            expect(keysWritten()).toEqual(range(6));

            const d = make();
            await d.ctrl.start();
            mockPlugin.setKeyImage.mockClear();
            await d.setVisibility("hidden");
            await d.connect(MK2);
            expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
            await d.setVisibility("visible");
            expect(keysWritten("MK01")).toEqual(range(15));
        });
    });
    describe("the screen, not the page, dims the deck", () => {
        /** A controller whose plugin reports the screen on and the phone
         *  unlocked at start; screen(on, locked) sends screenChanged,
         *  unlock() the user unlocking and lock() the poll finding the
         *  phone locked (lockChanged). Each also sets what screenState
         *  reads from then on, as the phone would. */
        async function started(opts: { boot?: DeckInfo[] } = {}) {
            let state = { on: true, locked: false };
            const set = (next: Partial<typeof state>) => {
                state = { ...state, ...next };
                mockPlugin.screenState.mockResolvedValue(state);
            };
            set({});
            const c = make(opts);
            await c.ctrl.start();
            await settle();
            const screen = async (on: boolean, locked = false) => {
                set({ on, locked });
                listeners["screenChanged"]({ on, locked });
                await settle();
            };
            const unlock = async () => {
                set({ locked: false });
                listeners["lockChanged"]({ locked: false });
                await settle();
            };
            const lock = async () => {
                set({ locked: true });
                listeners["lockChanged"]({ locked: true });
                await settle();
            };
            return { ...c, screen, unlock, lock };
        }

        it("behind another app, screen on, the deck stays lit and keeps its faces live", async () => {
            const c = await started({ boot: [MINI] });
            c.layouts.stored.mini = valid(buildProfile("music", "mini", []));
            c.layouts.save(valid(buildProfile("music", "mini", [])));
            await settle();
            await c.setVisibility("hidden");
            expect(mockPlugin.setBrightness).not.toHaveBeenCalledWith({ deckId: "MI01", percent: 0 });
            mockPlugin.setKeyImage.mockClear();
            c.press("MI01", 5);
            await settle();
            expect(c.ctrl.currentPage("MI01")).toBe(1);
            expect(keysWritten()).toEqual(range(6));
        });

        it("the screen going off dims the deck; back on, it lights and paints what it missed", async () => {
            const c = await started({ boot: [MK2] });
            await c.setVisibility("hidden");
            await c.screen(false);
            expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 0 });
            mockPlugin.setKeyImage.mockClear();
            c.layouts.save(valid(buildProfile("music", "mk2", [])));
            await settle();
            expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
            // The lock screen lights up, the app still behind it.
            await c.screen(true);
            expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 50 });
            expect(keysWritten()).toEqual(range(15));
        });

        it("with keep-awake, the screen going off leaves the deck lit", async () => {
            const c = await started({ boot: [MK2] });
            c.keepAwake(true);
            await c.setVisibility("hidden");
            await c.screen(false);
            expect(mockPlugin.setBrightness).not.toHaveBeenCalledWith({ deckId: "MK01", percent: 0 });
            mockPlugin.setKeyImage.mockClear();
            c.layouts.save(valid(buildProfile("music", "mk2", [])));
            await settle();
            expect(keysWritten()).toEqual(range(15));
        });

        it("keep-awake turned on with the screen off lights the deck; off dims it again", async () => {
            const c = await started({ boot: [MK2] });
            await c.screen(false);
            mockPlugin.setBrightness.mockClear();
            c.keepAwake(true);
            await settle();
            expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 50 });
            c.keepAwake(false);
            await settle();
            expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 0 });
        });

        /** Moves the clock by ms. */
        const advance = (ms: number) => {
            clock += ms;
            vi.setSystemTime(clock);
        };

        it("a long hide behind another app asks for no quiet deck", async () => {
            const c = await started({ boot: [MK2] });
            await c.setVisibility("hidden");
            await c.setVisibility("visible", 60_000);
            expect(mockPlugin.getSessionHealth).toHaveBeenLastCalledWith({ quietForMs: 0 });
        });

        it("back to the app, a deck is quiet when it sent nothing since the screen last went off", async () => {
            const c = await started({ boot: [MK2] });
            await c.setVisibility("hidden");
            advance(5 * 60_000);
            await c.screen(false);
            advance(3_000);
            await c.screen(true);
            // A short stretch off asks for nothing when the screen comes back on.
            expect(mockPlugin.getSessionHealth).not.toHaveBeenCalled();
            await c.setVisibility("visible", 120_000);
            expect(mockPlugin.getSessionHealth).toHaveBeenLastCalledWith({ quietForMs: 123_000 });
        });

        it("a stretch off before the hide does not count toward the next hide", async () => {
            const c = await started({ boot: [MK2] });
            await c.screen(false);
            advance(3_000);
            await c.screen(true);
            await c.setVisibility("hidden", 60_000);
            await c.setVisibility("visible", 60_000);
            expect(mockPlugin.getSessionHealth).toHaveBeenLastCalledWith({ quietForMs: 0 });
        });

        it("the screen back on after a long stretch off, behind another app, restarts a quiet deck", async () => {
            mockPlugin.getSessionHealth.mockResolvedValue({
                decks: [{ deviceName: "/dev/bus/usb/001/002", deckId: "MK01", sick: true, sickReason: "quiet" }],
            } as never);
            const c = await started({ boot: [MK2] });
            await c.setVisibility("hidden");
            advance(10_000);
            await c.screen(false);
            advance(30 * 60_000);
            mockPlugin.setBrightness.mockClear();
            await c.screen(true);
            expect(mockPlugin.getSessionHealth).toHaveBeenCalledTimes(1);
            expect(mockPlugin.getSessionHealth).toHaveBeenLastCalledWith({ quietForMs: 30 * 60_000 });
            expect(mockPlugin.restartSessions).toHaveBeenCalledWith({ deviceNames: ["/dev/bus/usb/001/002"] });
            // deckConnected restores the restarted deck, not the resume.
            expect(mockPlugin.setBrightness).not.toHaveBeenCalled();
            // Back to the app, the stretch off is already checked.
            mockPlugin.getSessionHealth.mockResolvedValue({ decks: [] });
            await c.setVisibility("visible", 5_000);
            expect(mockPlugin.getSessionHealth).toHaveBeenLastCalledWith({ quietForMs: 0 });
        });

        it("the screen back on after a long stretch off restores a healthy deck", async () => {
            const c = await started({ boot: [MK2] });
            await c.setVisibility("hidden");
            await c.screen(false);
            advance(60_000);
            mockPlugin.setBrightness.mockClear();
            await c.screen(true);
            expect(mockPlugin.getSessionHealth).toHaveBeenLastCalledWith({ quietForMs: 60_000 });
            expect(mockPlugin.restartSessions).not.toHaveBeenCalled();
            expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 50 });
        });

        describe("the gallery remote behind another app", () => {
            /** n gallery images, their thumbnails failing to load: each key shows #<index + 1>. */
            const images = (n: number) => range(n).map((i) => ({ index: i, url: `file:///g/${i}.jpg` }));
            /** The texts last written on key of MK01. */
            const lastFace = (key: number) => writes("MK01").filter((w) => w.key === key).at(-1)?.texts ?? [];

            it("« Suiv. » paints the next page, whose thumbnails open their own image", async () => {
                const c = await started({ boot: [MK2] });
                await c.ctrl.setGalleryActive(true, images(20));
                await c.setVisibility("hidden");
                mockPlugin.setKeyImage.mockClear();
                c.press("MK01", 13);
                await settle();
                expect(c.ctrl.currentGalleryPage()).toBe(1);
                expect(lastFace(0)).toContain("#13");
                expect(lastFace(12)).toContain("Préc.");
                c.press("MK01", 0);
                await settle();
                expect(c.trigger).toHaveBeenCalledWith(Events.STREAMDECK_GALLERY_OPEN, { index: 12 });
                mockPlugin.setKeyImage.mockClear();
                c.press("MK01", 12);
                await settle();
                expect(lastFace(0)).toContain("#1");
            });

            it("opened behind another app, the gallery is painted", async () => {
                const c = await started({ boot: [MK2] });
                await c.setVisibility("hidden");
                mockPlugin.setKeyImage.mockClear();
                await c.ctrl.setGalleryActive(true, images(3));
                await settle();
                expect(lastFace(0)).toContain("#1");
                expect(lastFace(14)).toContain("Retour");
            });

            it("a deck attached behind another app shows the gallery", async () => {
                const c = await started();
                await c.ctrl.setGalleryActive(true, images(3));
                await c.setVisibility("hidden");
                await c.connect(MK2);
                expect(lastFace(0)).toContain("#1");
                expect(lastFace(14)).toContain("Retour");
            });

            it("a repaint behind another app paints the gallery", async () => {
                const c = await started({ boot: [MK2] });
                await c.ctrl.setGalleryActive(true, images(3));
                await c.setVisibility("hidden");
                mockPlugin.setKeyImage.mockClear();
                await c.ctrl.repaintAll();
                expect(lastFace(14)).toContain("Retour");
            });

            it("screen off, « Suiv. » turns no page; the screen back on unlocked paints the page left", async () => {
                const c = await started({ boot: [MK2] });
                await c.ctrl.setGalleryActive(true, images(20));
                await c.setVisibility("hidden");
                await c.screen(false);
                mockPlugin.setKeyImage.mockClear();
                // The press lights the dark deck: neutral faces, no page turned.
                c.press("MK01", 13);
                await settle();
                expect(c.ctrl.currentGalleryPage()).toBe(0);
                expect(lastFace(0)).toEqual(["🔒"]);
                c.press("MK01", 13);
                await settle();
                expect(c.ctrl.currentGalleryPage()).toBe(0);
                await c.screen(true);
                expect(lastFace(0)).toContain("#1");
            });
        });

        describe("the gallery remote with the phone locked", () => {
            /** n gallery images, their thumbnails failing to load: each key shows #<index + 1>. */
            const images = (n: number) => range(n).map((i) => ({ index: i, url: `file:///g/${i}.jpg` }));
            /** The texts last written on key of MK01. */
            const lastFace = (key: number) => writes("MK01").filter((w) => w.key === key).at(-1)?.texts ?? [];
            /** Whether a write since the last clear drew a thumbnail of MK01. */
            const thumbWritten = () => writes("MK01").some((w) => w.texts.some((t) => t.startsWith("#")));

            it("the screen on locked paints neutral faces; the unlock paints the thumbnails", async () => {
                const c = await started({ boot: [MK2] });
                await c.ctrl.setGalleryActive(true, images(20));
                await c.setVisibility("hidden");
                await c.screen(false, true);
                mockPlugin.setKeyImage.mockClear();
                await c.screen(true, true);
                expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 50 });
                expect(keysWritten()).toEqual(range(15));
                // The thumbnails the dimmed deck kept are covered before it lights.
                const lit = mockPlugin.setBrightness.mock.invocationCallOrder.at(-1) ?? 0;
                expect(Math.max(...mockPlugin.setKeyImage.mock.invocationCallOrder)).toBeLessThan(lit);
                expect(thumbWritten()).toBe(false);
                expect(lastFace(0)).toEqual(["🔒"]);
                expect(lastFace(13)).toEqual([]);
                expect(lastFace(14)).toContain("Retour");
                mockPlugin.setKeyImage.mockClear();
                await c.unlock();
                expect(lastFace(0)).toContain("#1");
                expect(lastFace(13)).toContain("Suiv.");
            });

            it("with keep-awake, the screen going off turns the thumbnails neutral at once", async () => {
                const c = await started({ boot: [MK2] });
                c.keepAwake(true);
                await c.ctrl.setGalleryActive(true, images(3));
                await settle();
                expect(lastFace(0)).toContain("#1");
                mockPlugin.setKeyImage.mockClear();
                // Off before the keyguard locks: the screen off counts as locked.
                await c.screen(false, false);
                expect(mockPlugin.setBrightness).not.toHaveBeenCalledWith({ deckId: "MK01", percent: 0 });
                expect(thumbWritten()).toBe(false);
                expect(lastFace(0)).toEqual(["🔒"]);
                expect(lastFace(1)).toEqual([]);
            });

            it("locked, the page and thumbnail keys do nothing; « Retour » still goes back", async () => {
                const c = await started({ boot: [MK2] });
                await c.ctrl.setGalleryActive(true, images(20));
                await c.screen(true, true);
                expect(lastFace(0)).toEqual(["🔒"]);
                mockPlugin.setKeyImage.mockClear();
                c.press("MK01", 13);
                await settle();
                expect(c.ctrl.currentGalleryPage()).toBe(0);
                expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
                c.press("MK01", 0);
                expect(c.trigger).not.toHaveBeenCalledWith(Events.STREAMDECK_GALLERY_OPEN, expect.anything());
                c.press("MK01", 14);
                expect(c.trigger).toHaveBeenCalledWith(Events.STREAMDECK_GALLERY_BACK, {});
            });

            it("a deck attached locked shows neutral faces", async () => {
                const c = await started();
                await c.ctrl.setGalleryActive(true, images(3));
                await c.screen(true, true);
                await c.connect(MK2);
                expect(keysWritten("MK01")).toEqual(range(15));
                const lit = mockPlugin.setBrightness.mock.invocationCallOrder.at(-1) ?? 0;
                expect(Math.max(...mockPlugin.setKeyImage.mock.invocationCallOrder)).toBeLessThan(lit);
                expect(thumbWritten()).toBe(false);
                expect(lastFace(0)).toEqual(["🔒"]);
            });

            it("the gallery opened locked is painted neutral, and whole once unlocked", async () => {
                const c = await started({ boot: [MK2] });
                await c.screen(true, true);
                mockPlugin.setKeyImage.mockClear();
                await c.ctrl.setGalleryActive(true, images(3));
                await settle();
                expect(thumbWritten()).toBe(false);
                await c.unlock();
                expect(lastFace(0)).toContain("#1");
                expect(lastFace(2)).toContain("#3");
            });

            it("the lock not read yet counts as locked, until the plugin tells", async () => {
                mockPlugin.screenState.mockResolvedValue(undefined);
                const c = make({ boot: [MK2] });
                await c.ctrl.start();
                await settle();
                mockPlugin.setKeyImage.mockClear();
                await c.ctrl.setGalleryActive(true, images(3));
                await settle();
                expect(thumbWritten()).toBe(false);
                expect(lastFace(0)).toEqual(["🔒"]);
                c.press("MK01", 0);
                await settle();
                expect(c.trigger).not.toHaveBeenCalledWith(Events.STREAMDECK_GALLERY_OPEN, expect.anything());
                listeners["lockChanged"]({ locked: false });
                await settle();
                expect(lastFace(0)).toContain("#1");
            });

            it("the gallery shown has the plugin watch the lock, until it leaves or the controller stops", async () => {
                const c = await started({ boot: [MK2] });
                expect(mockPlugin.watchLock).not.toHaveBeenCalled();
                await c.ctrl.setGalleryActive(true, images(3));
                await settle();
                expect(mockPlugin.watchLock).toHaveBeenLastCalledWith({ on: true });
                await c.ctrl.setGalleryActive(false);
                await settle();
                expect(mockPlugin.watchLock).toHaveBeenLastCalledWith({ on: false });
                await c.ctrl.setGalleryActive(true, images(3));
                await c.ctrl.stop();
                await settle();
                expect(mockPlugin.watchLock).toHaveBeenLastCalledWith({ on: false });
                expect(mockPlugin.watchLock).toHaveBeenCalledTimes(4);
            });

            it("locked with the screen on, as the poll reports it, the thumbnails turn neutral", async () => {
                const c = await started({ boot: [MK2] });
                await c.ctrl.setGalleryActive(true, images(20));
                await settle();
                expect(lastFace(0)).toContain("#1");
                mockPlugin.setKeyImage.mockClear();
                await c.lock();
                expect(thumbWritten()).toBe(false);
                expect(lastFace(0)).toEqual(["🔒"]);
                expect(lastFace(13)).toEqual([]);
            });

            it("a press reads the lock first: locked unseen, it opens nothing and the faces turn neutral", async () => {
                const c = await started({ boot: [MK2] });
                await c.ctrl.setGalleryActive(true, images(20));
                await settle();
                // Locked with the screen on, before any lockChanged.
                mockPlugin.screenState.mockResolvedValue({ on: true, locked: true });
                mockPlugin.setKeyImage.mockClear();
                c.press("MK01", 0);
                await settle();
                expect(c.trigger).not.toHaveBeenCalledWith(Events.STREAMDECK_GALLERY_OPEN, expect.anything());
                expect(thumbWritten()).toBe(false);
                expect(lastFace(0)).toEqual(["🔒"]);
                c.press("MK01", 13);
                await settle();
                expect(c.ctrl.currentGalleryPage()).toBe(0);
            });

            it("a press whose lock read fails opens nothing", async () => {
                const c = await started({ boot: [MK2] });
                await c.ctrl.setGalleryActive(true, images(20));
                await settle();
                mockPlugin.screenState.mockRejectedValue(new Error("bridge gone"));
                c.press("MK01", 0);
                c.press("MK01", 13);
                await settle();
                expect(c.trigger).not.toHaveBeenCalledWith(Events.STREAMDECK_GALLERY_OPEN, expect.anything());
                expect(c.ctrl.currentGalleryPage()).toBe(0);
            });

            it("the gallery opened reads the lock before its first paint", async () => {
                const c = await started({ boot: [MK2] });
                mockPlugin.screenState.mockResolvedValue({ on: true, locked: true });
                mockPlugin.setKeyImage.mockClear();
                await c.ctrl.setGalleryActive(true, images(3));
                await settle();
                expect(thumbWritten()).toBe(false);
                expect(lastFace(0)).toEqual(["🔒"]);
            });

            it("the gallery left while its lock read runs paints the home surface last", async () => {
                const c = await started({ boot: [MK2] });
                mockPlugin.setKeyImage.mockClear();
                const opening = c.ctrl.setGalleryActive(true, images(3));
                await c.ctrl.setGalleryActive(false);
                await opening;
                await settle();
                expect(thumbWritten()).toBe(false);
                expect(lastFace(14)).not.toContain("Retour");
            });

            it("back to the page, the lock is read again before the repaint", async () => {
                const c = await started({ boot: [MK2] });
                await c.ctrl.setGalleryActive(true, images(3));
                await c.setVisibility("hidden");
                mockPlugin.screenState.mockResolvedValue({ on: true, locked: true });
                mockPlugin.setKeyImage.mockClear();
                await c.setVisibility("visible");
                expect(keysWritten("MK01")).toEqual(range(15));
                expect(thumbWritten()).toBe(false);
                expect(lastFace(0)).toEqual(["🔒"]);
            });

            it("hidden again before the lock read on the way back ends, a lock it finds turns the thumbnails neutral", async () => {
                const c = await started({ boot: [MK2] });
                await c.ctrl.setGalleryActive(true, images(3));
                await settle();
                expect(lastFace(0)).toContain("#1");
                await c.setVisibility("hidden");
                mockPlugin.screenState.mockResolvedValue({ on: true, locked: true });
                mockPlugin.setKeyImage.mockClear();
                // Back to the page, then behind another app at once, the
                // screen on: the deck stays lit, its read finds the lock.
                visibility = "visible";
                visibilityCb?.();
                visibility = "hidden";
                visibilityCb?.();
                await settle();
                expect(thumbWritten()).toBe(false);
                expect(lastFace(0)).toEqual(["🔒"]);
            });

            it("a lockChanged during a press's lock read wins over the read", async () => {
                const c = await started({ boot: [MK2] });
                await c.ctrl.setGalleryActive(true, images(20));
                await settle();
                let answer: (v: { on: boolean; locked: boolean }) => void = () => {};
                mockPlugin.screenState.mockReturnValueOnce(new Promise((r) => { answer = r; }));
                c.press("MK01", 0);
                await c.lock();
                expect(lastFace(0)).toEqual(["🔒"]);
                mockPlugin.setKeyImage.mockClear();
                // The read started before the lock answers unlocked.
                answer({ on: true, locked: false });
                await settle();
                expect(c.trigger).not.toHaveBeenCalledWith(Events.STREAMDECK_GALLERY_OPEN, expect.anything());
                expect(thumbWritten()).toBe(false);
            });

            it("a screenChanged during the gallery's opening read wins over the read", async () => {
                const c = await started({ boot: [MK2] });
                let answer: (v: { on: boolean; locked: boolean }) => void = () => {};
                mockPlugin.screenState.mockReturnValueOnce(new Promise((r) => { answer = r; }));
                mockPlugin.setKeyImage.mockClear();
                const opening = c.ctrl.setGalleryActive(true, images(3));
                await c.screen(true, true);
                answer({ on: true, locked: false });
                await opening;
                await settle();
                expect(thumbWritten()).toBe(false);
                expect(lastFace(0)).toEqual(["🔒"]);
            });

            it("locked at start, the gallery stays neutral", async () => {
                mockPlugin.screenState.mockResolvedValue({ on: true, locked: true });
                const c = make({ boot: [MK2] });
                await c.ctrl.start();
                await settle();
                mockPlugin.setKeyImage.mockClear();
                await c.ctrl.setGalleryActive(true, images(3));
                await settle();
                expect(thumbWritten()).toBe(false);
                expect(lastFace(0)).toEqual(["🔒"]);
            });
        });

        it("locked, the audio and video keys start nothing and say why; a stop still works", async () => {
            const c = await started({ boot: [MK2] });
            c.emit(Events.STREAMDECK_NOTE_PAGE_ACTIVE, { active: true });
            await c.screen(true, true);
            expect(phoneLocked()).toBe(true);
            c.press("MK01", 3);
            c.press("MK01", 2);
            await settle();
            expect(c.trigger).not.toHaveBeenCalledWith(Events.STREAMDECK_ADD_AUDIO, expect.anything());
            expect(c.trigger).not.toHaveBeenCalledWith(Events.STREAMDECK_ADD_VIDEO, expect.anything());
            expect(c.log).toHaveBeenCalledWith("streamdeck key 3 note_add_audio: not started, phone locked");
            c.emit(Events.NOTE_RECORDING, { kind: "audio", active: true });
            await settle();
            c.press("MK01", 3);
            expect(c.trigger).toHaveBeenCalledWith(Events.STREAMDECK_STOP_RECORDING, { kind: "audio", deckId: "MK01" });
            await c.unlock();
            expect(phoneLocked()).toBe(false);
            await c.ctrl.stop();
            expect(phoneLockSource()).toBeNull();
        });

        it("an audio or video key reads the lock first: locked unseen, it starts nothing", async () => {
            const c = await started({ boot: [MK2] });
            c.emit(Events.STREAMDECK_NOTE_PAGE_ACTIVE, { active: true });
            await settle();
            // Locked with the screen on, before any lockChanged.
            mockPlugin.screenState.mockResolvedValue({ on: true, locked: true });
            c.press("MK01", 3);
            c.press("MK01", 2);
            await settle();
            expect(c.trigger).not.toHaveBeenCalledWith(Events.STREAMDECK_ADD_AUDIO, expect.anything());
            expect(c.trigger).not.toHaveBeenCalledWith(Events.STREAMDECK_ADD_VIDEO, expect.anything());
            expect(c.log).toHaveBeenCalledWith("streamdeck key 3 note_add_audio: not started, phone locked");
            expect(phoneLocked()).toBe(true);
        });

        it("an audio key whose lock read fails starts nothing", async () => {
            const c = await started({ boot: [MK2] });
            c.emit(Events.STREAMDECK_NOTE_PAGE_ACTIVE, { active: true });
            await settle();
            mockPlugin.screenState.mockRejectedValue(new Error("bridge gone"));
            c.press("MK01", 3);
            await settle();
            expect(c.trigger).not.toHaveBeenCalledWith(Events.STREAMDECK_ADD_AUDIO, expect.anything());
            expect(c.log).toHaveBeenCalledWith("streamdeck key 3 note_add_audio: not started, phone locked");
        });

        it("unlocked as read at the press, an audio key starts its recording", async () => {
            const c = await started({ boot: [MK2] });
            c.emit(Events.STREAMDECK_NOTE_PAGE_ACTIVE, { active: true });
            await settle();
            mockPlugin.screenState.mockClear();
            c.press("MK01", 3);
            await settle();
            expect(mockPlugin.screenState).toHaveBeenCalledTimes(1);
            expect(c.trigger).toHaveBeenCalledWith(Events.STREAMDECK_ADD_AUDIO, { deckId: "MK01" });
        });

        describe("a press on the deck dark with the screen off", () => {
            it("lights the deck without running its key; the next press runs", async () => {
                const c = await started({ boot: [MK2] });
                await c.setVisibility("hidden");
                await c.screen(false);
                expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 0 });
                c.press("MK01", 0);
                await settle();
                expect(navigations(c.trigger)).toEqual([]);
                expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 50 });
                expect(c.ctrl.isLit()).toBe(true);
                expect(c.log).toHaveBeenCalledWith("streamdeck key 0: deck lit, key not run");
                c.press("MK01", 0);
                await settle();
                expect(navigations(c.trigger)).toEqual(["/note/n1"]);
            });

            it("paints the faces the deck missed while dark", async () => {
                const c = await started({ boot: [MK2] });
                await c.screen(false);
                c.layouts.save(valid(buildProfile("music", "mk2", [])));
                await settle();
                mockPlugin.setKeyImage.mockClear();
                c.press("MK01", 0);
                await settle();
                expect(keysWritten()).toEqual(range(15));
            });

            it("the deck goes dark again after PRESS_LIT_MS without a press, the screen still off", async () => {
                vi.useRealTimers();
                vi.useFakeTimers();
                vi.setSystemTime(clock);
                const c = await startedFake({ boot: [MK2] });
                await c.screen(false);
                c.press("MK01", 0);
                await vi.advanceTimersByTimeAsync(PRESS_LIT_MS - 1_000);
                // A press while lit runs, and keeps the deck lit longer.
                c.press("MK01", 14);
                await vi.advanceTimersByTimeAsync(PRESS_LIT_MS - 1_000);
                expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 50 });
                await vi.advanceTimersByTimeAsync(1_000);
                expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 0 });
                expect(c.ctrl.isLit()).toBe(false);
            });

            it("the screen back on keeps the deck lit past PRESS_LIT_MS", async () => {
                vi.useRealTimers();
                vi.useFakeTimers();
                vi.setSystemTime(clock);
                const c = await startedFake({ boot: [MK2] });
                await c.screen(false);
                c.press("MK01", 0);
                await vi.advanceTimersByTimeAsync(1_000);
                await c.screen(true);
                mockPlugin.setBrightness.mockClear();
                await vi.advanceTimersByTimeAsync(PRESS_LIT_MS);
                expect(mockPlugin.setBrightness).not.toHaveBeenCalled();
                expect(c.ctrl.isLit()).toBe(true);
            });

            it("a deck kept lit by keep-awake runs the press at once", async () => {
                const c = await started({ boot: [MK2] });
                c.keepAwake(true);
                await c.screen(false);
                c.press("MK01", 0);
                await settle();
                expect(navigations(c.trigger)).toEqual(["/note/n1"]);
            });

            it("keep-awake turned off while the press keeps the deck lit leaves it lit", async () => {
                const c = await started({ boot: [MK2] });
                c.keepAwake(true);
                await c.screen(false);
                c.keepAwake(false);
                await settle();
                expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 0 });
                c.press("MK01", 0);
                await settle();
                mockPlugin.setBrightness.mockClear();
                c.keepAwake(true);
                c.keepAwake(false);
                await settle();
                expect(mockPlugin.setBrightness).not.toHaveBeenCalled();
            });
        });

        describe("the deck lit for the music only", () => {
            /** The texts last written on key of MK01. */
            const lastFace = (key: number) => writes("MK01").filter((w) => w.key === key).at(-1)?.texts ?? [];
            const images = (n: number) => range(n).map((i) => ({ index: i, url: `file:///g/${i}.jpg` }));

            it.each(["media", "neo"] as const)("%s: the screen going off keeps the deck lit, its note and gallery keys 🌙; back on, they return", async (mode) => {
                const c = await started({ boot: [MK2] });
                c.sleepMode(mode);
                await settle();
                mockPlugin.setKeyImage.mockClear();
                await c.screen(false, true);
                expect(mockPlugin.setBrightness).not.toHaveBeenCalledWith({ deckId: "MK01", percent: 0 });
                expect(c.ctrl.isLit()).toBe(true);
                expect(lastFace(0)[0]).toBe("🌙");
                expect(lastFace(1)[0]).toBe("🌙");
                mockPlugin.setKeyImage.mockClear();
                await c.screen(true, true);
                expect(lastFace(0)[0]).not.toBe("🌙");
                expect(lastFace(1)[0]).not.toBe("🌙");
            });

            it.each(["media", "neo"] as const)("%s asleep, a note or library key does nothing and a page key turns the page", async (mode) => {
                const c = await started({ boot: [MK2] });
                c.sleepMode(mode);
                await c.screen(false, true);
                c.press("MK01", 0);
                await settle();
                expect(navigations(c.trigger)).toEqual([]);
                expect(c.log).toHaveBeenCalledWith("streamdeck key 0 note_new: screen off, music only");
                expect(c.log).not.toHaveBeenCalledWith("streamdeck key 0: deck lit, key not run");
                c.layouts.save(pagesLayout("mk2", 2));
                await settle();
                c.press("MK01", 1);
                c.press("MK01", 14);
                await settle();
                expect(navigations(c.trigger)).toEqual([]);
                expect(c.ctrl.currentPage("MK01")).toBe(1);
            });

            it("the gallery open, the screen off shows the home surface; back on, the gallery", async () => {
                const c = await started({ boot: [MK2] });
                c.sleepMode("media");
                await c.ctrl.setGalleryActive(true, images(20));
                await settle();
                expect(lastFace(14)).toContain("Retour");
                mockPlugin.setKeyImage.mockClear();
                await c.screen(false, true);
                expect(lastFace(0)[0]).toBe("🌙");
                expect(lastFace(14)).not.toContain("Retour");
                // The gallery's back key is no longer there.
                c.press("MK01", 14);
                await settle();
                expect(c.trigger).not.toHaveBeenCalledWith(Events.STREAMDECK_GALLERY_BACK, expect.anything());
                mockPlugin.setKeyImage.mockClear();
                await c.screen(true, true);
                expect(lastFace(0)).toEqual(["🔒"]);
                expect(lastFace(14)).toContain("Retour");
            });

            it("chosen with the screen off, the note keys turn 🌙 at once; dark chosen, the deck dims", async () => {
                const c = await started({ boot: [MK2] });
                c.keepAwake(true);
                await c.screen(false, true);
                mockPlugin.setKeyImage.mockClear();
                c.sleepMode("media");
                await settle();
                expect(lastFace(0)[0]).toBe("🌙");
                c.sleepMode("off");
                await settle();
                expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 0 });
            });

            it("chosen with the deck dark, the deck lights with its note keys 🌙", async () => {
                const c = await started({ boot: [MK2] });
                await c.screen(false, true);
                mockPlugin.setKeyImage.mockClear();
                c.sleepMode("media");
                await settle();
                expect(mockPlugin.setBrightness).toHaveBeenLastCalledWith({ deckId: "MK01", percent: 50 });
                expect(lastFace(0)[0]).toBe("🌙");
            });
        });

        /** started() under fake timers: settles with the timers advanced by 0. */
        async function startedFake(opts: { boot?: DeckInfo[] } = {}) {
            let state = { on: true, locked: false };
            const set = (next: Partial<typeof state>) => {
                state = { ...state, ...next };
                mockPlugin.screenState.mockResolvedValue(state);
            };
            set({});
            const c = make(opts);
            await c.ctrl.start();
            await vi.advanceTimersByTimeAsync(0);
            const screen = async (on: boolean, locked = false) => {
                set({ on, locked });
                listeners["screenChanged"]({ on, locked });
                await vi.advanceTimersByTimeAsync(0);
            };
            return { ...c, screen };
        }

        it("keep-awake turned off behind another app, screen on, leaves the deck lit", async () => {
            const c = await started({ boot: [MK2] });
            c.keepAwake(true);
            await c.setVisibility("hidden");
            mockPlugin.setBrightness.mockClear();
            c.keepAwake(false);
            await settle();
            expect(mockPlugin.setBrightness).not.toHaveBeenCalled();
        });
    });
});
