/**
 * The live view's gestures turned into the deck's own events: a tap, a
 * hold and a scroll on a key, a touch point, a dial turned or pressed,
 * the Plus strip touched, held or swiped.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeckInfo } from "../plugins/streamDeckPlugin";
import { DeckLivePad, DIAL_TICK_DEG, DIAL_TICK_PX, LIVE_HOLD_MS, LIVE_SLOP_PX, PRESSED_FLASH_MS, type LivePart } from "../services/streamdeck/deckLivePad";

const PLUS: DeckInfo = {
    deckId: "PL01", model: "plus", productId: 0x84, rows: 2, cols: 4, keyCount: 8,
    keyImage: { w: 120, h: 120, format: "jpeg", rotation: 0 }, dialCount: 4, lcd: { w: 800, h: 100 },
    touchPoints: 0, firmwareVersion: "1", controlPipeOk: true, capabilities: [],
};

function make(deck: DeckInfo | null = PLUS, refusing = false) {
    let refuses = refusing;
    const refused = vi.fn();
    const emit = vi.fn<(name: string, ev: Record<string, unknown>) => number>(() => 1);
    const pressed: Array<LivePart | null> = [];
    const tick = vi.fn();
    let shown: DeckInfo | null = deck;
    const pad = new DeckLivePad({
        input: { emit: emit as never },
        deck: () => shown,
        pressed: (part) => pressed.push(part),
        tick,
        refused: () => {
            if (refuses) refused();
            return refuses;
        },
        now: () => Date.now(),
    });
    /** The events sent, as « name field=value… » without the deck and the time. */
    const sent = () => emit.mock.calls.map(([name, ev]) => {
        const { deckId: _d, atMs: _a, ...rest } = ev;
        return [name, rest] as [string, Record<string, unknown>];
    });
    return { pad, emit, pressed, tick, sent, refused, hide: () => { shown = null; }, refuse: (on: boolean) => { refuses = on; } };
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
});

afterEach(() => {
    vi.useRealTimers();
});

