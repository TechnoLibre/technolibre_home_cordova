import { describe, it, expect, vi, beforeEach } from "vitest";

// vitest.config.ts aliases @capacitor/core to src/__mocks__, whose
// registerPlugin resolves each method against __setPluginMock.
import { __setPluginMock, __clearPluginMocks } from "../__mocks__/@capacitor/core";
import { EventBus } from "@odoo/owl";
import { Events } from "../constants/events";
import { t } from "../i18n";
import {
    DECK_SLEEP_KEY,
    ERROR_KEEP_AWAKE_NOT_STORED,
    LEGACY_DECK_LIT_KEY,
    NOTICE_KEEP_AWAKE_TURNED_ON,
    NOTICE_WAKE_OFF_AT_BOOT,
    NOTICE_WAKE_TURNED_OFF,
    applyDeckSleepChange,
    deckSleepEffects,
    needsBatteryExemption,
    planDeckSleepChange,
    restoreDeckSleepAtBoot,
    restoreDeckSleepSettings,
    storedDeckSleep,
    wakeOnKeyPressOf,
    type DeckSleepEffects,
    type DeckSleepMode,
    type DeckSleepSettings,
} from "../services/deckSleepCoupling";
import { streamDeckEventLog } from "../services/streamDeckEventLog";
import { translations as en } from "../i18n/en";
import { translations as fr } from "../i18n/fr";

const ON_OFF = [true, false];
const LIT_MODES: DeckSleepMode[] = ["lit", "media", "neo"];
const MODES: DeckSleepMode[] = ["off", "lit", "media", "neo"];

function settings(deckSleep: DeckSleepMode, keepAwake: boolean): DeckSleepSettings {
    return { deckSleep, keepAwake };
}

/** Effects that record each write and store keepAwake as asked. */
function recordingEffects(showOverLockScreen = false) {
    const calls: string[] = [];
    const effects: DeckSleepEffects = {
        setKeepAwake: vi.fn(async (enabled: boolean) => {
            calls.push(`keepAwake=${enabled}`);
            return { showOverLockScreen, keepAwake: enabled };
        }),
        setDeckSleep: vi.fn(async (mode: DeckSleepMode) => {
            calls.push(`deckSleep=${mode}`);
        }),
    };
    return { calls, effects };
}

function stubStorage(initial: Record<string, string> = {}): Map<string, string> {
    const store = new Map(Object.entries(initial));
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
    });
    return store;
}

describe("planDeckSleepChange", () => {
    it.each(LIT_MODES)("turns keepAwake on with the deck kept lit (%s), and says so", (mode) => {
        const plan = planDeckSleepChange(settings("off", false), { setting: "deckSleep", mode });
        expect(plan.next).toEqual(settings(mode, true));
        expect(plan.coupled).toEqual({ setting: "keepAwake", enabled: true });
        expect(plan.notice).toBe(NOTICE_KEEP_AWAKE_TURNED_ON);
    });

    it.each(LIT_MODES)("turns the deck kept lit (%s) off with keepAwake, and says so", (mode) => {
        const plan = planDeckSleepChange(settings(mode, true), { setting: "keepAwake", enabled: false });
        expect(plan.next).toEqual(settings("off", false));
        expect(plan.coupled).toEqual({ setting: "deckSleep", mode: "off" });
        expect(plan.notice).toBe(NOTICE_WAKE_TURNED_OFF);
    });

    it("leaves keepAwake alone when it is already on", () => {
        const plan = planDeckSleepChange(settings("lit", true), { setting: "deckSleep", mode: "media" });
        expect(plan.next).toEqual(settings("media", true));
        expect(plan.coupled).toBeNull();
        expect(plan.notice).toBeNull();
    });

    it("leaves the deck alone when it already goes dark", () => {
        const plan = planDeckSleepChange(settings("off", true), { setting: "keepAwake", enabled: false });
        expect(plan.next).toEqual(settings("off", false));
        expect(plan.coupled).toBeNull();
        expect(plan.notice).toBeNull();
    });

    it.each(ON_OFF)("the deck going dark keeps keepAwake=%s", (keepAwake) => {
        const plan = planDeckSleepChange(settings("media", keepAwake), { setting: "deckSleep", mode: "off" });
        expect(plan.next).toEqual(settings("off", keepAwake));
        expect(plan.coupled).toBeNull();
        expect(plan.notice).toBeNull();
    });

    it.each(MODES)("turning keepAwake on keeps the deck at %s", (mode) => {
        const plan = planDeckSleepChange(settings(mode, false), { setting: "keepAwake", enabled: true });
        expect(plan.next).toEqual(settings(mode, true));
        expect(plan.coupled).toBeNull();
        expect(plan.notice).toBeNull();
    });
});

