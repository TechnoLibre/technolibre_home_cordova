import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

// vitest.config.ts aliases @capacitor/core to src/__mocks__, whose
// registerPlugin resolves each method against __setPluginMock.
import { __setPluginMock, __clearPluginMocks } from "../__mocks__/@capacitor/core";
import { EventBus } from "@odoo/owl";
import { Events } from "../constants/events";
import { t } from "../i18n";
import { translations as en } from "../i18n/en";
import { translations as fr } from "../i18n/fr";
import {
    ERROR_KEEP_AWAKE_NOT_STORED,
    NOTICE_KEEP_AWAKE_TURNED_ON,
    NOTICE_WAKE_OFF_AT_BOOT,
    NOTICE_WAKE_TURNED_OFF,
    DECK_SLEEP_KEY,
    LEGACY_DECK_LIT_KEY,
} from "../services/deckSleepCoupling";
import { OptionsKeepAwakeComponent } from "../components/options/keep_awake/options_keep_awake_component";
import { FEATURE_TREE, type FeatureNode } from "../data/featureCatalog";

/** localStorage does not exist in the node environment; i18n reads it. */
function stubStorage(initial: Record<string, string> = {}): Map<string, string> {
    const store = new Map(Object.entries({ app_lang: "en", ...initial }));
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
    });
    return store;
}

/** A plugin whose stored power options follow setPowerOptions. */
function mockPlugin(keepAwake: boolean, batteryExempt: boolean = true) {
    let power = { showOverLockScreen: false, keepAwake };
    const requestBatteryExemption = vi.fn(async () => ({ alreadyExempt: batteryExempt, opened: !batteryExempt }));
    const setPowerOptions = vi.fn(async (opts: Partial<typeof power>) => {
        power = { ...power, ...opts };
        return power;
    });
    const setWakeOnKeyPress = vi.fn(async (o: { enabled: boolean; screenOff?: boolean }) => o);
    __setPluginMock("StreamDeckPlugin", {
        getPowerOptions: vi.fn(async () => power),
        setPowerOptions,
        setWakeOnKeyPress,
        batteryExempt: vi.fn(async () => ({ exempt: batteryExempt })),
        requestBatteryExemption,
    });
    return { setPowerOptions, setWakeOnKeyPress, requestBatteryExemption };
}

function sleepPanel(bus?: EventBus): any {
    const c = new (OptionsKeepAwakeComponent as any)();
    if (bus) c.env = { eventBus: bus };
    return c;
}

