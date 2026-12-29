import type { EventBus } from "@odoo/owl";
import { Events } from "../constants/events";
import { StreamDeckPlugin, DeckPowerOptions } from "../plugins/streamDeckPlugin";
import { loadDeckPowerOptions, setDeckPowerOption } from "./streamDeckPowerOptions";
import { streamDeckEventLog } from "./streamDeckEventLog";
import { t } from "../i18n";

/**
 * Couples two settings of Options › Sleep:
 *  - deckSleep — what the Stream Deck does while the phone sleeps: "off"
 *    goes dark with the screen, "lit" stays lit with every key working,
 *    "media" stays lit for the music only, "neo" as "media" with the
 *    Neo's touch point lights kept on (the controller's faces, presses
 *    and lights, and the plugin's wake-on-key-press, follow it);
 *  - keepAwake — the Stream Deck power option (wake lock and USB
 *    heartbeat) without which the bus may suspend with the screen off,
 *    so the deck goes dark and a press reaches nothing.
 * A deck kept lit ("lit", "media" or "neo") depends on keepAwake: choosing one
 * turns keepAwake on, turning keepAwake off lets the deck go dark. The
 * other directions change one setting only. deckSleep is never stored
 * lit while keepAwake is off.
 */

/** What the Stream Deck does while the phone sleeps. */
export type DeckSleepMode = "off" | "lit" | "media" | "neo";

const MODES: readonly DeckSleepMode[] = ["off", "lit", "media", "neo"];

/** Whether mode keeps the deck lit for the music only, the phone asleep:
 *  "media", or "neo" with the Neo's lights on. */
export function isMusicSleep(mode: DeckSleepMode): boolean {
    return mode === "media" || mode === "neo";
}

/** localStorage key of deckSleep; StreamDeckController reads it at boot. */
export const DECK_SLEEP_KEY = "options.keepAwake.deckSleep";
/** localStorage key of the deck-lit choice stored before the modes:
 *  "true" reads as "lit", and the first write of deckSleep removes it. */
export const LEGACY_DECK_LIT_KEY = "options.keepAwake.deckEnabled";

/** i18n key of the line telling why keepAwake was turned on. */
export const NOTICE_KEEP_AWAKE_TURNED_ON = "sleep.keep_awake_turned_on";
/** i18n key of the line telling why the deck went back to dark. */
export const NOTICE_WAKE_TURNED_OFF = "streamdeck.wake_turned_off";
/** i18n key of the line telling that keepAwake stayed off, and the deck
 *  dark with it. */
export const ERROR_KEEP_AWAKE_NOT_STORED = "sleep.keep_awake_not_stored";
/** i18n key of the Stream Deck journal line telling that app start let
 *  the deck go dark because keepAwake is off. */
export const NOTICE_WAKE_OFF_AT_BOOT = "streamdeck.event_wake_off_at_boot";

export interface DeckSleepSettings {
    deckSleep: DeckSleepMode;
    keepAwake: boolean;
}

export type DeckSleepChange =
    | { setting: "deckSleep"; mode: DeckSleepMode }
    | { setting: "keepAwake"; enabled: boolean };

export interface DeckSleepPlan {
    /** Both settings once the change and its coupled change are applied. */
    next: DeckSleepSettings;
    /** The change the asked one drags along, or null when it drags none. */
    coupled: DeckSleepChange | null;
    /** i18n key of the line that says why the other setting moved, or null. */
    notice: string | null;
}

/** Pure rule: what changing one setting does to both. */
export function planDeckSleepChange(
    current: DeckSleepSettings,
    change: DeckSleepChange,
): DeckSleepPlan {
    if (change.setting === "deckSleep") {
        const next = { ...current, deckSleep: change.mode };
        if (change.mode !== "off" && !current.keepAwake) {
            return {
                next: { ...next, keepAwake: true },
                coupled: { setting: "keepAwake", enabled: true },
                notice: NOTICE_KEEP_AWAKE_TURNED_ON,
            };
        }
        return { next, coupled: null, notice: null };
    }
    const next = { ...current, keepAwake: change.enabled };
    if (!change.enabled && current.deckSleep !== "off") {
        return {
            next: { ...next, deckSleep: "off" },
            coupled: { setting: "deckSleep", mode: "off" },
            notice: NOTICE_WAKE_TURNED_OFF,
        };
    }
    return { next, coupled: null, notice: null };
}

