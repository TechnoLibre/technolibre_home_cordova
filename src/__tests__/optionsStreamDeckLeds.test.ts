// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

// The suite's Owl stub renders nothing: this file mounts the page on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<div class="heading-stub" t-esc="props.title"/>`;
    }
    return { HeadingComponent };
});

import { mount } from "@odoo/owl";
import { Events } from "../constants/events";
import { OptionsStreamDeckLedsComponent } from "../components/options/streamdeck/options_streamdeck_leds_component";
import { OptionsStreamDeckComponent } from "../components/options/streamdeck/options_streamdeck_component";
import { OPTIONS_ICONS } from "../components/options/optionsIcons";
import { FEATURE_TREE, type FeatureNode } from "../data/featureCatalog";
import { t } from "../i18n";
import { NEO_LED_DEFAULTS, NEO_LEDS_KEY, storedNeoLedSettings } from "../services/streamdeck/neoLeds";

/** Owl renders on the next animation frame. */
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

let host: HTMLElement;
let app: { destroy(): void } | null = null;
let bus: EventTarget & { trigger: ReturnType<typeof vi.fn<(name: string, detail: unknown) => void>> };

type Mountable = Parameters<typeof mount>[0];
type MountConfig = Parameters<typeof mount>[2];

async function mountPage(): Promise<void> {
    const config = { props: {}, env: { eventBus: bus } } as unknown as MountConfig;
    const c = await mount(OptionsStreamDeckLedsComponent as unknown as Mountable, host, config);
    app = { destroy: () => (c as unknown as { __owl__: { app: { destroy(): void } } }).__owl__.app.destroy() };
    await flush();
}

/** The brightness slider, the page's last one. */
const brightnessSlider = () => [...host.querySelectorAll<HTMLInputElement>('input[type="range"]')].at(-1)!;

const box = (label: string) => [...host.querySelectorAll<HTMLLabelElement>("label.options-check")]
    .find((l) => l.textContent?.trim() === label)?.querySelector("input") as HTMLInputElement | undefined;

beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    localStorage.clear();
    const target = new EventTarget();
    bus = Object.assign(target, {
        trigger: vi.fn<(name: string, detail: unknown) => void>((name, detail) => {
            target.dispatchEvent(new CustomEvent(name, { detail }));
        }),
    });
});