describe("keys", () => {
    it("a tap sends the press and the release at the lift, of the deck shown, and ticks", () => {
        const { pad, emit, sent, pressed, tick } = make();
        pad.keyDown(1, 3, 100, 100);
        expect(pressed).toEqual(["key:3"]);
        expect(emit).not.toHaveBeenCalled();
        vi.advanceTimersByTime(LIVE_HOLD_MS - 1);
        expect(pad.up(1, 102, 101)).toBe(true);
        expect(sent()).toEqual([["keyChanged", { key: 3, pressed: true }], ["keyChanged", { key: 3, pressed: false }]]);
        expect(emit.mock.calls[0][1]).toMatchObject({ deckId: "PL01", atMs: 1_000_000 + LIVE_HOLD_MS - 1 });
        expect(tick).toHaveBeenCalledTimes(1);
        expect(pressed.at(-1)).toBeNull();
        // The hold's timer is gone with the gesture.
        vi.advanceTimersByTime(LIVE_HOLD_MS);
        expect(emit).toHaveBeenCalledTimes(2);
    });

    it("a hold sends the press at LIVE_HOLD_MS, still held, and the release at the lift, wherever the finger went", () => {
        const { pad, sent, tick } = make();
        pad.keyDown(1, 5, 100, 100);
        vi.advanceTimersByTime(LIVE_HOLD_MS - 1);
        expect(sent()).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(sent()).toEqual([["keyChanged", { key: 5, pressed: true }]]);
        expect(tick).toHaveBeenCalledTimes(1);
        pad.move(1, 300, 300);
        vi.advanceTimersByTime(5_000);
        expect(sent()).toHaveLength(1);
        expect(pad.up(1, 300, 300)).toBe(true);
        expect(sent()).toEqual([["keyChanged", { key: 5, pressed: true }], ["keyChanged", { key: 5, pressed: false }]]);
        expect(tick).toHaveBeenCalledTimes(1);
    });

    it("a finger that moves before the hold is a scroll: nothing is sent", () => {
        const { pad, emit, pressed } = make();
        pad.keyDown(1, 0, 100, 100);
        pad.move(1, 100 + LIVE_SLOP_PX, 100);
        expect(pad.active()).toBe(true);
        pad.move(1, 100 + LIVE_SLOP_PX + 1, 100);
        expect(pad.active()).toBe(false);
        expect(pressed.at(-1)).toBeNull();
        vi.advanceTimersByTime(LIVE_HOLD_MS);
        expect(pad.up(1, 120, 100)).toBe(false);
        expect(emit).not.toHaveBeenCalled();
    });

    it("a cancel after the hold sends the release; stop too; a second finger is ignored", () => {
        const { pad, sent } = make();
        pad.keyDown(1, 2, 0, 0);
        pad.keyDown(2, 4, 50, 50);
        vi.advanceTimersByTime(LIVE_HOLD_MS);
        pad.up(2, 50, 50);
        pad.cancel(1);
        expect(sent()).toEqual([["keyChanged", { key: 2, pressed: true }], ["keyChanged", { key: 2, pressed: false }]]);
        pad.keyDown(3, 1, 0, 0);
        vi.advanceTimersByTime(LIVE_HOLD_MS);
        pad.stop();
        expect(sent().slice(2)).toEqual([["keyChanged", { key: 1, pressed: true }], ["keyChanged", { key: 1, pressed: false }]]);
    });

    it("with no deck shown (the preview), nothing is sent", () => {
        const { pad, emit, pressed, hide } = make();
        hide();
        pad.keyDown(1, 0, 0, 0);
        vi.advanceTimersByTime(LIVE_HOLD_MS);
        pad.up(1, 0, 0);
        expect(pad.keyPress(0, false)).toBe(false);
        expect(pad.touch(0)).toBe(false);
        expect(pad.dialPress(0)).toBe(false);
        expect(pad.lcdTap(false)).toBe(false);
        expect(emit).not.toHaveBeenCalled();
        expect(pressed).toEqual([]);
    });

    it("from the keyboard, a short press sends both at once, a long one the release LIVE_HOLD_MS later", () => {
        const { pad, sent, pressed } = make();
        expect(pad.keyPress(6, false)).toBe(true);
        expect(sent()).toEqual([["keyChanged", { key: 6, pressed: true }], ["keyChanged", { key: 6, pressed: false }]]);
        expect(pressed).toEqual(["key:6"]);
        vi.advanceTimersByTime(PRESSED_FLASH_MS);
        expect(pressed).toEqual(["key:6", null]);
        expect(pad.keyPress(7, true)).toBe(true);
        expect(sent()).toHaveLength(3);
        // The key is still held: a second long press of it waits.
        expect(pad.keyPress(7, true)).toBe(false);
        vi.advanceTimersByTime(LIVE_HOLD_MS - 1);
        expect(sent()).toHaveLength(3);
        vi.advanceTimersByTime(1);
        expect(sent().at(-1)).toEqual(["keyChanged", { key: 7, pressed: false }]);
        expect(pressed.at(-1)).toBeNull();
    });
});

describe("Neo touch points", () => {
    it("a tap sends the press and the release of its index, and flashes it pressed", () => {
        const { pad, sent, pressed, tick } = make();
        expect(pad.touch(1)).toBe(true);
        expect(sent()).toEqual([["neoTouched", { index: 1, pressed: true }], ["neoTouched", { index: 1, pressed: false }]]);
        expect(tick).toHaveBeenCalledTimes(1);
        expect(pressed).toEqual(["touch:1"]);
        vi.advanceTimersByTime(PRESSED_FLASH_MS);
        expect(pressed).toEqual(["touch:1", null]);
    });
});