describe("Options › Sleep › what the deck does while the phone sleeps", () => {
    beforeEach(() => {
        __clearPluginMocks();
    });

    it.each(["lit", "media", "neo"] as const)("choosing %s turns keepAwake on with it, and says so", async (mode) => {
        const store = stubStorage();
        const { setPowerOptions, setWakeOnKeyPress } = mockPlugin(false);
        const c = sleepPanel();

        await c.onDeckSleep(mode, { checked: true });

        expect(setWakeOnKeyPress).toHaveBeenCalledWith({ enabled: mode === "lit", screenOff: mode === "lit" });
        expect(setPowerOptions).toHaveBeenCalledWith({ keepAwake: true });
        expect(store.get(DECK_SLEEP_KEY)).toBe(mode);
        expect(c.state.deckSleep).toBe(mode);
        expect(c.state.power.keepAwake).toBe(true);
        expect(c.state.notice).toBe(t(NOTICE_KEEP_AWAKE_TURNED_ON));
        expect(c.state.error).toBe("");
    });

    it("leaves keepAwake alone when it is already on", async () => {
        stubStorage();
        const { setPowerOptions } = mockPlugin(true);
        const c = sleepPanel();

        await c.onDeckSleep("media", { checked: true });

        expect(setPowerOptions).not.toHaveBeenCalled();
        expect(c.state.notice).toBe("");
    });

    it("goes dark without touching keepAwake", async () => {
        const store = stubStorage({ [DECK_SLEEP_KEY]: "lit" });
        const { setPowerOptions, setWakeOnKeyPress } = mockPlugin(true);
        const c = sleepPanel();
        c.state.deckSleep = "lit";

        await c.onDeckSleep("off", { checked: true });

        expect(setWakeOnKeyPress).toHaveBeenCalledWith({ enabled: false, screenOff: true });
        expect(setPowerOptions).not.toHaveBeenCalled();
        expect(store.get(DECK_SLEEP_KEY)).toBe("off");
        expect(c.state.deckSleep).toBe("off");
    });

    it("stays as it was and says why when keepAwake cannot be stored", async () => {
        const store = stubStorage();
        const setWakeOnKeyPress = vi.fn().mockResolvedValue({ enabled: true });
        __setPluginMock("StreamDeckPlugin", {
            getPowerOptions: vi.fn().mockResolvedValue({ keepAwake: false }),
            setPowerOptions: vi.fn().mockRejectedValue(new Error("refused")),
            setWakeOnKeyPress,
        });
        const c = sleepPanel();
        const radio = { checked: true };

        await c.onDeckSleep("media", radio);

        expect(setWakeOnKeyPress).not.toHaveBeenCalled();
        expect(store.has(DECK_SLEEP_KEY)).toBe(false);
        expect(c.state.deckSleep).toBe("off");
        expect(radio.checked).toBe(false);
        expect(c.state.notice).toBe("");
        expect(c.state.error).toContain("refused");
    });

    it("stays as it was and says why when the plugin stores keepAwake off", async () => {
        const store = stubStorage();
        __setPluginMock("StreamDeckPlugin", {
            getPowerOptions: vi.fn().mockResolvedValue({ keepAwake: false }),
            setPowerOptions: vi.fn().mockResolvedValue({ keepAwake: false }),
            setWakeOnKeyPress: vi.fn().mockResolvedValue({ enabled: true }),
        });
        const c = sleepPanel();
        const radio = { checked: true };

        await c.onDeckSleep("lit", radio);

        expect(store.has(DECK_SLEEP_KEY)).toBe(false);
        expect(c.state.deckSleep).toBe("off");
        expect(radio.checked).toBe(false);
        expect(c.state.notice).toBe("");
        expect(c.state.error).toBe(t(ERROR_KEEP_AWAKE_NOT_STORED));
    });

    it("shows the stored choice, a deck-lit choice stored before the modes as lit", () => {
        stubStorage({ [LEGACY_DECK_LIT_KEY]: "true" });
        const c = sleepPanel();
        c.showStored();
        expect(c.state.deckSleep).toBe("lit");
    });

    it("follows a change of the deck made elsewhere", () => {
        stubStorage();
        const bus = new EventBus();
        const c = sleepPanel(bus);
        c.setup();
        c.state.deckSleep = "media";

        bus.trigger(Events.STREAMDECK_KEEP_AWAKE, { mode: "off" });

        expect(c.state.deckSleep).toBe("off");
    });
});

describe("Options › Sleep › keep the phone awake", () => {
    beforeEach(() => {
        __clearPluginMocks();
    });

    it("lets the deck kept lit go dark with it, and says so", async () => {
        const store = stubStorage({ [DECK_SLEEP_KEY]: "media" });
        const { setPowerOptions, setWakeOnKeyPress } = mockPlugin(true);
        const c = sleepPanel();
        c.state.power = { showOverLockScreen: false, keepAwake: true };
        const box = { checked: false };

        await c.togglePowerOption("keepAwake", false, box);

        expect(setPowerOptions).toHaveBeenCalledWith({ keepAwake: false });
        expect(setWakeOnKeyPress).toHaveBeenCalledWith({ enabled: false, screenOff: true });
        expect(store.get(DECK_SLEEP_KEY)).toBe("off");
        expect(c.state.power.keepAwake).toBe(false);
        expect(box.checked).toBe(false);
        expect(c.state.notice).toBe(t(NOTICE_WAKE_TURNED_OFF));
        expect(c.state.deckSleep).toBe("off");
    });

    it("turns off alone when the deck already goes dark", async () => {
        stubStorage();
        const { setWakeOnKeyPress } = mockPlugin(true);
        const c = sleepPanel();
        c.state.power = { showOverLockScreen: false, keepAwake: true };

        await c.togglePowerOption("keepAwake", false);

        expect(setWakeOnKeyPress).not.toHaveBeenCalled();
        expect(c.state.notice).toBe("");
    });

    it("turns on without touching the deck", async () => {
        const store = stubStorage();
        const { setWakeOnKeyPress } = mockPlugin(false);
        const c = sleepPanel();

        await c.togglePowerOption("keepAwake", true);

        expect(c.state.power.keepAwake).toBe(true);
        expect(setWakeOnKeyPress).not.toHaveBeenCalled();
        expect(store.has(DECK_SLEEP_KEY)).toBe(false);
    });

    it("follows a change of the power options made elsewhere", () => {
        stubStorage();
        const bus = new EventBus();
        const c = sleepPanel(bus);
        c.setup();

        bus.trigger(Events.STREAMDECK_POWER_OPTIONS, {
            showOverLockScreen: false, keepAwake: true,
        });

        expect(c.state.power).toEqual({ showOverLockScreen: false, keepAwake: true });
    });
});

