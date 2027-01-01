/**
 * Media keys on the deck: their faces follow the player's state and the
 * library's albums, only the keys whose face changed are written, album
 * covers load once per source without holding a paint, and nothing but a
 * press on a media key calls a player command. Faces are read back from
 * the bytes: the canvas stub encodes what was drawn (the background, the
 * texts and the cover image).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeckInfo, DeckModel, NeoLedsConfig } from "../plugins/streamDeckPlugin";
import { NEO_LED_DEFAULTS, NEO_LED_MUSICS, neoLedsConfig, storeNeoLedSettings } from "../services/streamdeck/neoLeds";
import { Events } from "../constants/events";
import { emptySnapshot, type PlayerSnapshot, type PlayOutcome } from "../services/media/mediaPlayerService";
import type { MediaAlbum, MediaRoot } from "../services/media/mediaLibraryStore";
import type { DeckMediaDeps } from "../services/streamdeck/deckActions";
import { validateLayout, type DeckLayout } from "../services/streamdeck/deckLayout";
import type { DeckLayoutSource } from "../services/streamdeck/deckLayoutStore";
import { DECK_GRIDS } from "../services/streamdeck/deckModels";
import { buildProfile, defaultLayout } from "../services/streamdeck/deckProfiles";
import { DeckScreenInput } from "../services/streamdeck/deckScreenInput";

interface KeyWrite {
    deckId: string;
    key: number;
    bytes: string;
    format: string;
}
type Handler = (ev: unknown) => unknown;
interface NativeKey {
    key: number;
    action: string;
    faces: Record<string, string>;
    page?: number;
    now?: string;
    tag?: string;
}
interface NativePush {
    deckId: string;
    pages: { keys: NativeKey[] }[];
    page: number;
    blank?: string;
    strings?: { trackOf: string };
    touch?: boolean;
}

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
            setNativeMediaKeys: vi.fn<(o: NativePush) => Promise<{ keys: number; pages: number; page: number }>>(),
            setNativePage: vi.fn<(o: { deckId: string; page: number }) => Promise<{ page: number }>>(),
            nativeKeysState: vi.fn<() => Promise<{ active: boolean; pages: Record<string, number> }>>(),
            setNeoLeds: vi.fn<(o: NeoLedsConfig) => Promise<void>>(),
            flashNeoLed: vi.fn<(o: { index: number }) => Promise<void>>(),
            addListener: vi.fn<(name: string, fn: Handler) => Promise<{ remove: () => Promise<void> }>>(),
        },
        listeners: ls,
    };
});

vi.mock("../plugins/streamDeckPlugin", () => ({ StreamDeckPlugin: mockPlugin }));

import { StreamDeckController } from "../services/streamDeckController";

let visibility: "visible" | "hidden" = "visible";
let visibilityCb: (() => void) | undefined;

interface Drawn {
    bg: string;
    texts: string[];
    cover: string | null;
}

/** A document whose canvases encode what they drew, so a write tells its face. */
function stubDocument(): void {
    vi.stubGlobal("document", {
        get visibilityState() { return visibility; },
        addEventListener: (evt: string, cb: () => void) => {
            if (evt === "visibilitychange") visibilityCb = cb;
        },
        createElement: () => {
            const drawn: Drawn = { bg: "", texts: [], cover: null };
            let style = "";
            const ctx = {
                translate() {}, rotate() {},
                drawImage(img: { src: string }) { drawn.cover = img.src; },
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

/** The image loads: every src set, the sources that fail, and loads held by the test. */
const images = {
    loads: [] as string[],
    failing: new Set<string>(),
    hold: false,
    pending: [] as (() => void)[],
};

/** An Image that loads (or fails) a turn after its src is set, or when the test releases it. */
class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 100;
    naturalHeight = 100;
    private url = "";
    get src(): string { return this.url; }
    set src(v: string) {
        this.url = v;
        images.loads.push(v);
        const done = () => (images.failing.has(v) ? this.onerror?.() : this.onload?.());
        if (images.hold) images.pending.push(done);
        else setTimeout(done, 0);
    }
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

function valid(layout: DeckLayout): DeckLayout {
    const check = validateLayout(layout);
    if (!check.ok) throw new Error(`invalid test layout: ${check.error} ${check.page} ${check.key}`);
    return check.layout;
}

function fakeLayouts() {
    const stored: Partial<Record<DeckModel, DeckLayout>> = {};
    const subs = new Set<(m: DeckModel) => void>();
    const src: DeckLayoutSource = {
        layoutFor: (m) => stored[m] ?? defaultLayout(m),
        isReady: () => true,
        ready: () => Promise.resolve(),
        subscribe: (fn) => {
            subs.add(fn);
            return () => { subs.delete(fn); };
        },
    };
    return {
        src,
        stored,
        save(l: DeckLayout) {
            stored[l.model] = l;
            for (const fn of subs) fn(l.model);
        },
    };
}

const ROOT = "saf-0123456789abcdef";

const ROOTS: MediaRoot[] = [{
    id: ROOT, kind: "saf", uri: "content://invented.example/tree/1", name: "Musique",
    writable: true, addedAt: "2026-01-01T00:00:00Z", scannedAt: null, scanError: null,
}];

function album(n: number, coverUri: string | null = null, signature = ""): MediaAlbum {
    return {
        id: `alb${n}`, rootId: ROOT, relPath: `Musique/A${n}`, name: `A${n}`,
        trackCount: 3, audioCount: 3, videoCount: 0, durationMs: 1000, artist: null,
        coverUri, signature, searchText: "", updatedAt: "2026-01-01T00:00:00Z",
    };
}

function snap(over: Partial<PlayerSnapshot> = {}): PlayerSnapshot {
    return { ...emptySnapshot(1000), phase: "live", count: 3, ...over };
}

/** A player whose state the test sets and publishes, its commands spies; a library over albums. */
function fakeMedia(initial: PlayerSnapshot, albums: MediaAlbum[]) {
    let current = initial;
    const subs = new Set<(s: PlayerSnapshot) => void>();
    const player = {
        snapshot: vi.fn(() => current),
        subscribe: vi.fn((fn: (s: PlayerSnapshot) => void) => {
            subs.add(fn);
            return () => { subs.delete(fn); };
        }),
        toggle: vi.fn(async () => {}),
        next: vi.fn(async () => {}),
        previous: vi.fn(async () => {}),
        volume: vi.fn(async (_d: "up" | "down") => ({ level: 5, max: 15 })),
        setShuffle: vi.fn(async (_on: boolean) => {}),
        cycleRepeat: vi.fn(async () => {}),
        tagAction: vi.fn(async (_text: string): Promise<PlayOutcome> => ({ kind: "playing" })),
        tagActionInActivity: vi.fn(async (_text: string): Promise<PlayOutcome> => ({ kind: "playing" })),
    };
    const lib = { roots: ROOTS, albums };
    const library = {
        listRoots: vi.fn(async () => lib.roots),
        listAlbums: vi.fn(async () => lib.albums),
    };
    const deps: DeckMediaDeps = { player, library };
    const publish = (s: PlayerSnapshot) => {
        current = s;
        for (const fn of subs) fn(s);
    };
    return { deps, player, library, lib, publish };
}

const COMMANDS = [
    "toggle", "next", "previous", "volume", "setShuffle", "cycleRepeat", "tagAction", "tagActionInActivity",
] as const;

/** Lets every pending promise and zero-delay timer run; needs a real setTimeout. */
async function settle(): Promise<void> {
    for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
}

let clock = 100_000;

function make(opts: { boot?: DeckInfo[]; player?: PlayerSnapshot; albums?: MediaAlbum[] } = {}) {
    mockPlugin.listDecks.mockResolvedValue({ decks: opts.boot ?? [] });
    const layouts = fakeLayouts();
    const media = fakeMedia(opts.player ?? snap(), opts.albums ?? []);
    const handlers = new Map<string, Set<(e: { detail: unknown }) => void>>();
    const bus = {
        trigger: vi.fn<(name: string, payload: Record<string, unknown>) => void>(),
        addEventListener(name: string, fn: (e: { detail: unknown }) => void) {
            const set = handlers.get(name) ?? new Set();
            set.add(fn);
            handlers.set(name, set);
        },
        removeEventListener(name: string, fn: (e: { detail: unknown }) => void) {
            handlers.get(name)?.delete(fn);
        },
    };
    const emit = (name: string, detail: unknown) => {
        for (const fn of handlers.get(name) ?? []) fn({ detail });
    };
    const log = vi.fn<(text: string) => void>();
    // A screen input of its own per controller: the app's one outlives each test.
    const screen = new DeckScreenInput();
    const ctrl = new StreamDeckController(bus, { getNewId: () => "n1" }, { layouts: layouts.src, media: media.deps, log, screenInput: screen });
    const press = (deckId: string, key: number) => {
        clock += 1000;
        vi.setSystemTime(clock);
        listeners["keyChanged"]({ deckId, key, pressed: true });
    };
    const connect = async (info: DeckInfo) => {
        await listeners["deckConnected"]({ deckId: info.deckId, info });
        await settle();
    };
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
    /** A tap on touch point index of a Neo, a second after the last press. */
    const touch = (deckId: string, index: number, pressed = true) => {
        clock += 1000;
        vi.setSystemTime(clock);
        listeners["neoTouched"]({ deckId, index, pressed });
    };
    /** A press of key from the key editor's live view, a second after the last press. */
    const screenPress = (deckId: string, key: number) => {
        clock += 1000;
        vi.setSystemTime(clock);
        screen.emit("keyChanged", { deckId, key, pressed: true, atMs: clock });
        screen.emit("keyChanged", { deckId, key, pressed: false, atMs: clock });
    };
    return { ctrl, layouts, media, log, press, connect, setVisibility, keepAwake, sleepMode, touch, emit, bus, screen, screenPress };
}

/** The music profile of model with albums in its slots, stored for model. */
function storeMusic(c: ReturnType<typeof make>, model: DeckModel, albums: MediaAlbum[]): DeckLayout {
    const layout = valid(buildProfile("music", model, albums));
    c.layouts.stored[model] = layout;
    return layout;
}

const MK2 = deckInfo("mk2", "MK01");
const NEO: DeckInfo = { ...deckInfo("neo", "NE01"), touchPoints: 2, capabilities: ["keys", "infobars", "touchpoints"] };

/** A two-page Neo layout: play/pause, a note key and page_next on page
 *  0; a go to page 0, shuffle and page_previous on page 1. */
function neoPages(c: ReturnType<typeof make>): DeckLayout {
    const empty = (n: number) => new Array<null>(n).fill(null);
    const layout = valid({
        v: 1, model: "neo", pages: [
            { keys: [{ action: "media_toggle" }, { action: "note_new" }, { action: "page_next" }, ...empty(5)] },
            { keys: [{ action: "page_go", page: 0 }, { action: "media_shuffle" }, { action: "page_previous" }, ...empty(5)] },
        ],
    });
    c.layouts.stored.neo = layout;
    return layout;
}

/** The texts a pushed face draws. */
function faceTexts(b64: string): string[] {
    return (JSON.parse(Buffer.from(b64, "base64").toString()) as Drawn).texts;
}
const MINI = deckInfo("mini", "MI01");

describe("StreamDeckController media keys", () => {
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
        mockPlugin.setNativeMediaKeys.mockResolvedValue({ keys: 0, pages: 0, page: 0 });
        mockPlugin.setNativePage.mockImplementation(async (o) => ({ page: o.page }));
        mockPlugin.nativeKeysState.mockResolvedValue({ active: false, pages: {} });
        mockPlugin.setNeoLeds.mockResolvedValue(undefined);
        mockPlugin.flashNeoLed.mockResolvedValue(undefined);
        mockPlugin.addListener.mockImplementation(async (name, fn) => {
            listeners[name] = fn;
            return { remove: async () => {} };
        });
        for (const k of Object.keys(listeners)) delete listeners[k];
        visibility = "visible";
        visibilityCb = undefined;
        images.loads = [];
        images.failing.clear();
        images.hold = false;
        images.pending = [];
        vi.useFakeTimers({ toFake: ["Date"] });
        clock = 100_000;
        vi.setSystemTime(clock);
        stubDocument();
        vi.stubGlobal("Image", FakeImage);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("an album key pressed while hidden with the player stopped starts through the activity", async () => {
        for (const awake of [false, true]) {
            const albums = [album(1)];
            const c = make({ boot: [MK2], albums, player: snap({ playing: false }) });
            storeMusic(c, "mk2", albums);
            c.keepAwake(awake);
            // Behind another app, screen on: the deck is lit and takes presses.
            mockPlugin.screenState.mockResolvedValue({ on: true, locked: false });
            await c.ctrl.start();
            await settle();
            await c.setVisibility("hidden");
            // Key 8 holds A1 on the 3×5 music page.
            c.press("MK01", 8);
            expect(c.media.player.tagActionInActivity).toHaveBeenCalledTimes(1);
            expect(c.media.player.tagActionInActivity.mock.calls[0][0]).toContain('"p":"Musique/A1"');
            expect(c.media.player.tagAction).not.toHaveBeenCalled();
            await c.ctrl.stop();
        }
    });

    it("an album key pressed while visible, or hidden while playing, sends its tag bound", async () => {
        for (const [hidden, playing] of [[false, false], [false, true], [true, true]] as const) {
            const albums = [album(1)];
            const c = make({ boot: [MK2], albums, player: snap({ playing }) });
            storeMusic(c, "mk2", albums);
            c.keepAwake(true);
            await c.ctrl.start();
            await settle();
            if (hidden) await c.setVisibility("hidden");
            c.press("MK01", 8);
            expect(c.media.player.tagAction).toHaveBeenCalledTimes(1);
            expect(c.media.player.tagAction.mock.calls[0][0]).toContain('"p":"Musique/A1"');
            expect(c.media.player.tagActionInActivity).not.toHaveBeenCalled();
            await c.ctrl.stop();
        }
    });

    it("with the phone locked, the music keys are painted and still play", async () => {
        mockPlugin.screenState.mockResolvedValue({ on: true, locked: true });
        const albums = [album(1)];
        const c = make({ boot: [MK2], albums, player: snap({ playing: true }) });
        storeMusic(c, "mk2", albums);
        await c.ctrl.start();
        await settle();
        listeners["screenChanged"]({ on: true, locked: true });
        await settle();
        expect(mockPlugin.setKeyImage).toHaveBeenCalled();
        c.press("MK01", 8);
        expect(c.media.player.tagAction).toHaveBeenCalledTimes(1);
        await c.ctrl.stop();
    });

    it("lit for the music only, screen off, the music keys play and follow the player", async () => {
        mockPlugin.screenState.mockResolvedValue({ on: true, locked: false });
        const albums = [album(1)];
        const c = make({ boot: [MK2], albums, player: snap({ playing: false }) });
        storeMusic(c, "mk2", albums);
        c.sleepMode("media");
        await c.ctrl.start();
        await settle();
        await c.setVisibility("hidden");
        listeners["screenChanged"]({ on: false, locked: true });
        await settle();
        expect(c.ctrl.isLit()).toBe(true);
        expect(mockPlugin.setBrightness).not.toHaveBeenCalledWith({ deckId: "MK01", percent: 0 });
        c.press("MK01", 8);
        expect(c.media.player.tagActionInActivity).toHaveBeenCalledTimes(1);
        mockPlugin.setKeyImage.mockClear();
        c.media.publish(snap({ playing: true }));
        await settle();
        expect(mockPlugin.setKeyImage).toHaveBeenCalled();
        await c.ctrl.stop();
    });

    it("a press delivered over 2 s after it happened is dropped, logged, unless held", async () => {
        const c = make({ boot: [MK2], player: snap({ playing: true }) });
        storeMusic(c, "mk2", []);
        await c.ctrl.start();
        await settle();
        clock += 10_000;
        vi.setSystemTime(clock);
        // Key 1 is the toggle of the 3×5 music page.
        listeners["keyChanged"]({ deckId: "MK01", key: 1, pressed: true, atMs: clock - 2_500 });
        expect(c.media.player.toggle).not.toHaveBeenCalled();
        expect(c.log).toHaveBeenCalledWith("streamdeck key 1: stale press dropped, 2.5 s late");
        clock += 1_000;
        vi.setSystemTime(clock);
        listeners["keyChanged"]({ deckId: "MK01", key: 1, pressed: true, atMs: clock - 2_500, held: true });
        expect(c.media.player.toggle).toHaveBeenCalledTimes(1);
        clock += 1_000;
        vi.setSystemTime(clock);
        listeners["keyChanged"]({ deckId: "MK01", key: 1, pressed: true, atMs: clock - 100 });
        expect(c.media.player.toggle).toHaveBeenCalledTimes(2);
        await c.ctrl.stop();
    });

    it("kept lit, every page of the layout goes to the plugin with its faces and the page shown", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, shuffle: false }) });
        neoPages(c);
        await c.ctrl.start();
        await settle();
        // « Goes dark »: the plugin never runs a key, nothing is pushed.
        expect(mockPlugin.setNativeMediaKeys).not.toHaveBeenCalled();
        c.sleepMode("media");
        await settle();
        expect(mockPlugin.setNativeMediaKeys).toHaveBeenCalledTimes(1);
        const pushed = mockPlugin.setNativeMediaKeys.mock.calls[0][0];
        expect(pushed.deckId).toBe("NE01");
        expect(pushed.page).toBe(0);
        expect(typeof pushed.blank).toBe("string");
        // The Neo strip the plugin draws names the track in the app's language.
        expect(pushed.strings?.trackOf).toMatch(/\{index\}.*\{count\}/);
        expect(pushed.pages).toHaveLength(2);
        const [p0, p1] = pushed.pages.map((p) => new Map(p.keys.map((k) => [k.key, k])));
        expect([...p0.keys()].sort()).toEqual([0, 1, 2]);
        expect(Object.keys(p0.get(0)!.faces).sort()).toEqual(["paused", "playing"]);
        expect(faceTexts(p0.get(0)!.faces.paused)).toContain("▶️");
        // A key that needs the screen shows the 🌙 of the music mode.
        expect(p0.get(1)?.action).toBe("note_new");
        expect(faceTexts(p0.get(1)!.faces.default)[0]).toBe("🌙");
        expect(p0.get(2)?.action).toBe("page_next");
        expect(p1.get(0)).toMatchObject({ action: "page_go", page: 0 });
        expect(p1.get(1)).toMatchObject({ action: "media_shuffle", now: "off" });
        expect(Object.keys(p1.get(1)!.faces).sort()).toEqual(["off", "on"]);
        // A play/pause change draws no new face: nothing is pushed.
        c.media.publish(snap({ playing: false, shuffle: false }));
        await settle();
        expect(mockPlugin.setNativeMediaKeys).toHaveBeenCalledTimes(1);
        // The page turned while the page runs goes alone, the faces kept.
        c.press("NE01", 2);
        await settle();
        expect(c.ctrl.currentPage("NE01")).toBe(1);
        expect(mockPlugin.setNativePage).toHaveBeenLastCalledWith({ deckId: "NE01", page: 1 });
        expect(mockPlugin.setNativeMediaKeys).toHaveBeenCalledTimes(1);
        c.sleepMode("off");
        await settle();
        expect(mockPlugin.setNativeMediaKeys).toHaveBeenLastCalledWith({ deckId: "NE01", pages: [], page: 0, strings: { trackOf: expect.any(String) }, touch: false });
        await c.ctrl.stop();
    });

    it("in « neo » as in « media », the pages handed draw 🌙 on the keys that need the screen", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true }) });
        neoPages(c);
        c.sleepMode("neo");
        await c.ctrl.start();
        await settle();
        const pushed = mockPlugin.setNativeMediaKeys.mock.lastCall?.[0];
        const note = pushed?.pages[0].keys.find((k) => k.key === 1);
        expect(note?.action).toBe("note_new");
        expect(faceTexts(note!.faces.default)[0]).toBe("🌙");
        await c.ctrl.stop();
    });

    it("an album key goes with the tag that starts it, none for an album the library does not hold", async () => {
        const albums = [album(1)];
        const c = make({ boot: [NEO], albums, player: snap({ playing: true }) });
        const empty = (n: number) => new Array<null>(n).fill(null);
        c.layouts.stored.neo = valid({
            v: 1, model: "neo", pages: [{ keys: [
                { action: "media_album", album: { rootId: ROOT, relPath: "Musique/A1", name: "A1" } },
                { action: "media_album", album: { rootId: ROOT, relPath: "Musique/Ghost", name: "Ghost" } },
                ...empty(6),
            ] }],
        });
        c.sleepMode("media");
        await c.ctrl.start();
        await settle();
        const keys = new Map(mockPlugin.setNativeMediaKeys.mock.lastCall![0].pages[0].keys.map((k) => [k.key, k]));
        expect(keys.get(0)?.tag).toContain('"p":"Musique/A1"');
        expect(keys.get(1)?.action).toBe("media_album");
        expect(keys.get(1)?.tag).toBeUndefined();
        await c.ctrl.stop();
    });

    it("while the plugin runs the keys the page writes none, and at the wake it adopts the plugin's page", async () => {
        mockPlugin.screenState.mockResolvedValue({ on: true, locked: false });
        const c = make({ boot: [NEO], player: snap({ playing: true }) });
        neoPages(c);
        c.sleepMode("media");
        await c.ctrl.start();
        await settle();
        expect(mockPlugin.setNativeMediaKeys).toHaveBeenCalledTimes(1);
        mockPlugin.setKeyImage.mockClear();
        mockPlugin.setNativePage.mockClear();
        // The plugin says it runs the keys before it tells the screen off.
        listeners["nativeKeys"]({ active: true, pages: { NE01: 0 } });
        listeners["screenChanged"]({ on: false, locked: true });
        await settle();
        c.media.publish(snap({ playing: false }));
        await settle();
        expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
        // A page turned by the plugin is adopted, not painted here.
        listeners["nativeKeys"]({ active: true, pages: { NE01: 1 } });
        await settle();
        expect(c.ctrl.currentPage("NE01")).toBe(1);
        expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
        // The wake: the page takes the deck back on the plugin's page.
        mockPlugin.nativeKeysState.mockResolvedValue({ active: false, pages: { NE01: 1 } });
        listeners["nativeKeys"]({ active: false, pages: { NE01: 1 } });
        listeners["screenChanged"]({ on: true, locked: true });
        listeners["lockChanged"]({ locked: false });
        await settle();
        expect(c.ctrl.currentPage("NE01")).toBe(1);
        expect(keysWritten("NE01")).toEqual(expect.arrayContaining(range(8)));
        const shuffle = writes("NE01").filter((w) => w.key === 1).at(-1);
        expect(shuffle?.texts).toContain("🔀");
        expect(mockPlugin.setNativePage).not.toHaveBeenCalledWith({ deckId: "NE01", page: 0 });
        await c.ctrl.stop();
    });

    it("the screen on and unlocked takes the deck back, the plugin's word late or lost", async () => {
        mockPlugin.screenState.mockResolvedValue({ on: true, locked: false });
        const c = make({ boot: [NEO], player: snap({ playing: true }) });
        neoPages(c);
        c.sleepMode("lit");
        await c.ctrl.start();
        await settle();
        listeners["nativeKeys"]({ active: true, pages: { NE01: 0 } });
        listeners["screenChanged"]({ on: false, locked: true });
        await settle();
        mockPlugin.setKeyImage.mockClear();
        mockPlugin.nativeKeysState.mockResolvedValue({ active: true, pages: { NE01: 1 } });
        listeners["screenChanged"]({ on: true, locked: false });
        await settle();
        expect(c.ctrl.currentPage("NE01")).toBe(1);
        expect(keysWritten("NE01")).toEqual(expect.arrayContaining(range(8)));
        await c.ctrl.stop();
    });

    it("the gallery shown stays a remote in « lit », the music page goes to the plugin in « media »", async () => {
        const c = make({ boot: [MK2], player: snap({ playing: true }) });
        storeMusic(c, "mk2", []);
        c.sleepMode("lit");
        await c.ctrl.start();
        await settle();
        await c.ctrl.setGalleryActive(true, [{ url: "u", index: 0 }]);
        await settle();
        expect(mockPlugin.setNativeMediaKeys).toHaveBeenLastCalledWith({ deckId: "MK01", pages: [], page: 0, strings: { trackOf: expect.any(String) } });
        c.sleepMode("media");
        await settle();
        expect(mockPlugin.setNativeMediaKeys.mock.lastCall?.[0].pages[0].keys.length).toBeGreaterThan(0);
        await c.ctrl.stop();
    });

    it("the plugin owns the Neo strip while the page cannot run and the deck kept lit only", async () => {
        mockPlugin.screenState.mockResolvedValue({ on: true, locked: false });
        const c = make({ boot: [MK2] });
        await c.ctrl.start();
        await settle();
        listeners["screenChanged"]({ on: false, locked: true });
        expect(c.ctrl.nativeOwnsStrip()).toBe(false);
        c.sleepMode("media");
        expect(c.ctrl.nativeOwnsStrip()).toBe(true);
        c.sleepMode("lit");
        expect(c.ctrl.nativeOwnsStrip()).toBe(true);
        // The keyguard keeps the page hidden with the screen on too.
        listeners["screenChanged"]({ on: true, locked: true });
        expect(c.ctrl.nativeOwnsStrip()).toBe(true);
        listeners["lockChanged"]({ locked: false });
        expect(c.ctrl.nativeOwnsStrip()).toBe(false);
        await c.ctrl.stop();
    });

    it("a press the plugin ran itself is not run again by the page", async () => {
        const c = make({ boot: [MK2], player: snap({ playing: true }) });
        storeMusic(c, "mk2", []);
        c.sleepMode("media");
        await c.ctrl.start();
        await settle();
        clock += 1000;
        vi.setSystemTime(clock);
        listeners["keyChanged"]({ deckId: "MK01", key: 1, pressed: true, atMs: clock - 30_000, handledNatively: true });
        expect(c.media.player.toggle).not.toHaveBeenCalled();
        expect(c.log).not.toHaveBeenCalledWith(expect.stringContaining("stale"));
        await c.ctrl.stop();
    });

    it("a player change repaints only the keys whose face changed", async () => {
        const c = make({ boot: [MK2], player: snap({ playing: false }) });
        storeMusic(c, "mk2", []);
        await c.ctrl.start();
        await settle();
        mockPlugin.setKeyImage.mockClear();
        c.media.publish(snap({ playing: true }));
        await settle();
        expect(keysWritten()).toEqual([1]);
        expect(writes()[0].texts).toContain("⏸️");
        mockPlugin.setKeyImage.mockClear();
        c.media.publish(snap({ playing: true, shuffle: true, repeat: "one" }));
        await settle();
        expect(keysWritten()).toEqual([5, 6]);
    });

    it("a player state storm writes nothing when no face changes", async () => {
        const c = make({ boot: [MK2], player: snap({ playing: true }) });
        storeMusic(c, "mk2", []);
        await c.ctrl.start();
        await settle();
        mockPlugin.setKeyImage.mockClear();
        for (let i = 1; i <= 10; i++) c.media.publish(snap({ playing: true, positionMs: i * 500, at: 1000 + i * 500 }));
        await settle();
        expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
    });

    it("a library change refreshes album faces", async () => {
        const albums = [album(1), album(2)];
        const c = make({ boot: [MK2], albums });
        storeMusic(c, "mk2", albums);
        await c.ctrl.start();
        await settle();
        const before = new Map(writes().map((w) => [w.key, w]));
        expect(before.get(8)?.texts).toEqual(["💿", "A1"]);
        expect(before.get(9)?.texts).toEqual(["💿", "A2"]);
        mockPlugin.setKeyImage.mockClear();
        c.media.lib.albums = [album(1)];
        c.ctrl.libraryChanged();
        await settle();
        expect(keysWritten()).toEqual([9]);
        expect(writes()[0]).toMatchObject({ bg: "#374151", texts: ["❓", "A2"] });
        expect(c.media.library.listAlbums).toHaveBeenCalledTimes(2);
        // The key of a missing album plays nothing.
        c.press("MK01", 9);
        expect(c.media.player.tagAction).not.toHaveBeenCalled();
        c.press("MK01", 8);
        expect(c.media.player.tagAction).toHaveBeenCalledTimes(1);
    });

    it("the album playing is framed and a refresh follows it", async () => {
        const albums = [album(1), album(2)];
        const c = make({ boot: [MK2], albums, player: snap({ playing: true, album: null }) });
        storeMusic(c, "mk2", albums);
        await c.ctrl.start();
        await settle();
        mockPlugin.setKeyImage.mockClear();
        const ref = { albumId: "alb2", albumName: "A2", rootId: ROOT, rootKind: "saf" as const, rootUri: ROOTS[0].uri, relPath: "Musique/A2" };
        c.media.publish(snap({ playing: true, album: ref }));
        await settle();
        expect(keysWritten()).toEqual([9]);
    });

    it("with keep-awake, a player change refreshes faces while hidden", async () => {
        const lit = make({ boot: [MK2], player: snap({ playing: false }) });
        storeMusic(lit, "mk2", []);
        lit.keepAwake(true);
        await lit.ctrl.start();
        await settle();
        await lit.setVisibility("hidden");
        mockPlugin.setKeyImage.mockClear();
        lit.media.publish(snap({ playing: true }));
        await settle();
        expect(keysWritten()).toEqual([1]);
        await lit.ctrl.stop();

        await lit.setVisibility("visible");
        mockPlugin.setKeyImage.mockClear();
        const dim = make({ boot: [MK2], player: snap({ playing: false }) });
        storeMusic(dim, "mk2", []);
        dim.keepAwake(false);
        await dim.ctrl.start();
        await settle();
        await dim.setVisibility("hidden");
        mockPlugin.setKeyImage.mockClear();
        dim.media.publish(snap({ playing: true }));
        await settle();
        expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
        await dim.setVisibility("visible");
        expect(keysWritten()).toEqual([1]);
    });

    it("a player change during a full paint is on the deck when the paint ends", async () => {
        const c = make({ boot: [MINI], player: snap({ playing: false }) });
        // Mixed on the mini: page 2 is the media page, key 1 its toggle.
        c.layouts.stored.mini = valid(buildProfile("mixed", "mini", []));
        await c.ctrl.start();
        await settle();
        const pending: (() => void)[] = [];
        mockPlugin.setKeyImage.mockImplementation(() => new Promise((resolve) => {
            pending.push(() => resolve(undefined));
        }));
        mockPlugin.setKeyImage.mockClear();
        c.press("MI01", 5);
        await settle();
        // Key 0's write, then key 1's.
        pending.shift()?.();
        await settle();
        expect(writes().map((w) => w.key)).toEqual([0, 1]);
        pending.shift()?.();
        await settle();
        c.media.publish(snap({ playing: true }));
        await settle();
        while (pending.length > 0) {
            for (const release of pending.splice(0)) release();
            await settle();
        }
        const last = new Map<number, Written>();
        for (const w of writes()) last.set(w.key, w);
        expect(last.get(1)?.texts).toContain("⏸️");
        expect(writes().filter((w) => w.key === 1)).toHaveLength(2);
    });

    it("album keys are painted with their name first, then their cover", async () => {
        images.hold = true;
        const albums = [album(1, "/covers/alb1.jpg"), album(2)];
        const c = make({ boot: [MK2], albums });
        storeMusic(c, "mk2", albums);
        await c.ctrl.start();
        await settle();
        // The full paint ran to its end while the cover is still loading.
        expect(new Set(keysWritten())).toEqual(new Set(range(15)));
        const first = writes().find((w) => w.key === 8);
        expect(first).toMatchObject({ cover: null, texts: ["💿", "A1"] });
        expect(images.loads).toEqual(["/covers/alb1.jpg"]);
        mockPlugin.setKeyImage.mockClear();
        for (const release of images.pending.splice(0)) release();
        await settle();
        expect(keysWritten()).toEqual([8]);
        expect(writes()[0]).toMatchObject({ cover: "/covers/alb1.jpg", texts: ["A1"] });
    });

    it("covers load once per source", async () => {
        const albums = [album(1, "/covers/alb1.jpg"), album(2, "/covers/alb2.jpg")];
        const c = make({ boot: [MK2, deckInfo("mk2", "MK02")], albums });
        storeMusic(c, "mk2", albums);
        await c.ctrl.start();
        await settle();
        await c.setVisibility("hidden");
        await c.setVisibility("visible");
        await c.ctrl.repaintAll();
        await settle();
        expect([...images.loads].sort()).toEqual(["/covers/alb1.jpg", "/covers/alb2.jpg"]);
        for (const id of ["MK01", "MK02"]) {
            const last = new Map(writes(id).map((w) => [w.key, w]));
            expect(last.get(8)?.cover).toBe("/covers/alb1.jpg");
            expect(last.get(9)?.cover).toBe("/covers/alb2.jpg");
        }
        // A library change that leaves the covers as they were loads
        // nothing and writes no key.
        mockPlugin.setKeyImage.mockClear();
        c.ctrl.libraryChanged();
        await settle();
        expect(c.media.library.listAlbums).toHaveBeenCalledTimes(2);
        expect(images.loads).toHaveLength(2);
        expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
    });

    it("a changed cover loads under a new URL and only its key is written", async () => {
        const c = make({ boot: [MK2], albums: [album(1, "/covers/alb1.jpg", "s1"), album(2, "/covers/alb2.jpg", "s1")] });
        storeMusic(c, "mk2", c.media.lib.albums);
        await c.ctrl.start();
        await settle();
        expect([...images.loads].sort()).toEqual(["/covers/alb1.jpg?v=s1", "/covers/alb2.jpg?v=s1"]);
        mockPlugin.setKeyImage.mockClear();
        // The cover file is rewritten in place: same URI, new signature.
        c.media.lib.albums = [album(1, "/covers/alb1.jpg", "s2"), album(2, "/covers/alb2.jpg", "s1")];
        c.ctrl.libraryChanged();
        await settle();
        expect(images.loads.slice(2)).toEqual(["/covers/alb1.jpg?v=s2"]);
        expect(keysWritten()).toEqual([8, 8]);
        expect(writes().map((w) => w.cover)).toEqual([null, "/covers/alb1.jpg?v=s2"]);
    });

    it("the covers of albums no longer in the library are dropped", async () => {
        const albums = [album(1, "/covers/alb1.jpg")];
        const c = make({ boot: [MK2], albums });
        storeMusic(c, "mk2", albums);
        await c.ctrl.start();
        await settle();
        expect(images.loads).toEqual(["/covers/alb1.jpg"]);
        c.media.lib.albums = [];
        c.ctrl.libraryChanged();
        await settle();
        expect(writes().at(-1)).toMatchObject({ key: 8, texts: ["❓", "A1"] });
        // Back in the library, its cover loads again: the former image was not kept.
        c.media.lib.albums = albums;
        c.ctrl.libraryChanged();
        await settle();
        expect(images.loads).toEqual(["/covers/alb1.jpg", "/covers/alb1.jpg"]);
        expect(writes().at(-1)).toMatchObject({ key: 8, cover: "/covers/alb1.jpg" });
    });

    it("a cover that fails to load gives the album icon", async () => {
        images.failing.add("/covers/alb1.jpg");
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const albums = [album(1, "/covers/alb1.jpg")];
        const c = make({ boot: [MK2], albums });
        storeMusic(c, "mk2", albums);
        await c.ctrl.start();
        await settle();
        const last = new Map(writes().map((w) => [w.key, w]));
        expect(last.get(8)).toMatchObject({ cover: null, texts: ["💿", "A1"] });
        await c.ctrl.setNoteActive(true);
        await c.ctrl.repaintAll();
        await settle();
        // Not retried before a library change, then tried once more.
        expect(images.loads).toEqual(["/covers/alb1.jpg"]);
        expect(writes().every((w) => w.cover === null)).toBe(true);
        c.ctrl.libraryChanged();
        await settle();
        expect(images.loads).toEqual(["/covers/alb1.jpg", "/covers/alb1.jpg"]);
        warn.mockRestore();
    });

    it("a library read that fails leaves albums unknown and logs", async () => {
        const albums = [album(1)];
        const c = make({ boot: [MK2], albums });
        storeMusic(c, "mk2", albums);
        c.media.library.listAlbums.mockRejectedValueOnce(new Error("db closed"));
        await c.ctrl.start();
        await settle();
        expect(writes().find((w) => w.key === 8)?.texts).toEqual(["💿", "A1"]);
        expect(c.log.mock.calls.map(([s]) => s).filter((s) => s.includes("library"))).toHaveLength(1);
        // Read again only after a library change.
        await c.ctrl.repaintAll();
        await settle();
        expect(c.media.library.listAlbums).toHaveBeenCalledTimes(1);
        c.ctrl.libraryChanged();
        await settle();
        expect(c.media.library.listAlbums).toHaveBeenCalledTimes(2);
    });

    it("paints, page switches and library changes call no player command", async () => {
        const albums = [album(1, "/covers/alb1.jpg"), album(2)];
        const c = make({ boot: [MINI], albums, player: snap({ playing: true }) });
        storeMusic(c, "mini", albums);
        c.keepAwake(true);
        await c.ctrl.start();
        await settle();
        await c.connect(deckInfo("mini", "MI02"));
        await c.setVisibility("hidden");
        await c.setVisibility("visible");
        for (let i = 0; i < 3; i++) {
            c.press("MI01", 5);
            await settle();
        }
        c.ctrl.showPage("mini", 1);
        c.media.publish(snap({ playing: false, shuffle: true }));
        c.ctrl.libraryChanged();
        await settle();
        c.layouts.save(valid(buildProfile("mixed", "mini", albums)));
        await settle();
        for (const command of COMMANDS) expect(c.media.player[command]).not.toHaveBeenCalled();
        expect(mockPlugin.setKeyImage).toHaveBeenCalled();
    });

    it("the library is read only when a page shows album keys", async () => {
        const albums = [album(1), album(2)];
        const c = make({ boot: [MINI], albums });
        // The mini's music page 1 holds no album, page 2 holds A1 and A2.
        storeMusic(c, "mini", albums);
        await c.ctrl.start();
        await settle();
        c.ctrl.libraryChanged();
        c.media.publish(snap({ playing: true }));
        await settle();
        expect(c.media.library.listRoots).not.toHaveBeenCalled();
        expect(c.media.library.listAlbums).not.toHaveBeenCalled();
        c.press("MI01", 5);
        await settle();
        expect(c.media.library.listAlbums).toHaveBeenCalledTimes(1);
        const last = new Map(writes().map((w) => [w.key, w]));
        expect(last.get(0)?.texts).toEqual(["💿", "A1"]);
        c.press("MI01", 5);
        await settle();
        c.press("MI01", 5);
        await settle();
        expect(c.media.library.listAlbums).toHaveBeenCalledTimes(1);
    });
});