describe("Plus dials", () => {
    const centre = { x: 100, y: 100 };

    it("a sideways drag turns one tick per DIAL_TICK_PX, in whole ticks, right clockwise", () => {
        const { pad, sent } = make();
        pad.dialDown(1, 2, 100, 100, centre);
        pad.move(1, 100 + DIAL_TICK_PX * 1.5, 102);
        expect(sent()).toEqual([["dialRotated", { dial: 2, delta: 1 }]]);
        pad.move(1, 100 + DIAL_TICK_PX * 3, 102);
        pad.move(1, 100 + DIAL_TICK_PX, 102);
        expect(pad.up(1, 100 + DIAL_TICK_PX, 102)).toBe(true);
        expect(sent()).toEqual([
            ["dialRotated", { dial: 2, delta: 1 }],
            ["dialRotated", { dial: 2, delta: 2 }],
            ["dialRotated", { dial: 2, delta: -2 }],
        ]);
    });

    it("a drag starting up or down turns by the angle around the centre: a quarter turn clockwise", () => {
        const { pad, sent } = make();
        // From above the centre, down the right side to its right: 90° clockwise on screen.
        pad.dialDown(1, 0, 100, 60, centre);
        pad.move(1, 103, 75);
        for (let deg = -90; deg <= 0; deg += 10) {
            const rad = (deg * Math.PI) / 180;
            pad.move(1, 100 + 40 * Math.cos(rad), 100 + 40 * Math.sin(rad));
        }
        pad.up(1, 140, 100);
        const total = sent().reduce((sum, [, ev]) => sum + Number(ev.delta), 0);
        expect(total).toBe(Math.trunc(90 / DIAL_TICK_DEG));
        expect(sent().some(([name]) => name === "dialPressed")).toBe(false);
    });

    it("a tap that turned nothing presses the dial; the keyboard turns and presses too", () => {
        const { pad, sent, tick } = make();
        pad.dialDown(1, 3, 100, 100, centre);
        expect(pad.up(1, 104, 100)).toBe(true);
        expect(sent()).toEqual([["dialPressed", { dial: 3, pressed: true }], ["dialPressed", { dial: 3, pressed: false }]]);
        expect(pad.dialStep(3, -1)).toBe(true);
        expect(pad.dialStep(3, 0)).toBe(false);
        expect(pad.dialPress(1)).toBe(true);
        expect(sent().slice(2)).toEqual([
            ["dialRotated", { dial: 3, delta: -1 }],
            ["dialPressed", { dial: 1, pressed: true }],
            ["dialPressed", { dial: 1, pressed: false }],
        ]);
        expect(tick).toHaveBeenCalledTimes(3);
    });

    it("a drag back to where it started, less than a tick, neither turns nor presses", () => {
        const { pad, emit } = make();
        pad.dialDown(1, 0, 100, 100, centre);
        pad.move(1, 100 + DIAL_TICK_PX / 2, 100);
        expect(pad.up(1, 100, 100)).toBe(false);
        expect(emit).not.toHaveBeenCalled();
    });
});