describe("applyDeckSleepChange", () => {
    it("stores keepAwake on before the deck is kept lit", async () => {
        const { calls, effects } = recordingEffects(true);
        const r = await applyDeckSleepChange(settings("off", false), { setting: "deckSleep", mode: "media" }, effects);
        expect(calls).toEqual(["keepAwake=true", "deckSleep=media"]);
        expect(r.settings).toEqual(settings("media", true));
        expect(r.power).toEqual({ showOverLockScreen: true, keepAwake: true });
        expect(r.notice).toBe(NOTICE_KEEP_AWAKE_TURNED_ON);
        expect(r.coupledError).toBeNull();
    });

    it("lets the deck go dark before it stores keepAwake off", async () => {
        const { calls, effects } = recordingEffects();
        const r = await applyDeckSleepChange(settings("lit", true), { setting: "keepAwake", enabled: false }, effects);
        expect(calls).toEqual(["deckSleep=off", "keepAwake=false"]);
        expect(r.settings).toEqual(settings("off", false));
        expect(r.notice).toBe(NOTICE_WAKE_TURNED_OFF);
    });

    it("writes only the setting asked when nothing is coupled", async () => {
        const { calls, effects } = recordingEffects();
        const r = await applyDeckSleepChange(settings("lit", true), { setting: "deckSleep", mode: "off" }, effects);
        expect(calls).toEqual(["deckSleep=off"]);
        expect(r.settings).toEqual(settings("off", true));
        expect(r.power).toBeUndefined();
        expect(r.notice).toBeNull();
    });

    it("rejects when the setting asked is refused, its dependant already dark", async () => {
        const { calls, effects } = recordingEffects();
        effects.setKeepAwake = vi.fn().mockRejectedValue(new Error("refused"));
        await expect(applyDeckSleepChange(settings("media", true), {
            setting: "keepAwake", enabled: false,
        }, effects)).rejects.toThrow("refused");
        expect(calls).toEqual(["deckSleep=off"]);
    });

    it("leaves the deck dark when keepAwake is refused", async () => {
        const { effects } = recordingEffects();
        effects.setKeepAwake = vi.fn().mockRejectedValue(new Error("no plugin"));
        const r = await applyDeckSleepChange(settings("off", false), { setting: "deckSleep", mode: "lit" }, effects);
        expect(effects.setDeckSleep).not.toHaveBeenCalled();
        expect(r.settings).toEqual(settings("off", false));
        expect(r.notice).toBeNull();
        expect(r.coupledError).toContain("no plugin");
    });

    it("leaves the deck dark when the plugin stores keepAwake off", async () => {
        const { effects } = recordingEffects();
        effects.setKeepAwake = vi.fn().mockResolvedValue({ showOverLockScreen: false, keepAwake: false });
        const r = await applyDeckSleepChange(settings("off", false), { setting: "deckSleep", mode: "media" }, effects);
        expect(effects.setDeckSleep).not.toHaveBeenCalled();
        expect(r.settings).toEqual(settings("off", false));
        expect(r.power).toEqual({ showOverLockScreen: false, keepAwake: false });
        expect(r.notice).toBeNull();
        expect(r.coupledError).toBe(t(ERROR_KEEP_AWAKE_NOT_STORED));
    });
});