afterEach(() => {
    app?.destroy();
    app = null;
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("OptionsStreamDeckLedsComponent", () => {
    it("shows the stored settings", async () => {
        localStorage.setItem(NEO_LEDS_KEY, JSON.stringify({ ...NEO_LED_DEFAULTS, idle: "always", colour: "white", brightness: 40 }));
        await mountPage();
        expect(box(t("streamdeck.leds.enabled"))!.checked).toBe(true);
        expect(box(t("streamdeck.leds.idle_always"))!.checked).toBe(true);
        expect(box(t("streamdeck.leds.idle_usable"))!.checked).toBe(false);
        expect(box(t("streamdeck.leds.colour_white"))!.checked).toBe(true);
        expect(box(t("streamdeck.leds.flash"))!.checked).toBe(true);
        const slider = brightnessSlider();
        expect(slider.value).toBe("40");
        expect(host.textContent).toContain(t("streamdeck.leds.brightness", { percent: 40 }));
    });

    it("each change is stored and announced on the bus", async () => {
        await mountPage();
        box(t("streamdeck.leds.idle_off"))!.click();
        await flush();
        expect(storedNeoLedSettings().idle).toBe("off");
        expect(bus.trigger).toHaveBeenLastCalledWith(Events.STREAMDECK_NEO_LEDS, { settings: storedNeoLedSettings() });
        box(t("streamdeck.leds.flash"))!.click();
        await flush();
        expect(storedNeoLedSettings().flash).toBe(false);
        const slider = brightnessSlider();
        slider.value = "30";
        slider.dispatchEvent(new Event("input"));
        await flush();
        expect(storedNeoLedSettings().brightness).toBe(30);
    });

    it("the music's choices are stored, and its sensitivity shows only with one of them", async () => {
        await mountPage();
        expect(box(t("streamdeck.leds.music_spectrum"))!.checked).toBe(true);
        expect(host.textContent).toContain(t("streamdeck.leds.sensitivity", { percent: 50 }));
        for (const [key, value] of [
            ["streamdeck.leds.music_split", "split"],
            ["streamdeck.leds.music_pulse", "pulse"],
            ["streamdeck.leds.music_level", "level"],
        ] as const) {
            box(t(key))!.click();
            await flush();
            expect(storedNeoLedSettings().music).toBe(value);
        }
        const sliders = () => [...host.querySelectorAll<HTMLInputElement>('input[type="range"]')];
        expect(sliders()).toHaveLength(3);
        sliders()[0].value = "80";
        sliders()[0].dispatchEvent(new Event("input"));
        await flush();
        expect(storedNeoLedSettings().sensitivity).toBe(80);
        box(t("streamdeck.leds.music_off"))!.click();
        await flush();
        expect(storedNeoLedSettings().music).toBe("off");
        expect(sliders()).toHaveLength(1);
    });

    it("the light/sound offset is set in ms, from 0 to 400 by 25, with the music on", async () => {
        await mountPage();
        expect(host.textContent).toContain(t("streamdeck.leds.offset", { ms: 150 }));
        expect(host.textContent).toContain(t("streamdeck.leds.offset_hint"));
        const slider = [...host.querySelectorAll<HTMLInputElement>('input[type="range"]')][1];
        expect([slider.min, slider.max, slider.step]).toEqual(["0", "400", "25"]);
        expect(slider.value).toBe("150");
        slider.value = "75";
        slider.dispatchEvent(new Event("input"));
        await flush();
        expect(storedNeoLedSettings().offset).toBe(75);
        expect(bus.trigger).toHaveBeenLastCalledWith(Events.STREAMDECK_NEO_LEDS, { settings: storedNeoLedSettings() });
        expect(host.textContent).toContain(t("streamdeck.leds.offset", { ms: 75 }));
    });

    it("turned off, only the switch stays, and the touch points still change the track", async () => {
        await mountPage();
        box(t("streamdeck.leds.enabled"))!.click();
        await flush();
        expect(storedNeoLedSettings().enabled).toBe(false);
        expect(box(t("streamdeck.leds.idle_usable"))).toBeUndefined();
        expect(host.querySelector('input[type="range"]')).toBeNull();
        expect(host.textContent).toContain(t("streamdeck.leds.enabled_hint"));
    });

    it("follows a change made elsewhere while open", async () => {
        await mountPage();
        bus.trigger(Events.STREAMDECK_NEO_LEDS, { settings: { ...NEO_LED_DEFAULTS, colour: "white" } });
        await flush();
        expect(box(t("streamdeck.leds.colour_white"))!.checked).toBe(true);
    });

    it("leads back to Options and to the Stream Deck row", () => {
        const c = new (OptionsStreamDeckLedsComponent as unknown as new () => { breadcrumbs: unknown })();
        expect(c.breadcrumbs).toEqual([
            { label: t("options.title"), url: "/options" },
            { label: t("options.streamdeck"), url: "/options#streamdeck" },
        ]);
    });

    it("the Stream Deck panel opens it from a ⚙ row and comes back to its row", () => {
        const calls: string[] = [];
        vi.stubGlobal("history", {
            state: null,
            replaceState: (_s: unknown, _t: string, url: string) => calls.push("replace " + url),
        });
        const panel = { navigate: (url: string) => calls.push("navigate " + url) };
        OptionsStreamDeckComponent.prototype.openLeds.call(panel);
        expect(calls).toEqual(["replace /options#streamdeck", "navigate /options/streamdeck/leds"]);
        const src = readFileSync("src/components/options/streamdeck/options_streamdeck_component.ts", "utf8");
        const row = src.split('t-on-click="() => this.openLeds()"')[1]?.split("</button>")[0] ?? "";
        expect(row).toContain("name=\"'gear'\"");
        expect(row).toContain("t('streamdeck.leds.row_title')");
        expect(OPTIONS_ICONS.gear).toBeTruthy();
    });

    it("is routed before /options and listed by its catalog node", () => {
        const routes = readFileSync("src/js/routes.ts", "utf8");
        const leds = routes.indexOf('"/options/streamdeck/leds"');
        expect(leds).toBeGreaterThan(0);
        expect(leds).toBeLessThan(routes.indexOf('{ pathname: "/options", '));
        const walk = (ns: FeatureNode[]): FeatureNode | undefined =>
            ns.map((n) => (n.id === "streamdeck.neo-leds" ? n : walk(n.children ?? []))).find(Boolean);
        const node = walk(FEATURE_TREE)!;
        expect(node.demo).toEqual({ kind: "route", url: "/options/streamdeck/leds" });
        expect(node.files).toContain("src/components/options/streamdeck/options_streamdeck_leds_component.ts");
        const scss = readFileSync("src/css/components.scss", "utf8");
        expect(scss).toContain('@use "../components/options/streamdeck/options_streamdeck_leds_component.scss";');
    });
});