describe("Options › Sleep › battery optimization exemption of a deck kept lit", () => {
    beforeEach(() => {
        __clearPluginMocks();
    });

    it.each(["lit", "media"] as const)("choosing %s with the app not exempt shows the warning", async (mode) => {
        stubStorage();
        mockPlugin(true, false);
        const c = sleepPanel();

        await c.onDeckSleep(mode, { checked: true });

        expect(c.state.batteryExempt).toBe(false);
        expect(c.batteryWarning).toBe(true);
    });

    it("shows no warning with the app exempt, nor with the deck going dark", async () => {
        stubStorage();
        mockPlugin(true, true);
        const c = sleepPanel();
        await c.onDeckSleep("media", { checked: true });
        expect(c.batteryWarning).toBe(false);

        mockPlugin(true, false);
        await c.onDeckSleep("off", { checked: true });
        expect(c.batteryWarning).toBe(false);
    });

    it("reads the exemption again when asked, as on the return from the system list", async () => {
        stubStorage({ [DECK_SLEEP_KEY]: "media" });
        mockPlugin(true, false);
        const c = sleepPanel();
        c.showStored();
        await c.loadBatteryExempt();
        expect(c.batteryWarning).toBe(true);

        mockPlugin(true, true);
        await c.loadBatteryExempt();
        expect(c.batteryWarning).toBe(false);
    });

    it("opens the system list from its button, and says why when it cannot", async () => {
        stubStorage();
        const { requestBatteryExemption } = mockPlugin(true, false);
        const c = sleepPanel();
        await c.onBatteryExemption();
        expect(requestBatteryExemption).toHaveBeenCalledTimes(1);
        expect(c.state.error).toBe("");

        __setPluginMock("StreamDeckPlugin", {
            batteryExempt: vi.fn(async () => ({ exempt: false })),
            requestBatteryExemption: vi.fn(async () => { throw new Error("no settings"); }),
        });
        await c.onBatteryExemption();
        expect(c.state.error).toBe("no settings");
    });
});

describe("i18n — coupled deck sleep settings", () => {
    it.each([["en", en], ["fr", fr]])("%s lines name the setting that moved", (_, dict) => {
        expect(dict[NOTICE_KEEP_AWAKE_TURNED_ON]).toContain(dict["streamdeck.power_keep_awake"]);
        expect(dict[NOTICE_WAKE_TURNED_OFF]).toContain(dict["sleep.deck_mode_off"]);
        expect(dict[NOTICE_WAKE_TURNED_OFF]).toContain(dict["streamdeck.power_keep_awake"]);
    });

    it.each([["en", en], ["fr", fr]])("%s refusal names the option that stayed off", (_, dict) => {
        expect(dict[ERROR_KEEP_AWAKE_NOT_STORED]).toContain(dict["streamdeck.power_keep_awake"]);
    });

    it.each([["en", en], ["fr", fr]])("%s boot journal line names both settings", (_, dict) => {
        expect(dict[NOTICE_WAKE_OFF_AT_BOOT]).toContain(dict["sleep.deck_mode_off"]);
        expect(dict[NOTICE_WAKE_OFF_AT_BOOT]).toContain(dict["streamdeck.power_keep_awake"]);
    });

    it.each([["en", en], ["fr", fr]])("%s hints name the setting they move", (_, dict) => {
        expect(dict["sleep.deck_needs_keep_awake"]).toContain(dict["streamdeck.power_keep_awake"]);
        expect(dict["streamdeck.power_keep_awake_hint"]).toContain(dict["sleep.deck_mode_off"]);
    });

    it.each([["en", en], ["fr", fr]])("%s the « stays lit » quotes start both stay-lit labels", (_, dict) => {
        const quoted = /[«“]\s?([^»”]+?)\s?[»”]/.exec(dict["sleep.deck_needs_keep_awake"])?.[1] ?? "";
        expect(quoted).not.toBe("");
        expect(dict["sleep.deck_awake"].startsWith(quoted)).toBe(true);
        expect(dict["sleep.deck_media"].startsWith(quoted)).toBe(true);
        expect(dict["sleep.deck_neo"].startsWith(quoted)).toBe(true);
    });

    it.each([["en", en], ["fr", fr]])("%s the Neo choice starts as the music one and its hint names it", (_, dict) => {
        expect(dict["sleep.deck_neo"].startsWith(dict["sleep.deck_media"])).toBe(true);
        expect(dict["sleep.deck_neo_hint"]).toContain(dict["sleep.deck_media"]);
    });
});