describe("Plus touch strip", () => {
    // The strip drawn 400 × 50 at 20, 300: half the deck's 800 × 100 pixels.
    const box = { left: 20, top: 300, width: 400, height: 50 };

    it("a tap is a short touch, in the strip's own pixels", () => {
        const { pad, sent, pressed } = make();
        pad.lcdDown(1, 220, 325, box);
        expect(pressed).toEqual(["lcd"]);
        vi.advanceTimersByTime(LIVE_HOLD_MS - 1);
        expect(pad.up(1, 221, 325)).toBe(true);
        expect(sent()).toEqual([["lcdTouched", { type: "short", x: 400, y: 50 }]]);
    });

    it("a hold is a long touch, a move a drag from start to end, clamped to the strip", () => {
        const { pad, sent } = make();
        pad.lcdDown(1, 20, 300, box);
        vi.advanceTimersByTime(LIVE_HOLD_MS);
        pad.up(1, 20, 300);
        pad.lcdDown(2, 120, 325, box);
        pad.move(2, 300, 325);
        pad.up(2, 500, 340);
        expect(sent()).toEqual([
            ["lcdTouched", { type: "long", x: 0, y: 0 }],
            ["lcdTouched", { type: "drag", x: 200, y: 50, xEnd: 799, yEnd: 80 }],
        ]);
    });

    it("from the keyboard: a short or long touch at the centre, a swipe through it", () => {
        const { pad, sent } = make();
        pad.lcdTap(false);
        pad.lcdTap(true);
        pad.lcdSwipe(1);
        pad.lcdSwipe(-1);
        expect(sent()).toEqual([
            ["lcdTouched", { type: "short", x: 400, y: 50 }],
            ["lcdTouched", { type: "long", x: 400, y: 50 }],
            ["lcdTouched", { type: "drag", x: 300, y: 50, xEnd: 500, yEnd: 50 }],
            ["lcdTouched", { type: "drag", x: 500, y: 50, xEnd: 300, yEnd: 50 }],
        ]);
    });

    it("a deck without a strip takes no touch", () => {
        const { pad, emit } = make({ ...PLUS, lcd: undefined });
        pad.lcdDown(1, 20, 300, box);
        expect(pad.active()).toBe(false);
        expect(pad.lcdTap(false)).toBe(false);
        expect(pad.lcdSwipe(1)).toBe(false);
        expect(emit).not.toHaveBeenCalled();
    });
});

describe("refused presses", () => {
    it("a key or a touch point the deck refuses sends nothing, neither sinks nor ticks, and says so once", () => {
        const { pad, emit, pressed, tick, refused } = make(PLUS, true);
        pad.keyDown(1, 3, 100, 100);
        expect(pad.active()).toBe(false);
        expect(pad.up(1, 100, 100)).toBe(false);
        expect(pad.keyPress(2, false)).toBe(false);
        expect(pad.keyPress(2, true)).toBe(false);
        expect(pad.touch(1)).toBe(false);
        expect(emit).not.toHaveBeenCalled();
        expect(tick).not.toHaveBeenCalled();
        expect(pressed.filter((p) => p !== null)).toEqual([]);
        expect(refused).toHaveBeenCalledTimes(4);
    });

    it("a hold refused when it is reached ends the gesture: nothing sent, at the hold nor at the lift", () => {
        const { pad, emit, pressed, tick, refused, refuse } = make();
        pad.keyDown(1, 5, 100, 100);
        expect(pressed).toEqual(["key:5"]);
        refuse(true);
        vi.advanceTimersByTime(LIVE_HOLD_MS);
        expect(pad.active()).toBe(false);
        expect(pressed.at(-1)).toBeNull();
        expect(pad.up(1, 100, 100)).toBe(false);
        expect(emit).not.toHaveBeenCalled();
        expect(tick).not.toHaveBeenCalled();
        expect(refused).toHaveBeenCalledTimes(1);
    });

    it("a hold sent before the refusal still gets its release", () => {
        const { pad, sent, refuse } = make();
        pad.keyDown(1, 5, 100, 100);
        vi.advanceTimersByTime(LIVE_HOLD_MS);
        refuse(true);
        expect(pad.up(1, 100, 100)).toBe(true);
        expect(sent()).toEqual([["keyChanged", { key: 5, pressed: true }], ["keyChanged", { key: 5, pressed: false }]]);
    });

    it("the dials and the strip, which the deck never refuses, still go out", () => {
        const { pad, sent, refused } = make(PLUS, true);
        expect(pad.dialPress(0)).toBe(true);
        expect(pad.dialStep(1, 1)).toBe(true);
        expect(pad.lcdTap(false)).toBe(true);
        expect(sent().map(([name]) => name)).toEqual(["dialPressed", "dialPressed", "dialRotated", "lcdTouched"]);
        expect(refused).not.toHaveBeenCalled();
    });
});
