import { Events } from "../../constants/events";
import type { NeoLedsConfig } from "../../plugins/streamDeckPlugin";
import type { PlayerSnapshot } from "../media/mediaPlayerService";
import { actionBackground } from "./deckKeyFaces";

/**
 * The two touch point LEDs of the Stream Deck Neo, the left one beside
 * the previous track, the right one beside the next: the settings the
 * user picks on the LED settings page (stored in localStorage under
 * NEO_LEDS_KEY, announced on the bus as STREAMDECK_NEO_LEDS), which side
 * is usable from the player's state, and the config the plugin writes
 * (StreamDeckPlugin.setNeoLeds).
 *
 * At rest a LED glows at NEO_LED_IDLE_PERCENT of its colour: always, only
 * while its action is usable, or never (idle). The colour is the music
 * keys' own on the deck (action) or white. A press of its action flashes
 * it NEO_LED_FLASH_RGB, pure white, at full brightness for
 * NEO_LED_FLASH_MS (flash), so the flash shows over the glow whatever the
 * colour. brightness caps every other colour on the LEDs, never the
 * flash.
 *
 * While music plays in the app's player, music other than "off" colours
 * both LEDs from the sound in place of their glow, a flash still showing
 * over it (natively, MusicLeds): "spectrum" one colour from the balance
 * of bass and treble, as bright as the sound is loud; "split" the bass on
 * the left, the treble on the right; "pulse" a flash on each bass hit;
 * "level" the LEDs' colour, as bright as the sound is loud. sensitivity
 * (0 to 100) makes a quiet passage light more. offset (0 to
 * NEO_LED_OFFSET_MAX ms, by NEO_LED_OFFSET_STEP) is how long after the
 * player hands its audio over the light follows it: lower when the light
 * comes after the sound, higher when it comes before.
 */

/** When a LED glows at rest: never, always, or while its action is usable. */
export type NeoLedIdle = "off" | "always" | "usable";
/** The LEDs' colour: the music keys' own, or white. */
export type NeoLedColour = "action" | "white";
/** How the music playing colours the LEDs; "off" leaves them their glow. */
export type NeoLedMusic = "off" | "spectrum" | "split" | "pulse" | "level";

export interface NeoLedSettings {
    /** false keeps both LEDs off. */
    enabled: boolean;
    idle: NeoLedIdle;
    colour: NeoLedColour;
    /** A press of a LED's action flashes it. */
    flash: boolean;
    /** NEO_LED_BRIGHTNESS_MIN to 100: the cap of every colour on the LEDs but the flash. */
    brightness: number;
    music: NeoLedMusic;
    /** 0 to 100: how much a quiet passage lights the LEDs. */
    sensitivity: number;
    /** 0 to NEO_LED_OFFSET_MAX ms, a multiple of NEO_LED_OFFSET_STEP: the light/sound offset. */
    offset: number;
}

export const NEO_LED_DEFAULTS: Readonly<NeoLedSettings> = {
    enabled: true,
    idle: "usable",
    colour: "action",
    flash: true,
    brightness: 100,
    music: "spectrum",
    sensitivity: 50,
    offset: 150,
};

/** localStorage key of the settings, as JSON. */
export const NEO_LEDS_KEY = "streamdeck.neoLeds";
/** How long a press flashes its LED. */
export const NEO_LED_FLASH_MS = 300;
/** The colour of a flash, whatever the chosen colour: pure white. */
export const NEO_LED_FLASH_RGB = 0xffffff;
/** The share of its colour a LED glows at rest. */
export const NEO_LED_IDLE_PERCENT = 30;
/** The lowest brightness the settings keep: a lower one hides the LEDs. */
export const NEO_LED_BRIGHTNESS_MIN = 10;
/** The largest light/sound offset, in ms (PlaybackLevels.MAX_OFFSET_MS). */
export const NEO_LED_OFFSET_MAX = 400;
/** The step of the light/sound offset, in ms. */
export const NEO_LED_OFFSET_STEP = 25;

const IDLES: readonly NeoLedIdle[] = ["off", "always", "usable"];
const COLOURS: readonly NeoLedColour[] = ["action", "white"];
/** The music choices, in the order the settings page lists them. */
export const NEO_LED_MUSICS: readonly NeoLedMusic[] = ["off", "spectrum", "split", "pulse", "level"];

/** Reads a stored value: v when ok says it fits, the default otherwise. */
function pick<T>(v: unknown, ok: (v: unknown) => v is T, fallback: T): T {
    return ok(v) ? v : fallback;
}

const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isIdle = (v: unknown): v is NeoLedIdle => typeof v === "string" && (IDLES as readonly string[]).includes(v);
const isColour = (v: unknown): v is NeoLedColour => typeof v === "string" && (COLOURS as readonly string[]).includes(v);
const isMusic = (v: unknown): v is NeoLedMusic => typeof v === "string" && (NEO_LED_MUSICS as readonly string[]).includes(v);

/** sensitivity clamped to 0..100 and rounded; the default for a non-number. */
export function clampNeoLedSensitivity(v: unknown): number {
    if (typeof v !== "number" || !Number.isFinite(v)) return NEO_LED_DEFAULTS.sensitivity;
    return Math.max(0, Math.min(100, Math.round(v)));
}

