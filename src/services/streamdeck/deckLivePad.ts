/**
 * The key editor's live view as a control surface: it turns taps, holds
 * and drags on the deck drawn on screen into the events the deck itself
 * sends, and hands them to deckScreenInput, whose listeners are the
 * handlers of the plugin's events. Nothing here runs an action: what a
 * press does is decided where a hardware press is decided.
 *
 * Keys. The deck sends a key's press when it goes down and its release
 * when it comes up; the controller runs the key at the press and never
 * reads how long it was held. On screen, a finger that moves more than
 * LIVE_SLOP_PX before anything is sent is a scroll and sends nothing
 * (the grid of a wide deck scrolls sideways); one lifted sooner is a tap,
 * which sends the press and the release at the lift; one held
 * LIVE_HOLD_MS sends the press then, still held, as a held key does, and
 * the release when it lifts, wherever it went meanwhile. keyPress sends
 * the same from the keyboard: short, the press and the release at once;
 * long, the press, then the release LIVE_HOLD_MS later.
 *
 * Neo touch points. A tap sends the press and the release of its index.
 *
 * Refused presses. The controller runs no key nor touch point from the
 * screen while the plugin runs the keys; deps.refused says so before
 * anything goes out, and then nothing is sent, nothing sinks and the
 * phone does not tick: a finger down on such a key starts no gesture, a
 * hold reached then ends its gesture, and a keyboard press or a tap on a
 * touch point returns false. A release whose press went out still goes.
 * The dials and the strip have no such rule and are never refused.
 *
 * Plus dials. A drag turns the dial one tick per DIAL_TICK_PX moved
 * sideways, or, when the drag starts more up or down than sideways, one
 * tick per DIAL_TICK_DEG turned around the dial's centre (clockwise,
 * on screen, is a positive tick, as on the deck); the ticks go out as
 * whole numbers as they add up, the remainder kept. A finger closer to
 * the centre than DIAL_CENTRE_PX turns nothing, its angle meaningless
 * there. A tap that never left LIVE_SLOP_PX presses the dial: the press
 * and the release.
 *
 * Plus touch strip. The lift sends one touch in the strip's own pixels
 * (the deck's lcd size): a drag from the start to the end point when the
 * finger moved more than LIVE_SLOP_PX, else a long touch when it was held
 * LIVE_HOLD_MS, else a short one. From the keyboard, a short or long
 * touch at the centre, and a swipe of a quarter of the strip's width
 * through the centre.
 *
 * One gesture runs at a time; a second pointer is ignored until it ends.
 * Each event sent ticks the phone (deps.tick) and the part under the
 * finger shows pressed (deps.pressed) while the gesture lasts, or for
 * PRESSED_FLASH_MS after a keyboard or touch-point press. stop ends a
 * gesture without a tap, sending the release of a press already sent.
 */
import type { DeckInfo } from "../../plugins/streamDeckPlugin";
import type { DeckScreenInput } from "./deckScreenInput";

/** How long a finger stays on a key or the strip before it is a hold, in ms. */
export const LIVE_HOLD_MS = 500;
/** How far a finger moves before a tap becomes a scroll or a swipe, in px. */
export const LIVE_SLOP_PX = 10;
/** How far a sideways drag moves per dial tick, in px. */
export const DIAL_TICK_PX = 24;
/** How far a drag around a dial turns per tick, in degrees. */
export const DIAL_TICK_DEG = 30;
/** How close to a dial's centre a finger turns nothing, in px. */
export const DIAL_CENTRE_PX = 8;
/** How long a part shows pressed after a press from the keyboard or a touch point, in ms. */
export const PRESSED_FLASH_MS = 150;

/** A part of the deck drawn on screen: a key, a Neo touch point, a Plus dial, the Plus strip. */
export type LivePart = `key:${number}` | `touch:${number}` | `dial:${number}` | "lcd";