describe("restoreDeckSleepSettings", () => {
    it.each(MODES)("applies the deck at %s as stored when keepAwake is on", async (mode) => {
        const { calls, effects } = recordingEffects();
        const r = await restoreDeckSleepSettings(settings(mode, true), effects);
        expect(calls).toEqual([`deckSleep=${mode}`]);
        expect(r.settings).toEqual(settings(mode, true));
        expect(r.notice).toBeNull();
    });

    it("applies the deck dark, stored so with keepAwake off", async () => {
        const { calls, effects } = recordingEffects();
        const r = await restoreDeckSleepSettings(settings("off", false), effects);
        expect(calls).toEqual(["deckSleep=off"]);
        expect(r.settings).toEqual(settings("off", false));
        expect(r.notice).toBeNull();
    });

    it.each(LIT_MODES)("lets a deck stored %s without keepAwake go dark, and says so", async (mode) => {
        const { calls, effects } = recordingEffects();
        const r = await restoreDeckSleepSettings(settings(mode, false), effects);
        expect(calls).toEqual(["deckSleep=off"]);
        expect(effects.setKeepAwake).not.toHaveBeenCalled();
        expect(r.settings).toEqual(settings("off", false));
        expect(r.notice).toBe(NOTICE_WAKE_OFF_AT_BOOT);
        expect(r.coupledError).toBeNull();
    });
});

describe("storedDeckSleep", () => {
    it.each(MODES)("reads %s as stored", (mode) => {
        stubStorage({ [DECK_SLEEP_KEY]: mode });
        expect(storedDeckSleep()).toBe(mode);
    });

    it("reads the deck-lit choice stored before the modes as lit", () => {
        stubStorage({ [LEGACY_DECK_LIT_KEY]: "true" });
        expect(storedDeckSleep()).toBe("lit");
    });

    it("reads dark without a choice, or with one it does not know", () => {
        stubStorage({ [LEGACY_DECK_LIT_KEY]: "false" });
        expect(storedDeckSleep()).toBe("off");
        stubStorage({ [DECK_SLEEP_KEY]: "always", [LEGACY_DECK_LIT_KEY]: "true" });
        expect(storedDeckSleep()).toBe("off");
    });

    it("reads dark where storage is unavailable", () => {
        vi.stubGlobal("localStorage", { getItem: () => { throw new Error("denied"); } });
        expect(storedDeckSleep()).toBe("off");
    });
});

describe("wakeOnKeyPressOf", () => {
    it("arms the bring-forward for lit, and the screen wake for every mode but the two music ones", () => {
        expect(wakeOnKeyPressOf("off")).toEqual({ enabled: false, screenOff: true });
        expect(wakeOnKeyPressOf("lit")).toEqual({ enabled: true, screenOff: true });
        expect(wakeOnKeyPressOf("media")).toEqual({ enabled: false, screenOff: false });
        expect(wakeOnKeyPressOf("neo")).toEqual({ enabled: false, screenOff: false });
    });
});

describe("needsBatteryExemption", () => {
    // In deep Doze Android ignores the partial wake lock of an app it
    // does not exempt, once no foreground service holds it up: a deck
    // kept lit then stays lit with its keys dead.
    it.each(["lit", "media", "neo"] as const)("asks for it with the deck %s and the app not exempt", (mode) => {
        expect(needsBatteryExemption(mode, false)).toBe(true);
    });

    it.each(["lit", "media", "neo"] as const)("asks nothing with the deck %s and the app exempt or unknown", (mode) => {
        expect(needsBatteryExemption(mode, true)).toBe(false);
        expect(needsBatteryExemption(mode, null)).toBe(false);
    });

    it("asks nothing with the deck going dark", () => {
        expect(needsBatteryExemption("off", false)).toBe(false);
    });
});

