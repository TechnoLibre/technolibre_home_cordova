/**
 * The Neo touch point LEDs as the app asks for them: the stored settings,
 * which side is usable from the player's state, and the config sent to
 * the plugin.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Events } from "../constants/events";
import { emptySnapshot, type PlayerSnapshot } from "../services/media/mediaPlayerService";
import { actionBackground } from "../services/streamdeck/deckKeyFaces";
import {
    clampNeoLedOffset,
    NEO_LED_DEFAULTS,
    NEO_LED_FLASH_MS,
    NEO_LED_IDLE_PERCENT,
    NEO_LED_OFFSET_MAX,
    NEO_LED_OFFSET_STEP,
    NEO_LEDS_KEY,
    neoLedUsable,
    neoLedsConfig,
    storeNeoLedSettings,
    storedNeoLedSettings,
    type NeoLedSettings,
} from "../services/streamdeck/neoLeds";

function stubStorage(initial: Record<string, string> = {}): Map<string, string> {
    const store = new Map(Object.entries(initial));
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
    });
    return store;
}

function snap(over: Partial<PlayerSnapshot> = {}): PlayerSnapshot {
    return { ...emptySnapshot(1000), phase: "live", count: 3, index: 1, ...over };
}

const hex = (s: string) => parseInt(s.slice(1), 16);
const PINK = hex(actionBackground("media_previous"));

/** colour with each channel at percent, rounded as the plugin rounds. */
function dim(rgb: number, percent: number): number {
    const ch = (shift: number) => Math.round((((rgb >> shift) & 0xff) * percent) / 100);
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("Neo LED settings", () => {
    it("default to lit when usable, in the music keys' colour, flashing, at full brightness, the spectrum with the music", () => {
        stubStorage();
        expect(storedNeoLedSettings()).toEqual(NEO_LED_DEFAULTS);
        expect(NEO_LED_DEFAULTS).toEqual({
            enabled: true, idle: "usable", colour: "action", flash: true, brightness: 100,
            music: "spectrum", sensitivity: 50, offset: 150,
        });
    });

    it("read back what was stored, and announce it on the bus", () => {
        const store = stubStorage();
        const bus = { trigger: vi.fn() };
        const next: NeoLedSettings = {
            enabled: false, idle: "always", colour: "white", flash: false, brightness: 40, music: "pulse", sensitivity: 80,
            offset: 75,
        };
        storeNeoLedSettings(next, bus);
        expect(JSON.parse(store.get(NEO_LEDS_KEY)!)).toEqual(next);
        expect(storedNeoLedSettings()).toEqual(next);
        expect(bus.trigger).toHaveBeenCalledWith(Events.STREAMDECK_NEO_LEDS, { settings: next });
    });

    it("replace each field it does not know by its default, and clamp the brightness and the sensitivity", () => {
        stubStorage({ [NEO_LEDS_KEY]: JSON.stringify({ music: "disco", sensitivity: 140 }) });
        expect(storedNeoLedSettings().music).toBe("spectrum");
        expect(storedNeoLedSettings().sensitivity).toBe(100);
        stubStorage({ [NEO_LEDS_KEY]: JSON.stringify({ music: "off", sensitivity: -3 }) });
        expect(storedNeoLedSettings().music).toBe("off");
        expect(storedNeoLedSettings().sensitivity).toBe(0);
        stubStorage({ [NEO_LEDS_KEY]: JSON.stringify({ enabled: "yes", idle: "sometimes", colour: "white", flash: false, brightness: 500 }) });
        expect(storedNeoLedSettings()).toEqual({ ...NEO_LED_DEFAULTS, colour: "white", flash: false, brightness: 100 });
        stubStorage({ [NEO_LEDS_KEY]: JSON.stringify({ brightness: 1 }) });
        expect(storedNeoLedSettings().brightness).toBe(10);
        stubStorage({ [NEO_LEDS_KEY]: "not json" });
        expect(storedNeoLedSettings()).toEqual(NEO_LED_DEFAULTS);
    });

    it("read the light/sound offset in steps of 25 ms, from 0 to 400 ms", () => {
        stubStorage({ [NEO_LEDS_KEY]: JSON.stringify({ offset: 110 }) });
        expect(storedNeoLedSettings().offset).toBe(100);
        stubStorage({ [NEO_LEDS_KEY]: JSON.stringify({ offset: 1000 }) });
        expect(storedNeoLedSettings().offset).toBe(NEO_LED_OFFSET_MAX);
        stubStorage({ [NEO_LEDS_KEY]: JSON.stringify({ offset: -40 }) });
        expect(storedNeoLedSettings().offset).toBe(0);
        stubStorage({ [NEO_LEDS_KEY]: JSON.stringify({ offset: "late" }) });
        expect(storedNeoLedSettings().offset).toBe(150);
        expect(clampNeoLedOffset(237)).toBe(225);
        expect(clampNeoLedOffset(238)).toBe(250);
        expect(NEO_LED_OFFSET_MAX).toBe(400);
        expect(NEO_LED_OFFSET_STEP).toBe(25);
    });

    it("are the defaults where storage is unavailable", () => {
        vi.stubGlobal("localStorage", { getItem: () => { throw new Error("denied"); } });
        expect(storedNeoLedSettings()).toEqual(NEO_LED_DEFAULTS);
    });
});

describe("neoLedUsable", () => {
    it("a live queue: previous past the first track, next before the last", () => {
        expect(neoLedUsable(snap({ index: 0 }))).toEqual([false, true]);
        expect(neoLedUsable(snap({ index: 1 }))).toEqual([true, true]);
        expect(neoLedUsable(snap({ index: 2 }))).toEqual([true, false]);
    });

    it("repeat all, or shuffle over several tracks, makes both usable", () => {
        expect(neoLedUsable(snap({ index: 0, repeat: "all" }))).toEqual([true, true]);
        expect(neoLedUsable(snap({ index: 2, shuffle: true }))).toEqual([true, true]);
        expect(neoLedUsable(snap({ index: 0, count: 1, shuffle: true }))).toEqual([false, false]);
    });

    it("nothing live, nothing usable", () => {
        expect(neoLedUsable(snap({ phase: "restored" }))).toEqual([false, false]);
        expect(neoLedUsable(emptySnapshot(0))).toEqual([false, false]);
        expect(neoLedUsable(null)).toEqual([false, false]);
    });
});

describe("neoLedsConfig", () => {
    it("lit when usable: a usable side glows dimmed in the action colour, its flash pure white", () => {
        const cfg = neoLedsConfig(NEO_LED_DEFAULTS, [false, true], true);
        expect(cfg).toEqual({
            shown: true,
            idle: [0, dim(PINK, NEO_LED_IDLE_PERCENT)],
            flash: [0xffffff, 0xffffff],
            flashMs: NEO_LED_FLASH_MS,
            brightness: 100,
            music: "spectrum",
            sensitivity: 50,
            colours: [PINK, PINK],
            glow: [dim(PINK, NEO_LED_IDLE_PERCENT), dim(PINK, NEO_LED_IDLE_PERCENT)],
            glowWhenUsable: true,
            offsetMs: 150,
        });
    });

    it("the glow the plugin shows from the queue it reads follows the usable sides only when lit when usable", () => {
        expect(neoLedsConfig({ ...NEO_LED_DEFAULTS, idle: "always" }, [false, false], true).glowWhenUsable).toBe(false);
        expect(neoLedsConfig({ ...NEO_LED_DEFAULTS, idle: "off" }, [true, true], true).glowWhenUsable).toBe(false);
        const white = neoLedsConfig({ ...NEO_LED_DEFAULTS, colour: "white" }, [false, false], true);
        expect(white.glow).toEqual([dim(0xffffff, NEO_LED_IDLE_PERCENT), dim(0xffffff, NEO_LED_IDLE_PERCENT)]);
    });

    it("always lit, in white, glows on both sides", () => {
        const cfg = neoLedsConfig({ ...NEO_LED_DEFAULTS, idle: "always", colour: "white" }, [false, false], true);
        const glow = dim(0xffffff, NEO_LED_IDLE_PERCENT);
        expect(cfg.idle).toEqual([glow, glow]);
        expect(cfg.flash).toEqual([0xffffff, 0xffffff]);
    });

    it("the flash is pure white whatever the colour and the maximum brightness, which cap the rest", () => {
        const cfg = neoLedsConfig({ ...NEO_LED_DEFAULTS, idle: "always", brightness: 10 }, [true, true], true);
        expect(cfg.flash).toEqual([0xffffff, 0xffffff]);
        expect(cfg.idle).toEqual([dim(PINK, NEO_LED_IDLE_PERCENT), dim(PINK, NEO_LED_IDLE_PERCENT)]);
        expect(cfg.brightness).toBe(10);
    });

    it("off at rest shows only the flashes, and no flash shows nothing on a press", () => {
        expect(neoLedsConfig({ ...NEO_LED_DEFAULTS, idle: "off" }, [true, true], true).idle).toEqual([0, 0]);
        const cfg = neoLedsConfig({ ...NEO_LED_DEFAULTS, flash: false }, [true, false], true);
        expect(cfg.flash).toEqual(cfg.idle);
        // The plugin's own flash, on a press it runs, lasts nothing.
        expect(cfg.flashMs).toBe(0);
    });

    it("hidden, or turned off, the LEDs show nothing", () => {
        expect(neoLedsConfig(NEO_LED_DEFAULTS, [true, true], false).shown).toBe(false);
        expect(neoLedsConfig({ ...NEO_LED_DEFAULTS, enabled: false }, [true, true], true).shown).toBe(false);
    });

    it("carries the brightness, the music and its sensitivity", () => {
        const cfg = neoLedsConfig({ ...NEO_LED_DEFAULTS, brightness: 30, music: "split", sensitivity: 70 }, [true, true], true);
        expect(cfg.brightness).toBe(30);
        expect(cfg.music).toBe("split");
        expect(cfg.sensitivity).toBe(70);
    });

    it("carries the light/sound offset", () => {
        expect(neoLedsConfig({ ...NEO_LED_DEFAULTS, offset: 325 }, [true, true], true).offsetMs).toBe(325);
    });

    it("the colours LEVEL scales follow the colour setting", () => {
        expect(neoLedsConfig({ ...NEO_LED_DEFAULTS, colour: "white" }, [true, true], true).colours).toEqual([0xffffff, 0xffffff]);
    });
});