/** The writes behind each setting, injected so the rule runs without a device. */
export interface DeckSleepEffects {
    /** Stores keepAwake; resolves with both power options as now stored. */
    setKeepAwake(enabled: boolean): Promise<DeckPowerOptions>;
    /** Stores deckSleep and applies it. */
    setDeckSleep(mode: DeckSleepMode): Promise<void>;
}

export interface DeckSleepOutcome {
    /** Both settings as written. */
    settings: DeckSleepSettings;
    /** Both power options as stored, when keepAwake was written. */
    power?: DeckPowerOptions;
    /** i18n key of the line to show, set only when both writes took. */
    notice: string | null;
    /** Why the coupled write did not take, the change asked then left
     *  unwritten; null otherwise. */
    coupledError: string | null;
}

/**
 * Writes the coupled change first, then the change asked: keepAwake is
 * stored on before the deck is kept lit, and the deck goes dark before
 * keepAwake goes off, so no failure leaves the deck kept lit without
 * keepAwake. A coupled write that is refused, or that the plugin
 * stores otherwise than asked, stops there: the change asked is not
 * written and coupledError says why. A refused change asked rejects.
 */
export async function applyDeckSleepChange(
    current: DeckSleepSettings,
    change: DeckSleepChange,
    effects: DeckSleepEffects,
): Promise<DeckSleepOutcome> {
    const plan = planDeckSleepChange(current, change);
    const out: DeckSleepOutcome = {
        settings: { ...current },
        notice: null,
        coupledError: null,
    };
    if (plan.coupled) {
        try {
            await write(plan.coupled, effects, out);
        } catch (e) {
            out.coupledError = e instanceof Error ? e.message : String(e);
            return out;
        }
        if (!took(plan.coupled, out.settings)) {
            out.coupledError = t(ERROR_KEEP_AWAKE_NOT_STORED);
            return out;
        }
    }
    await write(change, effects, out);
    out.notice = plan.notice;
    return out;
}

/** Whether settings hold what change asked. */
function took(change: DeckSleepChange, settings: DeckSleepSettings): boolean {
    return change.setting === "keepAwake"
        ? settings.keepAwake === change.enabled
        : settings.deckSleep === change.mode;
}

async function write(
    change: DeckSleepChange,
    effects: DeckSleepEffects,
    out: DeckSleepOutcome,
): Promise<void> {
    if (change.setting === "keepAwake") {
        out.power = await effects.setKeepAwake(change.enabled);
        out.settings.keepAwake = out.power.keepAwake;
    } else {
        await effects.setDeckSleep(change.mode);
        out.settings.deckSleep = change.mode;
    }
}

/** Whether value is a DeckSleepMode. */
export function isDeckSleepMode(value: unknown): value is DeckSleepMode {
    return typeof value === "string" && (MODES as readonly string[]).includes(value);
}

/** deckSleep as stored: DECK_SLEEP_KEY, else the deck-lit choice stored
 *  before the modes (LEGACY_DECK_LIT_KEY "true" is "lit"); "off" without
 *  either, for a value it does not know, and where storage is
 *  unavailable. */
export function storedDeckSleep(): DeckSleepMode {
    try {
        const stored = localStorage.getItem(DECK_SLEEP_KEY);
        if (stored !== null) return isDeckSleepMode(stored) ? stored : "off";
        return localStorage.getItem(LEGACY_DECK_LIT_KEY) === "true" ? "lit" : "off";
    } catch {
        return "off";
    }
}

/**
 * Brings the stored settings back into force: the plugin's
 * wake-on-key-press is a static that starts again with every process, so
 * it is armed again as stored. A deck stored kept lit with keepAwake off
 * breaks the coupling, and is repaired by storing deckSleep "off":
 * keepAwake costs battery and goes on only from a change the user asks,
 * never from this repair. Resolves with both settings as left, and with
 * NOTICE_WAKE_OFF_AT_BOOT as notice when the repair ran.
 */