describe("StreamDeckController Neo touch points", () => {
    beforeEach(() => {
        for (const m of Object.values(mockPlugin)) m.mockReset();
        mockPlugin.setBrightness.mockResolvedValue(undefined);
        mockPlugin.setKeyImage.mockResolvedValue(undefined);
        mockPlugin.restartSessions.mockResolvedValue(undefined);
        mockPlugin.getSessionHealth.mockResolvedValue({ decks: [] });
        mockPlugin.keyListenerReady.mockResolvedValue({ delivered: 0, dropped: 0 });
        mockPlugin.screenState.mockResolvedValue({ on: true, locked: false });
        mockPlugin.watchLock.mockResolvedValue(undefined);
        mockPlugin.setNativeMediaKeys.mockResolvedValue({ keys: 0, pages: 0, page: 0 });
        mockPlugin.setNativePage.mockImplementation(async (o) => ({ page: o.page }));
        mockPlugin.nativeKeysState.mockResolvedValue({ active: false, pages: {} });
        mockPlugin.setNeoLeds.mockResolvedValue(undefined);
        mockPlugin.flashNeoLed.mockResolvedValue(undefined);
        mockPlugin.addListener.mockImplementation(async (name, fn) => {
            listeners[name] = fn;
            return { remove: async () => {} };
        });
        for (const k of Object.keys(listeners)) delete listeners[k];
        visibility = "visible";
        visibilityCb = undefined;
        images.loads = [];
        images.failing.clear();
        images.hold = false;
        images.pending = [];
        vi.useFakeTimers({ toFake: ["Date"] });
        clock = 100_000;
        vi.setSystemTime(clock);
        stubDocument();
        vi.stubGlobal("Image", FakeImage);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("the left touch point plays the previous track, the right one the next", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        c.touch("NE01", 0);
        expect(c.media.player.previous).toHaveBeenCalledTimes(1);
        expect(c.media.player.next).not.toHaveBeenCalled();
        c.touch("NE01", 1);
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        await c.ctrl.stop();
    });

    it("a release, an unknown touch point and a second tap within the debounce run nothing", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        c.touch("NE01", 1, false);
        c.touch("NE01", 2);
        expect(c.media.player.next).not.toHaveBeenCalled();
        c.touch("NE01", 1);
        listeners["neoTouched"]({ deckId: "NE01", index: 1, pressed: true });
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        await c.ctrl.stop();
    });

    it("nothing playing, a touch point calls no player command", async () => {
        const c = make({ boot: [NEO], player: snap({ phase: "empty", count: 0 }) });
        await c.ctrl.start();
        await settle();
        c.touch("NE01", 0);
        c.touch("NE01", 1);
        for (const name of COMMANDS) expect(c.media.player[name]).not.toHaveBeenCalled();
        await c.ctrl.stop();
    });

    it("the touch points work on every page, and change neither page nor faces", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        mockPlugin.setKeyImage.mockClear();
        c.touch("NE01", 1);
        await settle();
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        expect(c.ctrl.currentPage("NE01")).toBe(0);
        expect(mockPlugin.setKeyImage).not.toHaveBeenCalled();
        await c.ctrl.stop();
    });

    it("on the second page, the touch points still change the track and leave the page", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        neoPages(c);
        await c.ctrl.start();
        await settle();
        c.press("NE01", 2);
        await settle();
        expect(c.ctrl.currentPage("NE01")).toBe(1);
        c.touch("NE01", 0);
        c.touch("NE01", 1);
        await settle();
        expect(c.media.player.previous).toHaveBeenCalledTimes(1);
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        expect(c.ctrl.currentPage("NE01")).toBe(1);
        await c.ctrl.stop();
    });

    it("kept lit, a page turned by the page or the plugin leaves the touch points handed", async () => {
        mockPlugin.screenState.mockResolvedValue({ on: true, locked: false });
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        neoPages(c);
        c.sleepMode("media");
        await c.ctrl.start();
        await settle();
        expect(mockPlugin.setNativeMediaKeys).toHaveBeenCalledTimes(1);
        expect(mockPlugin.setNativeMediaKeys.mock.lastCall?.[0].touch).toBe(true);
        // Turned here: the page goes alone, the touch points stay handed.
        c.press("NE01", 2);
        await settle();
        expect(mockPlugin.setNativePage).toHaveBeenLastCalledWith({ deckId: "NE01", page: 1 });
        expect(mockPlugin.setNativeMediaKeys).toHaveBeenCalledTimes(1);
        // Turned by the plugin while it runs the keys: adopted, nothing pushed.
        listeners["nativeKeys"]({ active: true, pages: { NE01: 0 } });
        listeners["screenChanged"]({ on: false, locked: true });
        await settle();
        listeners["nativeKeys"]({ active: true, pages: { NE01: 1 } });
        await settle();
        expect(mockPlugin.setNativeMediaKeys).toHaveBeenCalledTimes(1);
        // A tap the plugin ran on that page is not run again here.
        clock += 1000;
        vi.setSystemTime(clock);
        listeners["neoTouched"]({ deckId: "NE01", index: 1, pressed: true, atMs: clock, handledNatively: true });
        expect(c.media.player.next).not.toHaveBeenCalled();
        await c.ctrl.stop();
    });

    it("while the gallery remote owns the deck, or the camera streams, a touch point runs nothing", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        await c.ctrl.setGalleryActive(true, [{ url: "https://invented.example/a.jpg", index: 0 }]);
        c.touch("NE01", 1);
        expect(c.media.player.next).not.toHaveBeenCalled();
        await c.ctrl.setGalleryActive(false);
        c.ctrl.setCameraStreaming(true);
        c.touch("NE01", 1);
        expect(c.media.player.next).not.toHaveBeenCalled();
        c.ctrl.setCameraStreaming(false);
        c.touch("NE01", 1);
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        await c.ctrl.stop();
    });

    it("a touch point on a dimmed deck lights it and runs nothing", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        listeners["screenChanged"]({ on: false, locked: true });
        await settle();
        expect(c.ctrl.isLit()).toBe(false);
        c.touch("NE01", 1);
        expect(c.media.player.next).not.toHaveBeenCalled();
        expect(c.ctrl.isLit()).toBe(true);
        c.touch("NE01", 1);
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        await c.ctrl.stop();
    });

    it("lit for the music only, screen off, the touch points still play", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        c.sleepMode("media");
        await c.ctrl.start();
        await settle();
        await c.setVisibility("hidden");
        listeners["screenChanged"]({ on: false, locked: true });
        await settle();
        c.touch("NE01", 0);
        c.touch("NE01", 1);
        expect(c.media.player.previous).toHaveBeenCalledTimes(1);
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        await c.ctrl.stop();
    });

    it("kept lit, a Neo hands its touch points to the plugin, not while the camera streams", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        expect(mockPlugin.setNativeMediaKeys).not.toHaveBeenCalled();
        c.sleepMode("media");
        await settle();
        expect(mockPlugin.setNativeMediaKeys.mock.lastCall?.[0].touch).toBe(true);
        c.ctrl.setCameraStreaming(true);
        await settle();
        expect(mockPlugin.setNativeMediaKeys.mock.lastCall?.[0].touch).toBe(false);
        c.ctrl.setCameraStreaming(false);
        await settle();
        expect(mockPlugin.setNativeMediaKeys.mock.lastCall?.[0].touch).toBe(true);
        c.sleepMode("off");
        await settle();
        expect(mockPlugin.setNativeMediaKeys.mock.lastCall?.[0]).toMatchObject({ pages: [], touch: false });
        await c.ctrl.stop();
    });

    it("the gallery shown, « neo » hands the music keys and touch points as « media » does, « lit » none", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        storeMusic(c, "neo", []);
        c.sleepMode("neo");
        await c.ctrl.start();
        await settle();
        await c.ctrl.setGalleryActive(true, [{ url: "https://invented.example/a.jpg", index: 0 }]);
        await settle();
        const neo = mockPlugin.setNativeMediaKeys.mock.lastCall?.[0];
        expect(neo?.touch).toBe(true);
        expect(neo?.pages[neo.page].keys.map((k) => k.action)).toEqual(expect.arrayContaining(["media_toggle", "media_next", "media_previous"]));
        c.sleepMode("lit");
        await settle();
        expect(mockPlugin.setNativeMediaKeys.mock.lastCall?.[0]).toMatchObject({ pages: [], touch: false });
        await c.ctrl.stop();
    });

    it("a tap the plugin ran itself is not run again, one delivered late is dropped, logged", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        c.sleepMode("media");
        await c.ctrl.start();
        await settle();
        clock += 1000;
        vi.setSystemTime(clock);
        listeners["neoTouched"]({ deckId: "NE01", index: 1, pressed: true, atMs: clock - 30_000, handledNatively: true });
        expect(c.media.player.next).not.toHaveBeenCalled();
        expect(c.log).not.toHaveBeenCalledWith(expect.stringContaining("stale"));
        clock += 1000;
        vi.setSystemTime(clock);
        listeners["neoTouched"]({ deckId: "NE01", index: 0, pressed: true, atMs: clock - 2_500 });
        expect(c.media.player.previous).not.toHaveBeenCalled();
        expect(c.log).toHaveBeenCalledWith("streamdeck touch 0: stale touch dropped, 2.5 s late");
        clock += 1000;
        vi.setSystemTime(clock);
        listeners["neoTouched"]({ deckId: "NE01", index: 0, pressed: true, atMs: clock - 100 });
        expect(c.media.player.previous).toHaveBeenCalledTimes(1);
        await c.ctrl.stop();
    });

    it("a failed command is logged under the touch point's index after the keys", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        c.media.player.next.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "not_ready" }));
        await c.ctrl.start();
        await settle();
        c.touch("NE01", 1);
        await settle();
        expect(c.log).toHaveBeenCalledWith(expect.stringMatching(/^streamdeck key 9 media_next: /));
        await c.ctrl.stop();
    });

    /** The last config sent to the Neo LEDs. */
    const lastLeds = (): NeoLedsConfig | undefined => mockPlugin.setNeoLeds.mock.calls.at(-1)?.[0];

    /** The index of the first key of the Neo's page 0 whose action is action. */
    function keyOf(c: ReturnType<typeof make>, action: string): number {
        const keys = c.layouts.src.layoutFor("neo").pages[0].keys;
        const k = keys.findIndex((key) => key?.action === action);
        if (k < 0) throw new Error(`no ${action} key on the Neo's first page`);
        return k;
    }

    it("a Neo gets the LED config: the usable sides glow", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 0 }) });
        await c.ctrl.start();
        await settle();
        expect(lastLeds()).toEqual(neoLedsConfig(NEO_LED_DEFAULTS, [false, true], true));
        await c.ctrl.stop();
    });

    it("no Neo connected, the LEDs are never sent", async () => {
        const c = make({ boot: [MK2], player: snap({ playing: true }) });
        await c.ctrl.start();
        await settle();
        c.media.publish(snap({ playing: true, index: 2 }));
        expect(mockPlugin.setNeoLeds).not.toHaveBeenCalled();
        await c.ctrl.stop();
    });

    it("a player change sends the LEDs only when their config changes", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        const sent = mockPlugin.setNeoLeds.mock.calls.length;
        c.media.publish(snap({ playing: true, index: 1, positionMs: 5000 }));
        c.media.publish(snap({ playing: false, index: 1 }));
        expect(mockPlugin.setNeoLeds.mock.calls.length).toBe(sent);
        c.media.publish(snap({ playing: true, index: 2 }));
        expect(lastLeds()).toEqual(neoLedsConfig(NEO_LED_DEFAULTS, [true, false], true));
        await c.ctrl.stop();
    });

    it("a tap on a touch point flashes its LED, as a press of « Préc. » or « Suiv. » does", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        storeMusic(c, "neo", []);
        await c.ctrl.start();
        await settle();
        c.touch("NE01", 0);
        expect(mockPlugin.flashNeoLed).toHaveBeenLastCalledWith({ index: 0 });
        c.press("NE01", keyOf(c, "media_next"));
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        expect(mockPlugin.flashNeoLed).toHaveBeenLastCalledWith({ index: 1 });
        c.press("NE01", keyOf(c, "media_previous"));
        expect(mockPlugin.flashNeoLed).toHaveBeenLastCalledWith({ index: 0 });
        expect(mockPlugin.flashNeoLed).toHaveBeenCalledTimes(3);
        await c.ctrl.stop();
    });

    it("the LEDs read no page: a page turn sends no config, a « Suiv. » key of another page flashes", async () => {
        mockPlugin.screenState.mockResolvedValue({ on: true, locked: false });
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        const empty = (n: number) => new Array<null>(n).fill(null);
        c.layouts.stored.neo = valid({
            v: 1, model: "neo", pages: [
                { keys: [{ action: "page_next" }, ...empty(7)] },
                { keys: [{ action: "media_next" }, { action: "page_previous" }, ...empty(6)] },
            ],
        });
        c.sleepMode("lit");
        await c.ctrl.start();
        await settle();
        const sent = mockPlugin.setNeoLeds.mock.calls.length;
        const config = lastLeds();
        c.press("NE01", 0);
        await settle();
        expect(c.ctrl.currentPage("NE01")).toBe(1);
        expect(mockPlugin.setNeoLeds.mock.calls.length).toBe(sent);
        // Turned by the plugin while it runs the keys, then back.
        listeners["nativeKeys"]({ active: true, pages: { NE01: 1 } });
        listeners["screenChanged"]({ on: false, locked: true });
        await settle();
        const asleep = mockPlugin.setNeoLeds.mock.calls.length;
        listeners["nativeKeys"]({ active: true, pages: { NE01: 0 } });
        listeners["nativeKeys"]({ active: true, pages: { NE01: 1 } });
        await settle();
        expect(mockPlugin.setNeoLeds.mock.calls.length).toBe(asleep);
        listeners["nativeKeys"]({ active: false, pages: { NE01: 1 } });
        listeners["screenChanged"]({ on: true, locked: false });
        await settle();
        expect(lastLeds()).toEqual(config);
        c.press("NE01", 0);
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        expect(mockPlugin.flashNeoLed).toHaveBeenLastCalledWith({ index: 1 });
        await c.ctrl.stop();
    });

    it("each music choice of the settings page reaches the plugin, a change at a time", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        const bus = { trigger: (name: string, detail: Record<string, unknown>) => c.emit(name, detail) };
        for (const music of NEO_LED_MUSICS) {
            const sent = mockPlugin.setNeoLeds.mock.calls.length;
            storeNeoLedSettings({ ...NEO_LED_DEFAULTS, music }, bus);
            expect(lastLeds()?.music).toBe(music);
            expect(mockPlugin.setNeoLeds.mock.calls.length).toBe(sent + 1);
        }
        await c.ctrl.stop();
    });

    it("a press that runs nothing, or the flash turned off, flashes nothing", async () => {
        const c = make({ boot: [NEO], player: snap({ phase: "empty", count: 0 }) });
        await c.ctrl.start();
        await settle();
        c.touch("NE01", 1);
        expect(mockPlugin.flashNeoLed).not.toHaveBeenCalled();
        c.media.publish(snap({ playing: true, index: 1 }));
        c.emit(Events.STREAMDECK_NEO_LEDS, { settings: { ...NEO_LED_DEFAULTS, flash: false } });
        c.touch("NE01", 1);
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        expect(mockPlugin.flashNeoLed).not.toHaveBeenCalled();
        await c.ctrl.stop();
    });

    it("new settings are sent at once; turned off, the LEDs show nothing and never flash", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        const off = { ...NEO_LED_DEFAULTS, enabled: false };
        c.emit(Events.STREAMDECK_NEO_LEDS, { settings: off });
        expect(lastLeds()!.shown).toBe(false);
        c.touch("NE01", 1);
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        expect(mockPlugin.flashNeoLed).not.toHaveBeenCalled();
        await c.ctrl.stop();
    });

    it("the LEDs go dark with the deck, and come back with it", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        listeners["screenChanged"]({ on: false, locked: true });
        await settle();
        expect(lastLeds()!.shown).toBe(false);
        listeners["screenChanged"]({ on: true, locked: true });
        await settle();
        expect(lastLeds()!.shown).toBe(true);
        await c.ctrl.stop();
    });

    it("kept lit with every key, the LEDs stay lit screen off; lit for the music, they go dark", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        c.sleepMode("lit");
        await c.ctrl.start();
        await settle();
        listeners["screenChanged"]({ on: false, locked: true });
        await settle();
        expect(lastLeds()!.shown).toBe(true);
        c.sleepMode("media");
        await settle();
        expect(lastLeds()!.shown).toBe(false);
        await c.ctrl.stop();
    });

    it("lit for the music with the Neo's lights, screen off, the LEDs stay shown and the touch points play", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        c.sleepMode("neo");
        await c.ctrl.start();
        await settle();
        await c.setVisibility("hidden");
        listeners["screenChanged"]({ on: false, locked: true });
        await settle();
        expect(c.ctrl.isLit()).toBe(true);
        expect(lastLeds()!.shown).toBe(true);
        c.touch("NE01", 1);
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        expect(mockPlugin.flashNeoLed).toHaveBeenLastCalledWith({ index: 1 });
        c.sleepMode("media");
        await settle();
        expect(lastLeds()!.shown).toBe(false);
        c.sleepMode("neo");
        await settle();
        expect(lastLeds()!.shown).toBe(true);
        await c.ctrl.stop();
    });

    it("while the gallery remote owns the deck, neither side is usable", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        await c.ctrl.setGalleryActive(true, [{ url: "https://invented.example/a.jpg", index: 0 }]);
        expect(lastLeds()).toEqual(neoLedsConfig(NEO_LED_DEFAULTS, [false, false], true));
        await c.ctrl.setGalleryActive(false);
        expect(lastLeds()).toEqual(neoLedsConfig(NEO_LED_DEFAULTS, [true, true], true));
        await c.ctrl.stop();
    });

    it("a Neo connected later gets the config again", async () => {
        const c = make({ boot: [], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        expect(mockPlugin.setNeoLeds).not.toHaveBeenCalled();
        await c.connect(NEO);
        expect(mockPlugin.setNeoLeds).toHaveBeenCalledTimes(1);
        await c.connect({ ...NEO, deckId: "NE02" });
        expect(mockPlugin.setNeoLeds).toHaveBeenCalledTimes(2);
        await c.ctrl.stop();
    });
});