/** A box in viewport pixels. */
export interface LiveBox {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface LivePadDeps {
    input: Pick<DeckScreenInput, "emit">;
    /** The deck the live view shows, null when none is plugged in: nothing is sent then. */
    deck(): DeckInfo | null;
    /** The part shown pressed, null for none. */
    pressed(part: LivePart | null): void;
    /** A short vibration. */
    tick(): void;
    /**
     * Whether the deck refuses a key or touch-point press from the screen
     * now; when it does, it tells the user why. Default: never refused.
     */
    refused?(): boolean;
    /** Unix ms; default Date.now. */
    now?: () => number;
}

interface KeyGesture {
    kind: "key";
    pointerId: number;
    key: number;
    x: number;
    y: number;
    /** The press went out: the hold was reached. */
    sent: boolean;
    timer: ReturnType<typeof setTimeout>;
}

interface DialGesture {
    kind: "dial";
    pointerId: number;
    dial: number;
    x: number;
    y: number;
    centre: { x: number; y: number };
    /** "line" counts sideways pixels, "circle" the angle around the centre; null until the finger leaves the slop. */
    mode: "line" | "circle" | null;
    lastX: number;
    /** The finger's last angle around the centre, in degrees; null while it is too close to the centre. */
    lastAngle: number | null;
    /** The ticks not sent yet, a fraction of one. */
    rest: number;
    turned: boolean;
}

interface LcdGesture {
    kind: "lcd";
    pointerId: number;
    x: number;
    y: number;
    at: number;
    box: LiveBox;
}

type Gesture = KeyGesture | DialGesture | LcdGesture;

/** The angle of x, y around centre, in degrees, clockwise on screen (y grows downward). */
function angleOf(centre: { x: number; y: number }, x: number, y: number): number {
    return (Math.atan2(y - centre.y, x - centre.x) * 180) / Math.PI;
}

/** The turn from a to b in degrees, the short way round: in (-180, 180]. */
function turnBetween(a: number, b: number): number {
    let d = b - a;
    while (d > 180) d -= 360;
    while (d <= -180) d += 360;
    return d;
}

export class DeckLivePad {
    private gesture: Gesture | null = null;
    private flashTimer: ReturnType<typeof setTimeout> | undefined;
    /** Keyboard long presses whose release is still to go, by key. */
    private releases = new Map<number, ReturnType<typeof setTimeout>>();
    private readonly now: () => number;

    constructor(private readonly deps: LivePadDeps) {
        this.now = deps.now ?? (() => Date.now());
    }

    /** Whether a gesture runs now. */
    active(): boolean {
        return this.gesture !== null;
    }

    /** A finger down on key: a tap, a hold or a scroll, told by what follows. */
    keyDown(pointerId: number, key: number, x: number, y: number): void {
        if (this.gesture || !this.deps.deck() || this.refused()) return;
        const gesture: KeyGesture = {
            kind: "key", pointerId, key, x, y, sent: false,
            timer: setTimeout(() => {
                if (this.gesture !== gesture) return;
                gesture.sent = this.sendKey(key, true);
                // Refused at the hold: the lift sends nothing either.
                if (!gesture.sent) this.end();
            }, LIVE_HOLD_MS),
        };
        this.gesture = gesture;
        this.show(`key:${key}`);
    }

    /** A finger down on dial, whose centre is at centre in viewport pixels. */
    dialDown(pointerId: number, dial: number, x: number, y: number, centre: { x: number; y: number }): void {
        if (this.gesture || !this.deps.deck()) return;
        this.gesture = {
            kind: "dial", pointerId, dial, x, y, centre, mode: null, lastX: x,
            lastAngle: Math.hypot(x - centre.x, y - centre.y) < DIAL_CENTRE_PX ? null : angleOf(centre, x, y),
            rest: 0, turned: false,
        };
        this.show(`dial:${dial}`);
    }

    /** A finger down on the Plus strip, drawn in box. */
    lcdDown(pointerId: number, x: number, y: number, box: LiveBox): void {
        if (this.gesture || !this.deps.deck()?.lcd) return;
        this.gesture = { kind: "lcd", pointerId, x, y, at: this.now(), box };
        this.show("lcd");
    }

    /** The finger of pointerId moved to x, y. */
    move(pointerId: number, x: number, y: number): void {
        const g = this.gesture;
        if (!g || g.pointerId !== pointerId) return;
        if (g.kind === "key") {
            // A hold already sent keeps its key down, wherever the finger goes.
            if (!g.sent && Math.hypot(x - g.x, y - g.y) > LIVE_SLOP_PX) this.end();
            return;
        }
        if (g.kind === "dial") this.turnDial(g, x, y);
    }