export async function restoreDeckSleepSettings(
    stored: DeckSleepSettings,
    effects: DeckSleepEffects,
): Promise<DeckSleepOutcome> {
    const broken = stored.deckSleep !== "off" && !stored.keepAwake;
    const deckSleep: DeckSleepMode = broken ? "off" : stored.deckSleep;
    await effects.setDeckSleep(deckSleep);
    return {
        settings: { ...stored, deckSleep },
        notice: broken ? NOTICE_WAKE_OFF_AT_BOOT : null,
        coupledError: null,
    };
}

/**
 * restoreDeckSleepSettings on the stored values and the device writes,
 * run once at app start: no Options section has to be opened for the
 * settings to apply. Announces the result on `bus` like any change, and
 * writes the repair's notice, if any, as one Stream Deck journal line.
 */
export async function restoreDeckSleepAtBoot(bus?: EventBus): Promise<DeckSleepOutcome> {
    const power = await loadDeckPowerOptions();
    const r = await restoreDeckSleepSettings(
        { deckSleep: storedDeckSleep(), keepAwake: power.keepAwake },
        deckSleepEffects(bus),
    );
    if (r.notice) streamDeckEventLog.add(t(r.notice));
    return r;
}

/**
 * Whether Options › Sleep asks for Android's battery optimization
 * exemption: the deck kept lit (any mode but "off") and the app known
 * not to be exempt; null (unknown, web preview) asks nothing. In deep
 * Doze Android ignores the partial wake lock of keepAwake for an app it
 * does not exempt, as soon as no foreground service of the app runs
 * (the player's stays in the foreground while it plays): the deck then
 * stays lit, its keys and the USB heartbeat stopped with the processor.
 */
export function needsBatteryExemption(mode: DeckSleepMode, exempt: boolean | null): boolean {
    return mode !== "off" && exempt === false;
}

/**
 * The plugin's wake-on-key-press for mode: a press brings the paused app
 * forward over a lit screen only with the deck lit with every key
 * ("lit"), and a press with the screen off may turn it on (with the
 * showOverLockScreen power option) in every mode but the music ones
 * ("media", "neo"), where the phone stays asleep while the deck plays
 * music.
 */
export function wakeOnKeyPressOf(mode: DeckSleepMode): { enabled: boolean; screenOff: boolean } {
    return { enabled: mode === "lit", screenOff: !isMusicSleep(mode) };
}

/**
 * Applies mode without storing it: the controller hears it on
 * STREAMDECK_KEEP_AWAKE ({ mode }), the plugin arms or disarms the wake
 * path (wakeOnKeyPressOf). A missing plugin (web preview) is only
 * logged, so the controller still honours the setting. Never rejects.
 */
export async function applyDeckSleep(
    bus: EventBus | undefined,
    mode: DeckSleepMode,
): Promise<void> {
    bus?.trigger(Events.STREAMDECK_KEEP_AWAKE, { mode });
    try {
        await StreamDeckPlugin.setWakeOnKeyPress(wakeOnKeyPressOf(mode));
    } catch (e) {
        console.warn("[deck-sleep] setWakeOnKeyPress:", e);
    }
}

/**
 * The device writes. Each one announces its result on `bus`, so the
 * section that did not ask still shows the coupled state:
 * STREAMDECK_POWER_OPTIONS carries both power options,
 * STREAMDECK_KEEP_AWAKE carries deckSleep as { mode }.
 */
export function deckSleepEffects(bus?: EventBus): DeckSleepEffects {
    return {
        async setKeepAwake(enabled) {
            const power = await setDeckPowerOption("keepAwake", enabled);
            bus?.trigger(Events.STREAMDECK_POWER_OPTIONS, power);
            return power;
        },
        async setDeckSleep(mode) {
            try {
                localStorage.setItem(DECK_SLEEP_KEY, mode);
                localStorage.removeItem(LEGACY_DECK_LIT_KEY);
            } catch { /* storage unavailable: applied for this run only */ }
            await applyDeckSleep(bus, mode);
        },
    };
}