describe("restoreDeckSleepAtBoot", () => {
    beforeEach(() => {
        __clearPluginMocks();
        streamDeckEventLog.clear();
    });

    it("applies the stored mode to the plugin and the controller, keepAwake on", async () => {
        stubStorage({ [DECK_SLEEP_KEY]: "media" });
        const wake = vi.fn().mockResolvedValue({ enabled: false });
        const set = vi.fn();
        __setPluginMock("StreamDeckPlugin", {
            getPowerOptions: vi.fn().mockResolvedValue({ showOverLockScreen: true, keepAwake: true }),
            setPowerOptions: set,
            setWakeOnKeyPress: wake,
        });
        const bus = new EventBus();
        const seen: unknown[] = [];
        bus.addEventListener(Events.STREAMDECK_KEEP_AWAKE, (e: any) => seen.push(e.detail));

        await restoreDeckSleepAtBoot(bus);

        expect(wake).toHaveBeenCalledWith({ enabled: false, screenOff: false });
        expect(set).not.toHaveBeenCalled();
        expect(seen).toEqual([{ mode: "media" }]);
        expect(streamDeckEventLog.getAll()).toEqual([]);
    });

    it.each(["en", "fr"] as const)(
        "lets a deck kept lit without keepAwake go dark, journals it once (%s)",
        async (lang) => {
            const store = stubStorage({ [LEGACY_DECK_LIT_KEY]: "true", app_lang: lang });
            const set = vi.fn();
            const wake = vi.fn().mockResolvedValue({ enabled: false });
            __setPluginMock("StreamDeckPlugin", {
                getPowerOptions: vi.fn().mockResolvedValue({ showOverLockScreen: false, keepAwake: false }),
                setPowerOptions: set,
                setWakeOnKeyPress: wake,
            });
            const bus = new EventBus();
            const seen: unknown[] = [];
            bus.addEventListener(Events.STREAMDECK_KEEP_AWAKE, (e: any) => seen.push(e.detail));

            const r = await restoreDeckSleepAtBoot(bus);

            expect(set).not.toHaveBeenCalled();
            expect(wake).toHaveBeenCalledWith({ enabled: false, screenOff: true });
            expect(store.get(DECK_SLEEP_KEY)).toBe("off");
            expect(store.has(LEGACY_DECK_LIT_KEY)).toBe(false);
            expect(seen).toEqual([{ mode: "off" }]);
            expect(r.settings).toEqual(settings("off", false));
            const lines = streamDeckEventLog.getAll().map((e) => e.text);
            expect(lines).toEqual([(lang === "en" ? en : fr)[NOTICE_WAKE_OFF_AT_BOOT]]);
        },
    );

    it("stores the deck dark where the plugin is missing", async () => {
        const store = stubStorage({ [DECK_SLEEP_KEY]: "lit" });
        const r = await restoreDeckSleepAtBoot();
        expect(store.get(DECK_SLEEP_KEY)).toBe("off");
        expect(r.settings.deckSleep).toBe("off");
        expect(streamDeckEventLog.getAll()).toHaveLength(1);
    });

    it("journals nothing when the stored pair is coupled", async () => {
        stubStorage({ [DECK_SLEEP_KEY]: "off" });
        await restoreDeckSleepAtBoot();
        expect(streamDeckEventLog.getAll()).toEqual([]);
    });
});

describe("deckSleepEffects", () => {
    beforeEach(() => {
        __clearPluginMocks();
    });

    it("stores keepAwake through setPowerOptions and announces both options", async () => {
        const set = vi.fn().mockResolvedValue({ showOverLockScreen: true, keepAwake: true });
        __setPluginMock("StreamDeckPlugin", { setPowerOptions: set });
        const bus = new EventBus();
        const seen: unknown[] = [];
        bus.addEventListener(Events.STREAMDECK_POWER_OPTIONS, (e: any) => seen.push(e.detail));

        const p = await deckSleepEffects(bus).setKeepAwake(true);

        expect(set).toHaveBeenCalledWith({ keepAwake: true });
        expect(p).toEqual({ showOverLockScreen: true, keepAwake: true });
        expect(seen).toEqual([{ showOverLockScreen: true, keepAwake: true }]);
    });

    it("stores the mode, tells the controller and arms the plugin", async () => {
        const store = stubStorage({ [LEGACY_DECK_LIT_KEY]: "true" });
        const wake = vi.fn().mockResolvedValue({ enabled: false });
        __setPluginMock("StreamDeckPlugin", { setWakeOnKeyPress: wake });
        const bus = new EventBus();
        const seen: unknown[] = [];
        bus.addEventListener(Events.STREAMDECK_KEEP_AWAKE, (e: any) => seen.push(e.detail));

        await deckSleepEffects(bus).setDeckSleep("media");

        expect(store.get(DECK_SLEEP_KEY)).toBe("media");
        expect(store.has(LEGACY_DECK_LIT_KEY)).toBe(false);
        expect(seen).toEqual([{ mode: "media" }]);
        expect(wake).toHaveBeenCalledWith({ enabled: false, screenOff: false });
        expect(storedDeckSleep()).toBe("media");
    });

    it("stores the mode even where the plugin is missing", async () => {
        const store = stubStorage();
        await deckSleepEffects().setDeckSleep("lit");
        expect(store.get(DECK_SLEEP_KEY)).toBe("lit");
        expect(storedDeckSleep()).toBe("lit");
    });
});