/** brightness clamped to NEO_LED_BRIGHTNESS_MIN..100 and rounded; the default for a non-number. */
export function clampNeoLedBrightness(v: unknown): number {
    if (typeof v !== "number" || !Number.isFinite(v)) return NEO_LED_DEFAULTS.brightness;
    return Math.max(NEO_LED_BRIGHTNESS_MIN, Math.min(100, Math.round(v)));
}

/** offset rounded to a multiple of NEO_LED_OFFSET_STEP within 0..NEO_LED_OFFSET_MAX; the default for a non-number. */
export function clampNeoLedOffset(v: unknown): number {
    if (typeof v !== "number" || !Number.isFinite(v)) return NEO_LED_DEFAULTS.offset;
    const stepped = Math.round(v / NEO_LED_OFFSET_STEP) * NEO_LED_OFFSET_STEP;
    return Math.max(0, Math.min(NEO_LED_OFFSET_MAX, stepped));
}

/** The settings as stored, each field it does not know read as its
 *  default; the defaults where storage is unavailable. */
export function storedNeoLedSettings(): NeoLedSettings {
    let raw: Record<string, unknown> = {};
    try {
        const text = localStorage.getItem(NEO_LEDS_KEY);
        const parsed: unknown = text === null ? {} : JSON.parse(text);
        if (parsed !== null && typeof parsed === "object") raw = parsed as Record<string, unknown>;
    } catch {
        raw = {};
    }
    return {
        enabled: pick(raw.enabled, isBool, NEO_LED_DEFAULTS.enabled),
        idle: pick(raw.idle, isIdle, NEO_LED_DEFAULTS.idle),
        colour: pick(raw.colour, isColour, NEO_LED_DEFAULTS.colour),
        flash: pick(raw.flash, isBool, NEO_LED_DEFAULTS.flash),
        brightness: raw.brightness === undefined ? NEO_LED_DEFAULTS.brightness : clampNeoLedBrightness(raw.brightness),
        music: pick(raw.music, isMusic, NEO_LED_DEFAULTS.music),
        sensitivity: raw.sensitivity === undefined ? NEO_LED_DEFAULTS.sensitivity : clampNeoLedSensitivity(raw.sensitivity),
        offset: clampNeoLedOffset(raw.offset),
    };
}

/** Stores settings and announces them on bus (STREAMDECK_NEO_LEDS); a
 *  storage refusal leaves them in force for this run only. */
export function storeNeoLedSettings(
    settings: NeoLedSettings,
    bus?: { trigger(name: string, payload: Record<string, unknown>): void },
): void {
    try {
        localStorage.setItem(NEO_LEDS_KEY, JSON.stringify(settings));
    } catch { /* storage unavailable: in force for this run only */ }
    bus?.trigger(Events.STREAMDECK_NEO_LEDS, { settings });
}

/**
 * Whether each touch point's action is usable now: [previous, next]. A
 * live queue moves back past its first track and on before its last; with
 * repeat all, or shuffle over more than one track, both ways always lead
 * somewhere. Nothing live, neither is.
 */
export function neoLedUsable(snap: PlayerSnapshot | null): [boolean, boolean] {
    if (!snap || snap.phase !== "live" || snap.count <= 0) return [false, false];
    if (snap.repeat === "all" || (snap.shuffle && snap.count > 1)) return [true, true];
    return [snap.index > 0, snap.index < snap.count - 1];
}

/** rgb with each channel at percent, rounded. */
function dim(rgb: number, percent: number): number {
    const ch = (shift: number) => Math.round((((rgb >> shift) & 0xff) * percent) / 100);
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** The colour of each LED for colour: the music keys' own, or white. */
function coloursOf(colour: NeoLedColour): [number, number] {
    if (colour === "white") return [0xffffff, 0xffffff];
    const hex = (a: "media_previous" | "media_next") => parseInt(actionBackground(a).slice(1), 16);
    return [hex("media_previous"), hex("media_next")];
}

/**
 * The plugin config for settings, usable ([previous, next], neoLedUsable)
 * and shown (the deck lit and its LEDs wanted); hidden or turned off, the
 * LEDs show nothing. Without the flash, a flash shows the colour at rest
 * and the plugin's own flash lasts 0 ms. glow and glowWhenUsable let the
 * plugin glow from the queue it reads itself while the page is suspended:
 * the glow of each side, shown only on a usable side when the glow is
 * « lit when usable ».
 */
export function neoLedsConfig(
    settings: NeoLedSettings,
    usable: readonly [boolean, boolean],
    shown: boolean,
): NeoLedsConfig {
    const full = coloursOf(settings.colour);
    const glows = (i: 0 | 1) => settings.idle === "always" || (settings.idle === "usable" && usable[i]);
    const idle: [number, number] = [
        glows(0) ? dim(full[0], NEO_LED_IDLE_PERCENT) : 0,
        glows(1) ? dim(full[1], NEO_LED_IDLE_PERCENT) : 0,
    ];
    return {
        shown: shown && settings.enabled,
        idle,
        flash: settings.flash ? [NEO_LED_FLASH_RGB, NEO_LED_FLASH_RGB] : idle,
        flashMs: settings.flash ? NEO_LED_FLASH_MS : 0,
        brightness: settings.brightness,
        music: settings.music,
        sensitivity: settings.sensitivity,
        colours: full,
        glow: [dim(full[0], NEO_LED_IDLE_PERCENT), dim(full[1], NEO_LED_IDLE_PERCENT)],
        glowWhenUsable: settings.idle === "usable",
        offsetMs: settings.offset,
    };
}