describe("StreamDeckController presses from the key editor's live view", () => {
    beforeEach(() => {
        for (const m of Object.values(mockPlugin)) m.mockReset();
        mockPlugin.setBrightness.mockResolvedValue(undefined);
        mockPlugin.setKeyImage.mockResolvedValue(undefined);
        mockPlugin.restartSessions.mockResolvedValue(undefined);
        mockPlugin.getSessionHealth.mockResolvedValue({ decks: [] });
        mockPlugin.keyListenerReady.mockResolvedValue({ delivered: 0, dropped: 0 });
        mockPlugin.screenState.mockResolvedValue({ on: true, locked: false });
        mockPlugin.watchLock.mockResolvedValue(undefined);
        mockPlugin.setNativeMediaKeys.mockResolvedValue({ keys: 0, pages: 0, page: 0 });
        mockPlugin.setNativePage.mockImplementation(async (o) => ({ page: o.page }));
        mockPlugin.nativeKeysState.mockResolvedValue({ active: false, pages: {} });
        mockPlugin.setNeoLeds.mockResolvedValue(undefined);
        mockPlugin.flashNeoLed.mockResolvedValue(undefined);
        mockPlugin.addListener.mockImplementation(async (name, fn) => {
            listeners[name] = fn;
            return { remove: async () => {} };
        });
        for (const k of Object.keys(listeners)) delete listeners[k];
        visibility = "visible";
        visibilityCb = undefined;
        images.loads = [];
        images.failing.clear();
        images.hold = false;
        images.pending = [];
        vi.useFakeTimers({ toFake: ["Date"] });
        clock = 100_000;
        vi.setSystemTime(clock);
        stubDocument();
        vi.stubGlobal("Image", FakeImage);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("the screen's keyChanged and neoTouched reach the very handlers the plugin calls", async () => {
        const c = make({ boot: [NEO] });
        const add = vi.spyOn(c.screen, "addListener");
        await c.ctrl.start();
        await settle();
        const byName = new Map(add.mock.calls.map(([name, fn]) => [name, fn]));
        expect(byName.get("keyChanged")).toBe(listeners["keyChanged"]);
        expect(byName.get("neoTouched")).toBe(listeners["neoTouched"]);
        await c.ctrl.stop();
    });

    it("a key pressed on screen runs the key of the deck's current page, as a press on the deck", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true }) });
        neoPages(c);
        await c.ctrl.start();
        await settle();
        c.screenPress("NE01", 0);
        expect(c.media.player.toggle).toHaveBeenCalledTimes(1);
        c.press("NE01", 0);
        expect(c.media.player.toggle).toHaveBeenCalledTimes(2);
        // Only the press runs: the release that follows it runs nothing.
        expect(COMMANDS.filter((k) => k !== "toggle").every((k) => c.media.player[k].mock.calls.length === 0)).toBe(true);
        await c.ctrl.stop();
    });

    it("a page key pressed on screen turns the deck's page, and the next press runs on that page", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true }) });
        neoPages(c);
        await c.ctrl.start();
        await settle();
        mockPlugin.setKeyImage.mockClear();
        c.screenPress("NE01", 2);
        await settle();
        expect(c.ctrl.currentPage("NE01")).toBe(1);
        // The deck is painted on its new page: what the live view follows.
        expect(keysWritten("NE01")).toEqual(expect.arrayContaining(range(8)));
        c.screenPress("NE01", 1);
        expect(c.media.player.setShuffle).toHaveBeenCalledTimes(1);
        c.screenPress("NE01", 0);
        await settle();
        expect(c.ctrl.currentPage("NE01")).toBe(0);
        await c.ctrl.stop();
    });

    it("a note key pressed on screen opens the note, as the deck does", async () => {
        const c = make({ boot: [NEO] });
        neoPages(c);
        await c.ctrl.start();
        await settle();
        c.screenPress("NE01", 1);
        expect(c.bus.trigger).toHaveBeenCalledWith(Events.ROUTER_NAVIGATION, { url: "/note/n1" });
        await c.ctrl.stop();
    });

    it("a touch point tapped on screen plays the next track and flashes its LED", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true, index: 1 }) });
        await c.ctrl.start();
        await settle();
        clock += 1000;
        vi.setSystemTime(clock);
        c.screen.emit("neoTouched", { deckId: "NE01", index: 1, pressed: true, atMs: clock });
        c.screen.emit("neoTouched", { deckId: "NE01", index: 1, pressed: false, atMs: clock });
        expect(c.media.player.next).toHaveBeenCalledTimes(1);
        expect(mockPlugin.flashNeoLed).toHaveBeenLastCalledWith({ index: 1 });
        await c.ctrl.stop();
    });

    it("while the plugin runs the keys, a press or a tap on screen runs nothing, logged", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true }) });
        neoPages(c);
        c.sleepMode("lit");
        await c.ctrl.start();
        await settle();
        listeners["nativeKeys"]({ active: true, pages: { NE01: 0 } });
        listeners["screenChanged"]({ on: false, locked: true });
        await settle();
        c.screenPress("NE01", 2);
        clock += 1000;
        vi.setSystemTime(clock);
        c.screen.emit("neoTouched", { deckId: "NE01", index: 1, pressed: true, atMs: clock });
        expect(c.ctrl.currentPage("NE01")).toBe(0);
        expect(c.media.player.next).not.toHaveBeenCalled();
        expect(c.log).toHaveBeenCalledWith("streamdeck key 2: on-screen press dropped, the plugin runs the keys");
        expect(c.log).toHaveBeenCalledWith("streamdeck touch 1: on-screen press dropped, the plugin runs the keys");
        await c.ctrl.stop();
    });

    it("says it refuses the presses from the screen exactly while the plugin runs the keys", async () => {
        const c = make({ boot: [NEO], player: snap({ playing: true }) });
        neoPages(c);
        c.sleepMode("lit");
        await c.ctrl.start();
        await settle();
        expect(c.ctrl.screenPressesRefused()).toBe(false);
        listeners["nativeKeys"]({ active: true, pages: { NE01: 0 } });
        await settle();
        expect(c.ctrl.screenPressesRefused()).toBe(false);
        listeners["screenChanged"]({ on: false, locked: true });
        await settle();
        expect(c.ctrl.screenPressesRefused()).toBe(true);
        listeners["screenChanged"]({ on: true, locked: false });
        await settle();
        expect(c.ctrl.screenPressesRefused()).toBe(false);
        await c.ctrl.stop();
    });
});