    /** The finger of pointerId lifted at x, y. Returns whether the gesture sent anything. */
    up(pointerId: number, x: number, y: number): boolean {
        const g = this.gesture;
        if (!g || g.pointerId !== pointerId) return false;
        let sent = false;
        if (g.kind === "key") {
            if (g.sent) sent = this.sendKey(g.key, false, false);
            else sent = this.sendKey(g.key, true) && this.sendKey(g.key, false, false);
        } else if (g.kind === "dial") {
            this.turnDial(g, x, y);
            if (g.turned) sent = true;
            // A finger that left the slop and came back is a turn of less than a tick, not a press.
            else if (g.mode === null) sent = this.sendDialPress(g.dial);
        } else {
            sent = this.sendLcd(g, x, y);
        }
        this.end();
        return sent;
    }

    /** The gesture of pointerId was taken away (a scroll, the page leaving): no tap; a press sent gets its release. */
    cancel(pointerId: number): void {
        const g = this.gesture;
        if (!g || g.pointerId !== pointerId) return;
        this.stop();
    }

    /** Ends the gesture under way without a tap, and the keyboard holds; a press sent gets its release. */
    stop(): void {
        const g = this.gesture;
        if (g?.kind === "key" && g.sent) this.sendKey(g.key, false, false);
        this.end();
        for (const [key, timer] of this.releases) {
            clearTimeout(timer);
            this.sendKey(key, false, false);
        }
        this.releases.clear();
        clearTimeout(this.flashTimer);
    }

    /** A key pressed from the keyboard: short, the press and the release; long, the release LIVE_HOLD_MS later. */
    keyPress(key: number, long: boolean): boolean {
        if (this.gesture || this.releases.has(key)) return false;
        if (!this.sendKey(key, true)) return false;
        if (!long) {
            this.sendKey(key, false, false);
            this.flash(`key:${key}`);
            return true;
        }
        this.show(`key:${key}`);
        this.releases.set(key, setTimeout(() => {
            this.releases.delete(key);
            this.sendKey(key, false, false);
            this.show(null);
        }, LIVE_HOLD_MS));
        return true;
    }

    /** A tap on Neo touch point index. */
    touch(index: number): boolean {
        const deck = this.deps.deck();
        if (!deck || this.gesture || this.refused()) return false;
        const atMs = this.now();
        this.deps.input.emit("neoTouched", { deckId: deck.deckId, index, pressed: true, atMs });
        this.deps.input.emit("neoTouched", { deckId: deck.deckId, index, pressed: false, atMs });
        this.deps.tick();
        this.flash(`touch:${index}`);
        return true;
    }

    /** dial turned ticks from the keyboard, positive clockwise. */
    dialStep(dial: number, ticks: number): boolean {
        if (this.gesture || !Number.isInteger(ticks) || ticks === 0) return false;
        if (!this.sendTurn(dial, ticks)) return false;
        this.flash(`dial:${dial}`);
        return true;
    }

    /** dial pressed from the keyboard. */
    dialPress(dial: number): boolean {
        if (this.gesture || !this.sendDialPress(dial)) return false;
        this.flash(`dial:${dial}`);
        return true;
    }

    /** A touch of the strip from the keyboard: short or long, at its centre. */
    lcdTap(long: boolean): boolean {
        const size = this.deps.deck()?.lcd;
        if (this.gesture || !size) return false;
        const x = Math.floor(size.w / 2);
        const y = Math.floor(size.h / 2);
        if (!this.sendLcdEvent(long ? "long" : "short", x, y)) return false;
        this.flash("lcd");
        return true;
    }

    /** A swipe of the strip from the keyboard: a quarter of its width through its centre, rightward for 1. */
    lcdSwipe(direction: 1 | -1): boolean {
        const size = this.deps.deck()?.lcd;
        if (this.gesture || !size) return false;
        const centre = Math.floor(size.w / 2);
        const half = Math.floor(size.w / 8);
        const y = Math.floor(size.h / 2);
        if (!this.sendLcdEvent("drag", centre - direction * half, y, centre + direction * half, y)) return false;
        this.flash("lcd");
        return true;
    }

    private end(): void {
        const g = this.gesture;
        if (g?.kind === "key") clearTimeout(g.timer);
        this.gesture = null;
        this.show(null);
    }

