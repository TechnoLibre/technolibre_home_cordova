/**
 * The music playing on the screens of the Neo (info strip) and the Plus
 * (touch strip LCD). Frames are read back from their bytes: the canvas
 * stub encodes the texts drawn, whether an image was drawn, and the
 * rotation applied.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeckInfo } from "../plugins/streamDeckPlugin";
import type { AlbumRef, NowPlaying } from "../plugins/mediaPlayerPlugin";
import { emptySnapshot, type PlayerSnapshot } from "../services/media/mediaPlayerService";
import { DeckNowPlaying, formatClock, nowPlayingView, type NowPlayingDeps } from "../services/streamdeck/deckNowPlaying";
import { DeckMirror } from "../services/streamdeck/deckMirror";
import { DeckScreenInput } from "../services/streamdeck/deckScreenInput";

const echo = (key: string, params?: Record<string, string | number>) =>
    params ? `${key}${JSON.stringify(params)}` : key;

interface Drawn {
    texts: string[];
    image: boolean;
    rotated: boolean;
}

function stubCanvas(): void {
    vi.stubGlobal("document", {
        createElement: () => {
            const drawn: Drawn = { texts: [], image: false, rotated: false };
            const ctx = {
                font: "", textAlign: "", textBaseline: "", fillStyle: "",
                translate() {}, rotate() { drawn.rotated = true; },
                fillRect() {}, drawImage() { drawn.image = true; },
                fillText(s: string) { if (s !== "") drawn.texts.push(s); },
                measureText: (s: string) => ({ width: s.length * 10 }),
            };
            return {
                width: 0, height: 0,
                getContext: () => ctx,
                toDataURL: (mime: string) => `data:${mime};base64,` + Buffer.from(JSON.stringify(drawn)).toString("base64"),
            };
        },
    });
}

function drawnOf(bytes: string): Drawn {
    return JSON.parse(Buffer.from(bytes, "base64").toString());
}

const NOW = 1_000_000;

function live(over: Partial<PlayerSnapshot> = {}): PlayerSnapshot {
    return {
        ...emptySnapshot(NOW),
        phase: "live",
        playing: true,
        album: { albumId: "al1", albumName: "Comptines", rootId: "r", rootKind: "saf", rootUri: "u", relPath: "Comptines" } as AlbumRef,
        index: 2,
        count: 12,
        item: { fileName: "03.mp3", title: "Frère Jacques", artist: null, kind: "audio", durationMs: 200_000 } as NowPlaying,
        positionMs: 49_000,
        at: NOW,
        ...over,
    };
}

const PLUS: DeckInfo = {
    deckId: "PL01", model: "plus", productId: 0x84, rows: 2, cols: 4, keyCount: 8,
    keyImage: { w: 120, h: 120, format: "jpeg", rotation: 0 }, dialCount: 4, lcd: { w: 800, h: 100 },
    touchPoints: 0, firmwareVersion: "1", controlPipeOk: true, capabilities: [],
};
const NEO: DeckInfo = {
    deckId: "NE01", model: "neo", productId: 0x9a, rows: 2, cols: 4, keyCount: 8,
    keyImage: { w: 96, h: 96, format: "jpeg", rotation: 180 }, dialCount: 0,
    infoBars: { w: 248, h: 58, count: 1 }, touchPoints: 2, firmwareVersion: "1", controlPipeOk: true, capabilities: [],
};
const MK2: DeckInfo = { ...NEO, deckId: "MK01", model: "mk2", rows: 3, cols: 5, keyCount: 15, infoBars: undefined, touchPoints: 0 };

describe("formatClock and nowPlayingView", () => {
    it("formats minutes and seconds, hours past an hour", () => {
        expect(formatClock(0)).toBe("0:00");
        expect(formatClock(151_900)).toBe("2:31");
        expect(formatClock(3_725_000)).toBe("1:02:05");
        expect(formatClock(-5)).toBe("0:00");
    });

    it("a live queue gives the title, the track, the album and the time left", () => {
        expect(nowPlayingView(live(), NOW + 1_000, echo)).toEqual({
            title: "Frère Jacques",
            track: 'media.player.track_of{"index":3,"count":12}',
            album: "Comptines",
            time: "-2:30",
            playing: true,
            albumId: "al1",
        });
    });

    it("paused, the time stands; without a duration, the time played shows", () => {
        expect(nowPlayingView(live({ playing: false }), NOW + 9_000, echo)?.time).toBe("-2:31");
        const noLength = live({ item: { fileName: "x.mp3", title: "", artist: null, kind: "audio", durationMs: null } as NowPlaying });
        expect(nowPlayingView(noLength, NOW + 1_000, echo)).toMatchObject({ title: "x.mp3", time: "0:50" });
    });

    it("nothing plays: no view, a restored session included", () => {
        expect(nowPlayingView(emptySnapshot(NOW), NOW, echo)).toBeNull();
        expect(nowPlayingView(live({ phase: "restored" }), NOW, echo)).toBeNull();
        expect(nowPlayingView(live({ item: null }), NOW, echo)).toBeNull();
    });
});

describe("DeckNowPlaying", () => {
    type Listener = (ev: Record<string, unknown>) => unknown;
    let listeners: Record<string, Listener>;
    let snap: PlayerSnapshot;
    let notify: (() => void) | null;
    let lit: boolean;
    let clock: number;

    function make(decks: DeckInfo[], over: Partial<NowPlayingDeps> = {}) {
        listeners = {};
        const plugin = {
            listDecks: vi.fn(async () => ({ decks })),
            addListener: vi.fn(async (name: string, fn: Listener) => {
                listeners[name] = fn;
                return { remove: vi.fn(async () => {}) };
            }),
            setLcdImage: vi.fn(async (_o: { deckId: string; bytes: string }) => ({})),
            setInfoBar: vi.fn(async (_o: { deckId: string; index: number; bytes: string }) => ({})),
        };
        const player = {
            snapshot: () => snap,
            subscribe: (fn: () => void) => { notify = fn; return () => { notify = null; }; },
            toggle: vi.fn(async () => {}),
            volume: vi.fn(async (_d: "up" | "down") => ({ level: 5, max: 15 })),
        };
        const lcdText = { hold: vi.fn() };
        const log = vi.fn();
        const np = new DeckNowPlaying({
            plugin: plugin as unknown as NowPlayingDeps["plugin"],
            player: player as unknown as NowPlayingDeps["player"],
            coverOf: vi.fn(async () => null),
            lit: () => lit,
            lcdText,
            t: echo,
            now: () => clock,
            log,
            ...over,
        });
        return { np, plugin, player, lcdText, log };
    }

    const lcdFrames = (plugin: ReturnType<typeof make>["plugin"]) =>
        plugin.setLcdImage.mock.calls.map(([o]) => drawnOf(o.bytes));
    const barFrames = (plugin: ReturnType<typeof make>["plugin"]) =>
        plugin.setInfoBar.mock.calls.map(([o]) => ({ index: o.index, ...drawnOf(o.bytes) }));

    beforeEach(() => {
        vi.useFakeTimers();
        stubCanvas();
        snap = emptySnapshot(NOW);
        notify = null;
        lit = true;
        clock = NOW;
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("nothing playing: no screen is written", async () => {
        const { np, plugin, lcdText } = make([PLUS, NEO, MK2]);
        await np.start();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(plugin.setLcdImage).not.toHaveBeenCalled();
        expect(plugin.setInfoBar).not.toHaveBeenCalled();
        expect(lcdText.hold).not.toHaveBeenCalled();
    });

    it("the Plus shows the title, the album, the track and the time left, counted down each second", async () => {
        snap = live();
        const { np, plugin, lcdText } = make([PLUS, MK2]);
        await np.start();
        await vi.advanceTimersByTimeAsync(0);
        expect(lcdText.hold).toHaveBeenCalledWith("PL01", true);
        const first = lcdFrames(plugin)[0];
        expect(first.texts).toEqual(expect.arrayContaining(["Frère Jacques", "-2:31"]));
        expect(first.texts.join(" ")).toContain("Comptines");
        expect(first.texts.join(" ")).toContain('media.player.track_of{"index":3,"count":12}');
        expect(first.rotated).toBe(false);
        clock += 1_000;
        await vi.advanceTimersByTimeAsync(1_000);
        expect(lcdFrames(plugin).at(-1)?.texts).toContain("-2:30");
        expect(plugin.setInfoBar).not.toHaveBeenCalled();
    });

    it("while the plugin draws the Neo's strip itself, the page writes it not, the Plus's LCD still", async () => {
        snap = live();
        let native = true;
        const { np, plugin } = make([PLUS, NEO], { nativeStrip: () => native });
        await np.start();
        await vi.advanceTimersByTimeAsync(0);
        clock += 1_000;
        await vi.advanceTimersByTimeAsync(1_000);
        expect(plugin.setInfoBar).not.toHaveBeenCalled();
        expect(plugin.setLcdImage).toHaveBeenCalled();
        // The queue ends meanwhile: the plugin clears its strip, the page leaves it.
        snap = emptySnapshot(clock);
        notify?.();
        expect(plugin.setInfoBar).not.toHaveBeenCalled();
        // The screen back on, the page draws the strip again at its next tick.
        native = false;
        snap = live();
        notify?.();
        clock += 1_000;
        await vi.advanceTimersByTimeAsync(1_000);
        expect(plugin.setInfoBar).toHaveBeenCalled();
        await np.stop();
    });

    it("records the frames written in the mirror, the strip and the LCD apart", async () => {
        snap = live();
        const mirror = new DeckMirror();
        const { np, plugin } = make([PLUS, NEO], { mirror });
        await np.start();
        await vi.advanceTimersByTimeAsync(0);
        const lcd = plugin.setLcdImage.mock.calls.at(-1)?.[0].bytes;
        const bar = plugin.setInfoBar.mock.calls.at(-1)?.[0].bytes;
        expect(mirror.view("PL01")?.lcd).toBe(`data:image/jpeg;base64,${lcd}`);
        expect(mirror.view("NE01")?.infoBars.get(0)).toBe(`data:image/jpeg;base64,${bar}`);
        await np.stop();
    });

    it("the Plus draws the album cover once it loads", async () => {
        snap = live();
        const cover = { naturalWidth: 10, naturalHeight: 10 } as HTMLImageElement;
        const coverOf = vi.fn(async () => cover);
        const { np, plugin } = make([PLUS], { coverOf });
        await np.start();
        await vi.advanceTimersByTimeAsync(0);
        expect(coverOf).toHaveBeenCalledWith("al1");
        expect(lcdFrames(plugin).at(-1)?.image).toBe(true);
        clock += 2_000;
        await vi.advanceTimersByTimeAsync(2_000);
        expect(coverOf).toHaveBeenCalledTimes(1);
    });

    it("the Neo's strip shows the same, upside down like its keys, and is cleared when the queue ends", async () => {
        snap = live();
        const { np, plugin } = make([NEO]);
        await np.start();
        await vi.advanceTimersByTimeAsync(0);
        const frame = barFrames(plugin)[0];
        expect(frame.index).toBe(0);
        expect(frame.rotated).toBe(true);
        expect(frame.texts.join(" ")).toContain("Frère Jacques");
        expect(frame.texts.join(" ")).toContain("Comptines");
        expect(frame.texts).toContain("-2:31");
        snap = emptySnapshot(NOW);
        notify?.();
        await vi.advanceTimersByTimeAsync(0);
        expect(barFrames(plugin).at(-1)?.texts).toEqual([]);
        const count = plugin.setInfoBar.mock.calls.length;
        await vi.advanceTimersByTimeAsync(3_000);
        expect(plugin.setInfoBar.mock.calls.length).toBe(count);
    });

    it("the end of the queue gives the Plus's LCD back to its own text", async () => {
        snap = live();
        const { np, plugin, lcdText } = make([PLUS]);
        await np.start();
        await vi.advanceTimersByTimeAsync(0);
        const writes = plugin.setLcdImage.mock.calls.length;
        snap = emptySnapshot(NOW);
        notify?.();
        await vi.advanceTimersByTimeAsync(2_000);
        expect(lcdText.hold).toHaveBeenLastCalledWith("PL01", false);
        expect(plugin.setLcdImage.mock.calls.length).toBe(writes);
    });

    it("paused, a frame is not written again each second", async () => {
        snap = live({ playing: false });
        const { np, plugin } = make([PLUS]);
        await np.start();
        await vi.advanceTimersByTimeAsync(0);
        clock += 3_000;
        await vi.advanceTimersByTimeAsync(3_000);
        expect(plugin.setLcdImage).toHaveBeenCalledTimes(1);
    });

    it("a deck not lit is not written; lit again, it gets the current frame", async () => {
        snap = live();
        lit = false;
        const { np, plugin } = make([PLUS]);
        await np.start();
        await vi.advanceTimersByTimeAsync(2_000);
        expect(plugin.setLcdImage).not.toHaveBeenCalled();
        lit = true;
        clock += 1_000;
        await vi.advanceTimersByTimeAsync(1_000);
        expect(plugin.setLcdImage).toHaveBeenCalledTimes(1);
    });

    it("a deck plugged in while music plays gets the frame at once; unplugged, its LCD text is given back", async () => {
        snap = live();
        const { np, plugin, lcdText } = make([]);
        await np.start();
        await listeners["deckConnected"]({ deckId: "PL01", info: PLUS });
        await vi.advanceTimersByTimeAsync(0);
        expect(plugin.setLcdImage).toHaveBeenCalledTimes(1);
        listeners["deckDisconnected"]({ deckId: "PL01" });
        expect(lcdText.hold).toHaveBeenLastCalledWith("PL01", false);
        clock += 2_000;
        await vi.advanceTimersByTimeAsync(2_000);
        expect(plugin.setLcdImage).toHaveBeenCalledTimes(1);
    });

    it("a deck connected again without a disconnect, as a re-enumerated one, gets the frame again", async () => {
        snap = live({ playing: false });
        const { np, plugin } = make([PLUS]);
        await np.start();
        await vi.advanceTimersByTimeAsync(0);
        expect(plugin.setLcdImage).toHaveBeenCalledTimes(1);
        await listeners["deckConnected"]({ deckId: "PL01", info: PLUS });
        await vi.advanceTimersByTimeAsync(0);
        expect(plugin.setLcdImage).toHaveBeenCalledTimes(2);
    });

    it("on the Plus a short touch plays or pauses, a dial steps the volume", async () => {
        snap = live();
        const { np, player } = make([PLUS]);
        await np.start();
        listeners["lcdTouched"]({ deckId: "PL01", type: "short", x: 10, y: 10 });
        listeners["lcdTouched"]({ deckId: "PL01", type: "drag", x: 10, y: 10 });
        await vi.advanceTimersByTimeAsync(0);
        expect(player.toggle).toHaveBeenCalledTimes(1);
        listeners["dialRotated"]({ deckId: "PL01", dial: 0, delta: 2 });
        await vi.advanceTimersByTimeAsync(0);
        listeners["dialRotated"]({ deckId: "PL01", dial: 3, delta: -1 });
        await vi.advanceTimersByTimeAsync(0);
        expect(player.volume.mock.calls).toEqual([["up"], ["up"], ["down"]]);
        listeners["dialRotated"]({ deckId: "PL01", dial: 0, delta: 40 });
        await vi.advanceTimersByTimeAsync(0);
        expect(player.volume).toHaveBeenCalledTimes(3 + 5);
    });

    it("on the Plus the live view's strip touches and dial turns run the plugin's own handlers", async () => {
        snap = live();
        const screen = new DeckScreenInput();
        const add = vi.spyOn(screen, "addListener");
        const { np, player } = make([PLUS], { screenInput: screen });
        await np.start();
        const byName = new Map(add.mock.calls.map(([name, fn]) => [name, fn]));
        expect(byName.get("lcdTouched")).toBe(listeners["lcdTouched"]);
        expect(byName.get("dialRotated")).toBe(listeners["dialRotated"]);
        screen.emit("lcdTouched", { deckId: "PL01", type: "short", x: 400, y: 50, atMs: clock });
        screen.emit("lcdTouched", { deckId: "PL01", type: "long", x: 400, y: 50, atMs: clock });
        screen.emit("dialRotated", { deckId: "PL01", dial: 1, delta: -2, atMs: clock });
        await vi.advanceTimersByTimeAsync(0);
        expect(player.toggle).toHaveBeenCalledTimes(1);
        expect(player.volume.mock.calls).toEqual([["down"], ["down"]]);
        await np.stop();
        screen.emit("dialRotated", { deckId: "PL01", dial: 1, delta: 1, atMs: clock });
        await vi.advanceTimersByTimeAsync(0);
        expect(player.volume).toHaveBeenCalledTimes(2);
    });

    it("on the Plus a touch or a dial turn delivered late is dropped, logged", async () => {
        snap = live();
        const { np, player, log } = make([PLUS]);
        await np.start();
        listeners["lcdTouched"]({ deckId: "PL01", type: "short", x: 1, y: 1, atMs: clock - 30_000 });
        listeners["dialRotated"]({ deckId: "PL01", dial: 0, delta: 3, atMs: clock - 30_000 });
        await vi.advanceTimersByTimeAsync(0);
        expect(player.toggle).not.toHaveBeenCalled();
        expect(player.volume).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith("streamdeck lcd touch: stale touch dropped, 30.0 s late");
        expect(log).toHaveBeenCalledWith("streamdeck dial 0: stale turn dropped, 30.0 s late");
        listeners["lcdTouched"]({ deckId: "PL01", type: "short", x: 1, y: 1, atMs: clock - 1_000 });
        listeners["dialRotated"]({ deckId: "PL01", dial: 0, delta: 1, atMs: clock });
        await vi.advanceTimersByTimeAsync(0);
        expect(player.toggle).toHaveBeenCalledTimes(1);
        expect(player.volume).toHaveBeenCalledTimes(1);
    });

    it("a touch with nothing playing does nothing; a failed command is logged", async () => {
        const { np, player, log } = make([PLUS]);
        await np.start();
        listeners["lcdTouched"]({ deckId: "PL01", type: "short", x: 1, y: 1 });
        await vi.advanceTimersByTimeAsync(0);
        expect(player.toggle).not.toHaveBeenCalled();
        snap = live();
        player.toggle.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "no_service" }));
        listeners["lcdTouched"]({ deckId: "PL01", type: "short", x: 1, y: 1 });
        await vi.advanceTimersByTimeAsync(0);
        expect(log).toHaveBeenCalledWith(expect.stringContaining("no_service"));
    });

    it("stop removes the listeners and the timer", async () => {
        snap = live();
        const { np, plugin } = make([PLUS]);
        await np.start();
        await vi.advanceTimersByTimeAsync(0);
        await np.stop();
        clock += 3_000;
        await vi.advanceTimersByTimeAsync(3_000);
        expect(plugin.setLcdImage).toHaveBeenCalledTimes(1);
        expect(notify).toBeNull();
    });
});