describe("i18n — screen wake by a deck key press", () => {
    // A key press turns the screen on only with showOverLockScreen
    // (DeckPowerOptions.wakeScreenOnKeyPress): each hint names the other
    // option by the label its section shows.
    it.each([["en", en], ["fr", fr]])("%s Sleep hint names the lock-screen option", (_, dict) => {
        expect(dict["sleep.deck_awake_hint"]).toContain(dict["streamdeck.power_show_over_lock_screen"]);
    });

    it.each([["en", en], ["fr", fr]])("%s lock-screen hint names the option a press with the screen off needs", (_, dict) => {
        expect(dict["streamdeck.power_show_over_lock_screen_hint"]).toContain(dict["streamdeck.power_keep_awake"]);
    });

    it.each([["en", en], ["fr", fr]])("%s lock-screen hint says the music choice never wakes the screen", (_, dict) => {
        expect(dict["streamdeck.power_show_over_lock_screen_hint"]).toContain(dict["sleep.deck_media"]);
    });

    it.each([["en", en], ["fr", fr]])("%s dark-deck hint names the option a press with the screen off needs", (_, dict) => {
        // A press on the dark deck lights it only if it reaches the phone.
        expect(dict["sleep.deck_mode_off_hint"]).toContain(dict["streamdeck.power_keep_awake"]);
    });
});

describe("i18n — battery optimization exemption of a deck kept lit", () => {
    // The words the hints and the warning share, so the hint names what
    // the warning asks for.
    it.each([
        ["en", en, "battery optimization exemption"],
        ["fr", fr, "dispense d'optimisation de la batterie"],
    ])("%s stays-lit hints name what the warning asks for", (_, dict, term) => {
        for (const key of ["sleep.deck_awake_hint", "sleep.deck_media_hint", "sleep.deck_battery_warning"]) {
            expect(dict[key]).toContain(term);
        }
        expect(dict["sleep.deck_battery_open"]).not.toBe("");
    });
});

describe("featureCatalog — the power options under their labels", () => {
    const find = (nodes: FeatureNode[], id: string): FeatureNode | undefined => {
        for (const n of nodes) {
            if (n.id === id) return n;
            const hit = find(n.children ?? [], id);
            if (hit) return hit;
        }
        return undefined;
    };

    it.each([["en", en], ["fr", fr]] as const)("%s description names both options as Options › Sleep shows them", (lang, dict) => {
        const text = find(FEATURE_TREE, "streamdeck.power-options")?.description?.[lang] ?? "";
        expect(text).toContain(dict["streamdeck.power_show_over_lock_screen"]);
        expect(text.toLowerCase()).toContain(dict["streamdeck.power_keep_awake"].toLowerCase());
    });
});

describe("Options › Sleep › the Neo choice", () => {
    beforeEach(() => {
        __clearPluginMocks();
    });

    it("lists four choices, the Neo one last with a ⚙ to the lights' settings", () => {
        const src = readFileSync("src/components/options/keep_awake/options_keep_awake_component.ts", "utf8");
        const values = [...src.matchAll(/name="deck-sleep" value="([a-z]+)"/g)].map((m) => m[1]);
        expect(values).toEqual(["off", "lit", "media", "neo"]);
        const neo = src.split('value="neo"')[1]?.split("</div>")[0] ?? "";
        expect(neo).toContain("t-on-click=\"() => this.openNeoLeds()\"");
        expect(neo).toContain("name=\"'gear'\"");
        expect(neo).toContain("t('sleep.deck_neo_leds_settings')");
    });

    it("the ⚙ opens the lights' settings and comes back to this row", () => {
        const calls: string[] = [];
        vi.stubGlobal("history", {
            state: null,
            replaceState: (_s: unknown, _t: string, url: string) => calls.push("replace " + url),
        });
        const panel = { navigate: (url: string) => calls.push("navigate " + url) };
        OptionsKeepAwakeComponent.prototype.openNeoLeds.call(panel);
        expect(calls).toEqual(["replace /options#keep-awake", "navigate /options/streamdeck/leds"]);
        vi.unstubAllGlobals();
    });
});