    private show(part: LivePart | null): void {
        clearTimeout(this.flashTimer);
        this.deps.pressed(part);
    }

    private flash(part: LivePart): void {
        this.show(part);
        this.flashTimer = setTimeout(() => this.deps.pressed(null), PRESSED_FLASH_MS);
    }

    /** Whether the deck refuses a key or touch-point press now (deps.refused). */
    private refused(): boolean {
        return this.deps.refused?.() ?? false;
    }

    /** Sends the press (down) or the release of key; a press ticks. Whether a deck took it, a refused press not. */
    private sendKey(key: number, down: boolean, tick = down): boolean {
        const deck = this.deps.deck();
        if (!deck || (down && this.refused())) return false;
        this.deps.input.emit("keyChanged", { deckId: deck.deckId, key, pressed: down, atMs: this.now() });
        if (tick) this.deps.tick();
        return true;
    }

    private sendTurn(dial: number, delta: number): boolean {
        const deck = this.deps.deck();
        if (!deck) return false;
        this.deps.input.emit("dialRotated", { deckId: deck.deckId, dial, delta, atMs: this.now() });
        this.deps.tick();
        return true;
    }

    private sendDialPress(dial: number): boolean {
        const deck = this.deps.deck();
        if (!deck) return false;
        const atMs = this.now();
        this.deps.input.emit("dialPressed", { deckId: deck.deckId, dial, pressed: true, atMs });
        this.deps.input.emit("dialPressed", { deckId: deck.deckId, dial, pressed: false, atMs });
        this.deps.tick();
        return true;
    }

    /** Adds the turn of the finger now at x, y, and sends the whole ticks it made. */
    private turnDial(g: DialGesture, x: number, y: number): void {
        if (g.mode === null) {
            const dx = x - g.x;
            const dy = y - g.y;
            if (Math.hypot(dx, dy) <= LIVE_SLOP_PX) return;
            g.mode = Math.abs(dx) >= Math.abs(dy) ? "line" : "circle";
        }
        if (g.mode === "line") {
            g.rest += (x - g.lastX) / DIAL_TICK_PX;
            g.lastX = x;
        } else if (Math.hypot(x - g.centre.x, y - g.centre.y) < DIAL_CENTRE_PX) {
            g.lastAngle = null;
        } else {
            const angle = angleOf(g.centre, x, y);
            if (g.lastAngle !== null) g.rest += turnBetween(g.lastAngle, angle) / DIAL_TICK_DEG;
            g.lastAngle = angle;
        }
        const whole = Math.trunc(g.rest);
        if (whole === 0) return;
        g.rest -= whole;
        if (this.sendTurn(g.dial, whole)) g.turned = true;
    }

    /** The strip's pixel under the viewport point x, y of box, clamped to the strip. */
    private lcdPoint(box: LiveBox, x: number, y: number): { x: number; y: number } | null {
        const size = this.deps.deck()?.lcd;
        if (!size || box.width <= 0 || box.height <= 0) return null;
        const clamp = (v: number, max: number) => Math.min(Math.max(0, Math.round(v)), max - 1);
        return {
            x: clamp(((x - box.left) / box.width) * size.w, size.w),
            y: clamp(((y - box.top) / box.height) * size.h, size.h),
        };
    }

    private sendLcd(g: LcdGesture, x: number, y: number): boolean {
        const start = this.lcdPoint(g.box, g.x, g.y);
        const end = this.lcdPoint(g.box, x, y);
        if (!start || !end) return false;
        if (Math.hypot(x - g.x, y - g.y) > LIVE_SLOP_PX) return this.sendLcdEvent("drag", start.x, start.y, end.x, end.y);
        return this.sendLcdEvent(this.now() - g.at >= LIVE_HOLD_MS ? "long" : "short", start.x, start.y);
    }

    private sendLcdEvent(type: "short" | "long" | "drag", x: number, y: number, xEnd?: number, yEnd?: number): boolean {
        const deck = this.deps.deck();
        if (!deck) return false;
        const ev = type === "drag"
            ? { deckId: deck.deckId, type, x, y, xEnd, yEnd, atMs: this.now() }
            : { deckId: deck.deckId, type, x, y, atMs: this.now() };
        this.deps.input.emit("lcdTouched", ev);
        this.deps.tick();
        return true;
    }
}
